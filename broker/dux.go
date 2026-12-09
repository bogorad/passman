package broker

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

// Dux socket: broker side of the passman-dux/9 protocol. Dux is UI only. It
// shows approval prompts, returns the vault PIN and shows notices. Dux holds a
// password only when the user reveals it in the explorer or copies it. A
// sensitive copy runs in the broker, so a copied value never enters Dux.

const duxVersion = "passman-dux/9"
const duxMaxLine = 4096

// duxMaxEditLine bounds an edit-save line: 24 KiB of notes plus 50 x 4 KiB
// fields after JSON escaping stays well under 256 KiB. Every other type keeps
// the 4096-byte cap.
const duxMaxEditLine = 256 * 1024
const duxWriteTimeout = 5 * time.Second

var ErrDuxUnavailable = errors.New("dux-unavailable")
var ErrDuxBusy = errors.New("dux-busy")

type DuxPrompt struct {
	Item, Site, EmbeddedIn string
	PINRequired, Overwrite bool
	// TOTP is true when a login fill also copies the current one-time code to
	// the clipboard.
	TOTP bool
	// OTP is true when this fill writes a one-time code field. Then TOTP is false.
	OTP bool
	// Jev is true when the fill uses field roles that Jev chose.
	Jev bool
	// Kind is "fill" (the default when empty), "edit", "create" or "delete". An
	// edit or create prompt has no site and lists the changed parts in Changes.
	// A delete prompt has no site and no changes.
	Kind string
	// Changes are the human labels of the parts an edit changes, for the
	// approval screen. It is empty for a fill.
	Changes []string
}

// DuxAnswer carries the approval decision. The caller clears PIN after use.
type DuxAnswer struct {
	Approved bool
	PIN      []byte
}

type duxResult struct {
	ans DuxAnswer
	err error
}

type duxConn struct {
	c      *net.UnixConn
	br     *bufio.Reader
	wmu    sync.Mutex // serializes wire writes
	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup // explorer and refresh handlers
	// exploreMu guards the current explorer open. A new open or a close bumps
	// exploreGen and cancels the older open, so the newest open wins.
	exploreMu     sync.Mutex
	exploreGen    uint64
	exploreCancel context.CancelFunc
	inflight      atomic.Int32
	// syncActive allows one `rbw sync` in flight per connection; a second
	// sync request gets busy until the first replies.
	syncActive atomic.Bool
}

// beginOpen supersedes any explorer open in flight and returns the new one.
func (c *duxConn) beginOpen() (context.Context, uint64) {
	c.exploreMu.Lock()
	defer c.exploreMu.Unlock()
	if c.exploreCancel != nil {
		c.exploreCancel()
	}
	ctx, cancel := context.WithCancel(c.ctx)
	c.exploreCancel = cancel
	c.exploreGen++
	return ctx, c.exploreGen
}

// closeExplorerOpen cancels and invalidates the open in flight.
func (c *duxConn) closeExplorerOpen() {
	c.exploreMu.Lock()
	if c.exploreCancel != nil {
		c.exploreCancel()
		c.exploreCancel = nil
	}
	c.exploreGen++
	c.exploreMu.Unlock()
}

// endOpen releases the open gen when it is still the current one.
func (c *duxConn) endOpen(gen uint64) {
	c.exploreMu.Lock()
	if gen == c.exploreGen && c.exploreCancel != nil {
		c.exploreCancel()
		c.exploreCancel = nil
	}
	c.exploreMu.Unlock()
}

type duxPending struct {
	id          string
	pinRequired bool
	conn        *duxConn
	ch          chan duxResult // buffered, one result
}

type DuxServer struct {
	mu       sync.Mutex // lock order: mu, then duxConn.wmu
	cur      *duxConn
	pending  *duxPending
	explorer DuxExplorer
	editor   DuxEditor
	// clipboardClear is the last clear time from hello or settings.
	clipboardClear int
	hasClear       bool
	// Vault reports the live vault state when a new connection has said hello.
	// It writes the initial vault message through send while it holds the state
	// lock, so a state push cannot race the first message.
	Vault func(ctx context.Context, send func(locked, pinGiven bool))
	// Refresh runs when Dux asks the broker to check the vault again.
	Refresh func(ctx context.Context)
	// Lock runs when Dux asks the broker to lock. It expires the PIN and drops
	// state; it never runs rbw lock.
	Lock func()
}

func NewDuxServer() *DuxServer { return &DuxServer{} }

func (d *DuxServer) Connected() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.cur != nil
}

// ClipboardClear is the clear time from the last hello or settings, or 30 when
// Dux is not connected.
func (d *DuxServer) ClipboardClear() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.cur == nil {
		return 30
	}
	if d.hasClear {
		return d.clipboardClear
	}
	return 30
}

// write sends one JSON line. The caller holds c.wmu. On failure it closes the
// connection, which ends the reader and fails any waiting prompt.
func (c *duxConn) write(v any) error {
	line, err := json.Marshal(v)
	if err != nil {
		_ = c.c.Close()
		return err
	}
	return c.writeLine(append(line, '\n'))
}

// writeLine sends one complete line (with its LF). The caller holds c.wmu.
// A line over duxMaxOut is a broker bug: it is refused and the connection ends.
func (c *duxConn) writeLine(line []byte) error {
	var err error
	if len(line) > duxMaxOut {
		err = errInvalid
	} else {
		_ = c.c.SetWriteDeadline(time.Now().Add(duxWriteTimeout))
		_, err = c.c.Write(line)
	}
	if err != nil {
		_ = c.c.Close()
	}
	return err
}

type duxHelloMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
}
type vaultMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	Locked  bool   `json:"locked"`
	PIN     string `json:"pin"`
}
type duxPromptMsg struct {
	Version     string   `json:"version"`
	Type        string   `json:"type"`
	ID          string   `json:"id"`
	Item        string   `json:"item"`
	Site        string   `json:"site"`
	EmbeddedIn  string   `json:"embeddedIn,omitempty"`
	PINRequired bool     `json:"pinRequired"`
	Overwrite   bool     `json:"overwrite"`
	TOTP        bool     `json:"totp"`
	OTP         bool     `json:"otp"`
	Jev         bool     `json:"jev"`
	Kind        string   `json:"kind"`
	Changes     []string `json:"changes,omitempty"`
}
type duxCancelMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	ID      string `json:"id"`
}
type duxPromptResultMsg struct {
	Version    string `json:"version"`
	Type       string `json:"type"`
	ID         string `json:"id"`
	Result     string `json:"result"`
	RetryAfter *int   `json:"retryAfter,omitempty"`
}
type noticeFillDoneMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	Code    string `json:"code"`
	Item    string `json:"item"`
	Status  string `json:"status"`
}
type noticeItemMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	Code    string `json:"code"`
	Item    string `json:"item"`
}
type noticeTOTPCopiedMsg struct {
	Version    string `json:"version"`
	Type       string `json:"type"`
	Code       string `json:"code"`
	ClearAfter *int   `json:"clearAfter"`
}
type noticeCodeMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	Code    string `json:"code"`
}
type duxCopiedMsg struct {
	Version    string `json:"version"`
	Type       string `json:"type"`
	ID         string `json:"id"`
	ClearAfter *int   `json:"clearAfter"`
}

// SetVaultState pushes the vault state to the connected Dux, when there is one.
func (d *DuxServer) SetVaultState(locked, pinGiven bool) {
	d.mu.Lock()
	c := d.cur
	if c == nil {
		d.mu.Unlock()
		return
	}
	c.wmu.Lock() // taken before mu is released: keeps wire order
	d.mu.Unlock()
	defer c.wmu.Unlock()
	_ = c.write(vaultMsg{duxVersion, "vault", locked, pinString(pinGiven)})
}

func pinString(given bool) string {
	if given {
		return "given"
	}
	return "needed"
}

// PromptResult sends the final result of one prompt.
func (d *DuxServer) PromptResult(id, result string, retryAfter int) error {
	msg := duxPromptResultMsg{Version: duxVersion, Type: "prompt-result", ID: id, Result: result}
	if (result == "wrong-pin" || result == "rate-limited") && retryAfter > 0 {
		msg.RetryAfter = &retryAfter
	}
	return d.writeCurrent(msg)
}

// Notice sends one event notice to Dux.
func (d *DuxServer) Notice(n DuxNotice) error {
	switch n.Code {
	case "fill-done":
		return d.writeCurrent(noticeFillDoneMsg{duxVersion, "notice", "fill-done", n.Item, n.Status})
	case "fill-failed":
		return d.writeCurrent(noticeItemMsg{duxVersion, "notice", "fill-failed", n.Item})
	case "otp-continued":
		return d.writeCurrent(noticeItemMsg{duxVersion, "notice", "otp-continued", n.Item})
	case "totp-copied":
		return d.writeCurrent(noticeTOTPCopiedMsg{duxVersion, "notice", "totp-copied", n.ClearAfter})
	case "totp-failed":
		return d.writeCurrent(noticeCodeMsg{duxVersion, "notice", "totp-failed"})
	case "locked":
		return d.writeCurrent(noticeCodeMsg{duxVersion, "notice", "locked"})
	}
	return errInvalid
}

// writeCurrent writes one message to the connected Dux, or fails with
// ErrDuxUnavailable.
func (d *DuxServer) writeCurrent(v any) error {
	d.mu.Lock()
	c := d.cur
	if c == nil {
		d.mu.Unlock()
		return ErrDuxUnavailable
	}
	c.wmu.Lock() // taken before mu is released: keeps wire order
	d.mu.Unlock()
	defer c.wmu.Unlock()
	return c.write(v)
}

func (d *DuxServer) closeCurrent() {
	d.mu.Lock()
	if d.cur != nil {
		_ = d.cur.c.Close()
	}
	d.mu.Unlock()
}

func (d *DuxServer) Serve(ctx context.Context, l *net.UnixListener) error {
	var wg sync.WaitGroup
	stop := make(chan struct{})
	watcherDone := make(chan struct{})
	go func() {
		defer close(watcherDone)
		select {
		case <-ctx.Done():
			_ = l.Close()
			d.closeCurrent()
		case <-stop:
		}
	}()
	defer func() {
		close(stop)
		<-watcherDone
		d.closeCurrent()
		wg.Wait()
	}()
	for {
		conn, err := l.AcceptUnix()
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return err
		}
		uid, err := peerUID(conn)
		if err != nil || uid != uint32(os.Geteuid()) {
			_ = conn.Close()
			continue
		}
		c := &duxConn{c: conn}
		c.ctx, c.cancel = context.WithCancel(ctx)
		wg.Add(1)
		go func() {
			defer wg.Done()
			d.serveConn(c)
		}()
	}
}

// serveConn runs the hello handshake and then the read loop for one connection.
func (d *DuxServer) serveConn(c *duxConn) {
	defer c.cancel()
	c.br = bufio.NewReaderSize(c.c, duxMaxEditLine+1)
	c.wmu.Lock()
	err := c.write(duxHelloMsg{duxVersion, "hello"})
	c.wmu.Unlock()
	if err != nil {
		_ = c.c.Close()
		return
	}
	line, err := c.br.ReadSlice('\n')
	if err != nil {
		_ = c.c.Close()
		return
	}
	clearAfter, ok := parseDuxHello(line[:len(line)-1])
	clear(line)
	if !ok {
		_ = c.c.Close()
		return
	}
	d.mu.Lock()
	if c.ctx.Err() != nil {
		d.mu.Unlock()
		_ = c.c.Close()
		return
	}
	old := d.cur
	d.cur = c
	d.clipboardClear = clearAfter
	d.hasClear = true
	e := d.explorer
	ed := d.editor
	d.mu.Unlock()
	if old != nil {
		_ = old.c.Close()
		if e != nil {
			e.Close()
		}
		if ed != nil {
			ed.Close()
		}
	}
	if d.Vault != nil {
		d.Vault(c.ctx, func(locked, pin bool) {
			c.wmu.Lock()
			_ = c.write(vaultMsg{duxVersion, "vault", locked, pinString(pin)})
			c.wmu.Unlock()
		})
	}
	d.readLoop(c)
}

// readLoop reads messages until the connection ends, then releases the slot.
func (d *DuxServer) readLoop(c *duxConn) {
	for {
		line, err := c.br.ReadSlice('\n')
		if err != nil {
			break
		}
		ok := d.handleLine(c, line[:len(line)-1])
		clear(line)
		if !ok {
			break
		}
	}
	_ = c.c.Close()
	c.cancel()
	c.wg.Wait()
	d.mu.Lock()
	stillCurrent := d.cur == c
	if stillCurrent {
		d.cur = nil
	}
	if p := d.pending; p != nil && p.conn == c {
		d.pending = nil
		p.ch <- duxResult{err: ErrDuxUnavailable}
	}
	e := d.explorer
	ed := d.editor
	d.mu.Unlock()
	if stillCurrent && e != nil {
		e.Close()
	}
	if stillCurrent && ed != nil {
		ed.Close()
	}
}

// handleLine returns false on a protocol error.
func (d *DuxServer) handleLine(c *duxConn, line []byte) bool {
	if len(line) == 0 || len(line) > duxMaxEditLine || !utf8.Valid(line) {
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(line))
	if checkJSON(dec, 0) != nil {
		return false
	}
	if _, err := dec.Token(); err != io.EOF {
		return false
	}
	var f map[string]json.RawMessage
	if json.Unmarshal(line, &f) != nil || f == nil {
		return false
	}
	var kind string
	if json.Unmarshal(f["type"], &kind) != nil {
		return false
	}
	// edit-save and item-create carry a full item; edit-summary carries the
	// long notes text it must compare. Every other type keeps the 4096 byte cap.
	if kind != "edit-save" && kind != "item-create" && kind != "edit-summary" && len(line) > duxMaxLine {
		return false
	}
	switch kind {
	case "answer":
		return d.handleAnswer(c, line)
	case "settings":
		return d.handleSettings(c, line)
	case "refresh":
		return d.handleRefresh(c, line)
	case "lock":
		return d.handleLock(c, line)
	case "explorer-open", "explorer-close", "item-details", "password", "field", "copy", "totp", "sync":
		req, ok := parseDuxExplorerRequest(line)
		if !ok {
			return false
		}
		d.startExplorer(c, req)
		return true
	case "edit-open", "create-open", "generate", "generated-reveal", "edit-summary", "edit-save", "item-create", "item-delete", "edit-cancel":
		req, ok := parseDuxEditRequest(line)
		if !ok {
			return false
		}
		d.startEdit(c, req)
		return true
	default:
		return false
	}
}

func (d *DuxServer) handleAnswer(c *duxConn, line []byte) bool {
	id, approved, pin, ok := parseDuxAnswer(line)
	defer clear(pin)
	if !ok {
		return false
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	p := d.pending
	if p == nil || p.conn != c || p.id != id {
		return true // stale answer
	}
	if approved && p.pinRequired != (pin != nil) {
		return false
	}
	d.pending = nil
	ans := DuxAnswer{Approved: approved}
	if pin != nil {
		ans.PIN = append([]byte(nil), pin...)
	}
	p.ch <- duxResult{ans: ans}
	return true
}

func (d *DuxServer) handleSettings(c *duxConn, line []byte) bool {
	clearAfter, ok := parseDuxSettings(line)
	if !ok {
		return false
	}
	d.mu.Lock()
	d.clipboardClear = clearAfter
	d.hasClear = true
	d.mu.Unlock()
	return true
}

func (d *DuxServer) handleRefresh(c *duxConn, line []byte) bool {
	if !parseDuxRefresh(line) {
		return false
	}
	if d.Refresh != nil {
		c.wg.Add(1)
		go func() {
			defer c.wg.Done()
			d.Refresh(c.ctx)
		}()
	}
	return true
}

// handleLock strictly decodes a lock line and runs the broker lock on its own
// goroutine, like refresh, so the read loop stays free. The broker expires the
// PIN and drops state; it never runs rbw lock itself.
func (d *DuxServer) handleLock(c *duxConn, line []byte) bool {
	if !parseDuxLock(line) {
		return false
	}
	if d.Lock != nil {
		c.wg.Add(1)
		go func() {
			defer c.wg.Done()
			d.Lock()
		}()
	}
	return true
}

// parseDuxHello strictly decodes the first line from Dux and returns its clear
// time. N must be one of the allowed values.
func parseDuxHello(line []byte) (int, bool) {
	if len(line) == 0 || len(line) > duxMaxLine || !utf8.Valid(line) {
		return 0, false
	}
	dec := json.NewDecoder(bytes.NewReader(line))
	if checkJSON(dec, 0) != nil {
		return 0, false
	}
	if _, err := dec.Token(); err != io.EOF {
		return 0, false
	}
	var f map[string]json.RawMessage
	if json.Unmarshal(line, &f) != nil || f == nil || len(f) != 3 {
		return 0, false
	}
	var version, kind string
	var n int
	if required(f, "version", "type", "clipboardClear") != nil ||
		json.Unmarshal(f["version"], &version) != nil || version != duxVersion ||
		json.Unmarshal(f["type"], &kind) != nil || kind != "hello" ||
		json.Unmarshal(f["clipboardClear"], &n) != nil || !validClipboardClear(n) {
		return 0, false
	}
	return n, true
}

func parseDuxSettings(line []byte) (int, bool) {
	if len(line) == 0 || len(line) > duxMaxLine || !utf8.Valid(line) {
		return 0, false
	}
	dec := json.NewDecoder(bytes.NewReader(line))
	if checkJSON(dec, 0) != nil {
		return 0, false
	}
	if _, err := dec.Token(); err != io.EOF {
		return 0, false
	}
	var f map[string]json.RawMessage
	if json.Unmarshal(line, &f) != nil || f == nil || len(f) != 3 {
		return 0, false
	}
	var version, kind string
	var n int
	if required(f, "version", "type", "clipboardClear") != nil ||
		json.Unmarshal(f["version"], &version) != nil || version != duxVersion ||
		json.Unmarshal(f["type"], &kind) != nil || kind != "settings" ||
		json.Unmarshal(f["clipboardClear"], &n) != nil || !validClipboardClear(n) {
		return 0, false
	}
	return n, true
}

func parseDuxRefresh(line []byte) bool {
	if len(line) == 0 || len(line) > duxMaxLine || !utf8.Valid(line) {
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(line))
	if checkJSON(dec, 0) != nil {
		return false
	}
	if _, err := dec.Token(); err != io.EOF {
		return false
	}
	var f map[string]json.RawMessage
	if json.Unmarshal(line, &f) != nil || f == nil || len(f) != 2 {
		return false
	}
	var version, kind string
	if required(f, "version", "type") != nil ||
		json.Unmarshal(f["version"], &version) != nil || version != duxVersion ||
		json.Unmarshal(f["type"], &kind) != nil || kind != "refresh" {
		return false
	}
	return true
}

// parseDuxLock strictly decodes a lock line. It has no field besides the
// version and the type.
func parseDuxLock(line []byte) bool {
	if len(line) == 0 || len(line) > duxMaxLine || !utf8.Valid(line) {
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(line))
	if checkJSON(dec, 0) != nil {
		return false
	}
	if _, err := dec.Token(); err != io.EOF {
		return false
	}
	var f map[string]json.RawMessage
	if json.Unmarshal(line, &f) != nil || f == nil || len(f) != 2 {
		return false
	}
	var version, kind string
	if required(f, "version", "type") != nil ||
		json.Unmarshal(f["version"], &version) != nil || version != duxVersion ||
		json.Unmarshal(f["type"], &kind) != nil || kind != "lock" {
		return false
	}
	return true
}

func validClipboardClear(n int) bool {
	switch n {
	case 0, 10, 20, 30, 60, 120, 300:
		return true
	}
	return false
}

// parseDuxAnswer strictly decodes an answer line. pin is a fresh buffer owned
// by the caller, nil when absent. A denial with a pin is an error.
func parseDuxAnswer(line []byte) (id string, approved bool, pin []byte, ok bool) {
	if len(line) == 0 || len(line) > duxMaxLine || !utf8.Valid(line) {
		return
	}
	dec := json.NewDecoder(bytes.NewReader(line))
	if checkJSON(dec, 0) != nil {
		return
	}
	if _, err := dec.Token(); err != io.EOF {
		return
	}
	var f map[string]json.RawMessage
	if json.Unmarshal(line, &f) != nil || f == nil {
		return
	}
	if required(f, "version", "type", "id", "approved") != nil {
		return
	}
	for k := range f {
		switch k {
		case "version", "type", "id", "approved", "pin":
		default:
			return
		}
	}
	var version, kind string
	if json.Unmarshal(f["version"], &version) != nil || version != duxVersion ||
		json.Unmarshal(f["type"], &kind) != nil || kind != "answer" ||
		json.Unmarshal(f["id"], &id) != nil || !validDuxID(id) ||
		json.Unmarshal(f["approved"], &approved) != nil {
		return "", false, nil, false
	}
	if raw, has := f["pin"]; has {
		if !approved || len(raw) != 8 || raw[0] != '"' || raw[7] != '"' {
			return "", false, nil, false
		}
		for _, b := range raw[1:7] {
			if b < '0' || b > '9' {
				return "", false, nil, false
			}
		}
		pin = append([]byte(nil), raw[1:7]...)
	}
	return id, approved, pin, true
}

func validDuxID(s string) bool {
	if len(s) != 32 {
		return false
	}
	for i := 0; i < len(s); i++ {
		b := s[i]
		if (b < '0' || b > '9') && (b < 'a' || b > 'f') {
			return false
		}
	}
	return true
}

func (d *DuxServer) Prompt(ctx context.Context, p DuxPrompt) (DuxAnswer, string, error) {
	if p.Kind == "" {
		p.Kind = "fill"
	}
	if !validText(p.Item, 512) {
		return DuxAnswer{}, "", errInvalid
	}
	switch p.Kind {
	case "fill":
		if !ValidOrigin(p.Site) || (p.EmbeddedIn != "" && (!ValidOrigin(p.EmbeddedIn) || p.EmbeddedIn == p.Site)) || len(p.Changes) != 0 {
			return DuxAnswer{}, "", errInvalid
		}
	case "edit":
		if p.Site != "" || p.EmbeddedIn != "" || p.Overwrite || p.TOTP || p.OTP || p.Jev {
			return DuxAnswer{}, "", errInvalid
		}
		if len(p.Changes) == 0 || len(p.Changes) > 64 {
			return DuxAnswer{}, "", errInvalid
		}
		for _, c := range p.Changes {
			if !validText(c, 128) {
				return DuxAnswer{}, "", errInvalid
			}
		}
	case "create":
		if p.Site != "" || p.EmbeddedIn != "" || p.Overwrite || p.TOTP || p.OTP || p.Jev {
			return DuxAnswer{}, "", errInvalid
		}
		if len(p.Changes) == 0 || len(p.Changes) > 64 {
			return DuxAnswer{}, "", errInvalid
		}
		for _, c := range p.Changes {
			if !validText(c, 128) {
				return DuxAnswer{}, "", errInvalid
			}
		}
	case "delete":
		if p.Site != "" || p.EmbeddedIn != "" || p.Overwrite || p.TOTP || p.OTP || p.Jev || len(p.Changes) != 0 {
			return DuxAnswer{}, "", errInvalid
		}
	default:
		return DuxAnswer{}, "", errInvalid
	}
	if ctx.Err() != nil {
		return DuxAnswer{}, "", ctx.Err()
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return DuxAnswer{}, "", err
	}
	id := hex.EncodeToString(raw[:])
	d.mu.Lock()
	c := d.cur
	if c == nil {
		d.mu.Unlock()
		return DuxAnswer{}, "", ErrDuxUnavailable
	}
	if d.pending != nil {
		d.mu.Unlock()
		return DuxAnswer{}, "", ErrDuxBusy
	}
	pp := &duxPending{id: id, pinRequired: p.PINRequired, conn: c, ch: make(chan duxResult, 1)}
	d.pending = pp
	c.wmu.Lock()
	d.mu.Unlock()
	err := c.write(duxPromptMsg{Version: duxVersion, Type: "prompt", ID: id, Item: p.Item, Site: p.Site, EmbeddedIn: p.EmbeddedIn, PINRequired: p.PINRequired, Overwrite: p.Overwrite, TOTP: p.TOTP, OTP: p.OTP, Jev: p.Jev, Kind: p.Kind, Changes: p.Changes})
	c.wmu.Unlock()
	if err != nil {
		d.clearPending(pp)
		return DuxAnswer{}, "", ErrDuxUnavailable
	}
	select {
	case r := <-pp.ch:
		return r.ans, id, r.err
	case <-ctx.Done():
		d.clearPending(pp)
		select { // an answer that raced with cancel is dropped
		case r := <-pp.ch:
			clear(r.ans.PIN)
		default:
		}
		c.wmu.Lock()
		_ = c.write(duxCancelMsg{duxVersion, "cancel", id})
		c.wmu.Unlock()
		return DuxAnswer{}, id, ctx.Err()
	}
}

// Vault explorer messages. Dux sends explorer-open, explorer-close, password,
// item-details, field and copy requests. The broker answers with
// explorer-items, password, field, item-details, copied or explorer-error.
// Lines from the broker may be longer than duxMaxLine, but never longer than
// duxMaxOut.

const (
	duxMaxOut        = 64 * 1024
	duxItemsPerLine  = 100
	duxChunkBytes    = 40 * 1024
	duxMaxPasswordIO = 4
)

// ExplorerItem is one Login or Note item for the explorer. It never holds a
// password. Type is "login" or "note".
type ExplorerItem struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	User   *string  `json:"user"`
	Folder *string  `json:"folder"`
	URIs   []string `json:"uris"`
	Type   string   `json:"type"`
	// HasPassword and HasTotp come from the match index. A Note always has
	// both false.
	HasPassword bool `json:"hasPassword"`
	HasTotp     bool `json:"hasTotp"`
	// HintMatch is set when the active-tab URL hint was present. Its value says
	// whether the hint matched this item. A nil pointer omits the field.
	HintMatch *bool `json:"hintMatch,omitempty"`
}

// ItemDetails is the notes and the field names of one item. It holds no field
// value, password, TOTP or history. A nil name is null on the wire.
type ItemDetails struct {
	Notes      *string
	FieldNames []*string
}

// DuxExplorer is the broker side of the explorer. The code is empty on
// success, else vault-locked, unavailable, item-not-found, field-not-found,
// too-large or no-password. Password gives only vault-locked, unavailable,
// item-not-found or no-password. The caller clears the password and field
// value buffers. Copy writes the value to the clipboard and returns
// clipboard-unavailable on failure. Close drops the session item list.
type DuxExplorer interface {
	Open(ctx context.Context) (items []ExplorerItem, hint *string, code string)
	Password(ctx context.Context, itemID string) (password []byte, code string)
	Details(ctx context.Context, itemID string) (details ItemDetails, code string)
	Field(ctx context.Context, itemID string, index int) (value []byte, code string)
	// TOTP returns the current one-time code, its period and the seconds left.
	TOTP(ctx context.Context, itemID string) (code []byte, period, remaining int, errCode string)
	Copy(ctx context.Context, itemID, what string, index, clearAfter int) (code string)
	// Sync runs rbw sync, then drops and rebuilds the match index.
	Sync(ctx context.Context) (code string)
	Close()
}

// SetExplorer sets the explorer. Without one, requests get unavailable.
func (d *DuxServer) SetExplorer(e DuxExplorer) {
	d.mu.Lock()
	d.explorer = e
	d.mu.Unlock()
}

// SetEditor sets the vault editor. Without one, edit requests get unavailable.
func (d *DuxServer) SetEditor(e DuxEditor) {
	d.mu.Lock()
	d.editor = e
	d.mu.Unlock()
}

type duxItemsMsg struct {
	Version string            `json:"version"`
	Type    string            `json:"type"`
	ID      string            `json:"id"`
	Items   []json.RawMessage `json:"items"`
	Done    bool              `json:"done"`
}
type duxItemsDoneMsg struct {
	Version string            `json:"version"`
	Type    string            `json:"type"`
	ID      string            `json:"id"`
	Items   []json.RawMessage `json:"items"`
	Done    bool              `json:"done"`
	Hint    *string           `json:"hint"`
}
type duxExplorerErrMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	ID      string `json:"id"`
	Code    string `json:"code"`
}

type duxSyncedMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	ID      string `json:"id"`
}

// duxExplorerReq is one decoded explorer request.
type duxExplorerReq struct {
	kind, id, itemID, what string
	index                  int
}

const duxMaxFieldIndex = 9999

// parseDuxExplorerRequest strictly decodes explorer-open, explorer-close,
// password, item-details, field and copy lines.
func parseDuxExplorerRequest(line []byte) (req duxExplorerReq, ok bool) {
	if len(line) == 0 || len(line) > duxMaxLine || !utf8.Valid(line) {
		return
	}
	dec := json.NewDecoder(bytes.NewReader(line))
	if checkJSON(dec, 0) != nil {
		return
	}
	if _, err := dec.Token(); err != io.EOF {
		return
	}
	var f map[string]json.RawMessage
	if json.Unmarshal(line, &f) != nil || f == nil {
		return
	}
	if required(f, "version", "type") != nil {
		return
	}
	var version string
	if json.Unmarshal(f["version"], &version) != nil || version != duxVersion ||
		json.Unmarshal(f["type"], &req.kind) != nil {
		return duxExplorerReq{}, false
	}
	if req.kind == "explorer-close" {
		if len(f) != 2 {
			return duxExplorerReq{}, false
		}
		return req, true
	}
	if required(f, "id") != nil || json.Unmarshal(f["id"], &req.id) != nil || !validDuxID(req.id) {
		return duxExplorerReq{}, false
	}
	switch req.kind {
	case "explorer-open", "sync":
		if len(f) != 3 {
			return duxExplorerReq{}, false
		}
	case "password", "item-details", "field", "totp":
		want := 4
		if req.kind == "field" {
			want = 5
		}
		if len(f) != want || required(f, "itemId") != nil || json.Unmarshal(f["itemId"], &req.itemID) != nil || !rbwID.MatchString(req.itemID) {
			return duxExplorerReq{}, false
		}
		if req.kind == "field" && (required(f, "index") != nil || json.Unmarshal(f["index"], &req.index) != nil ||
			req.index < 0 || req.index > duxMaxFieldIndex) {
			return duxExplorerReq{}, false
		}
	case "copy":
		if required(f, "itemId", "what") != nil || json.Unmarshal(f["itemId"], &req.itemID) != nil || !rbwID.MatchString(req.itemID) ||
			json.Unmarshal(f["what"], &req.what) != nil {
			return duxExplorerReq{}, false
		}
		switch req.what {
		case "password", "notes", "totp":
			if len(f) != 5 {
				return duxExplorerReq{}, false
			}
		case "field":
			if len(f) != 6 || required(f, "index") != nil || json.Unmarshal(f["index"], &req.index) != nil ||
				req.index < 0 || req.index > duxMaxFieldIndex {
				return duxExplorerReq{}, false
			}
		default:
			return duxExplorerReq{}, false
		}
	default:
		return duxExplorerReq{}, false
	}
	return req, true
}

// startExplorer runs one explorer request off the read loop.
func (d *DuxServer) startExplorer(c *duxConn, req duxExplorerReq) {
	kind, id := req.kind, req.id
	d.mu.Lock()
	e := d.explorer
	d.mu.Unlock()
	if e == nil {
		d.writeExplorerErr(c, id, "unavailable")
		return
	}
	if kind == "explorer-close" {
		c.closeExplorerOpen()
		e.Close()
		// A closed explorer also ends any edit session opened from it.
		d.mu.Lock()
		if d.editor != nil {
			d.editor.Close()
		}
		d.mu.Unlock()
		return
	}
	if kind == "explorer-open" {
		// A new explorer open drops any edit session; the newest open wins.
		d.mu.Lock()
		if d.editor != nil {
			d.editor.Close()
		}
		d.mu.Unlock()
		// The newest open supersedes any open still in flight.
		ctx, gen := c.beginOpen()
		c.wg.Add(1)
		go func() {
			defer c.wg.Done()
			d.runOpen(ctx, c, e, id, gen)
		}()
		return
	}
	if kind == "sync" {
		if !c.syncActive.CompareAndSwap(false, true) {
			d.writeExplorerErr(c, id, "busy")
			return
		}
		c.wg.Add(1)
		go func() {
			defer c.wg.Done()
			defer c.syncActive.Store(false)
			d.runSync(c, e, id)
		}()
		return
	}
	if c.inflight.Add(1) > duxMaxPasswordIO {
		c.inflight.Add(-1)
		d.writeExplorerErr(c, id, "busy")
		return
	}
	c.wg.Add(1)
	go func() {
		defer c.wg.Done()
		defer c.inflight.Add(-1)
		switch kind {
		case "password":
			d.runPassword(c, e, id, req.itemID)
		case "item-details":
			d.runDetails(c, e, id, req.itemID)
		case "field":
			d.runField(c, e, id, req.itemID, req.index)
		case "totp":
			d.runTOTP(c, e, id, req.itemID)
		case "copy":
			d.runCopy(c, e, req)
		}
	}()
}

type duxDetailsField struct {
	Index int     `json:"index"`
	Name  *string `json:"name"`
}
type duxDetailsMsg struct {
	Version string            `json:"version"`
	Type    string            `json:"type"`
	ID      string            `json:"id"`
	ItemID  string            `json:"itemId"`
	Notes   *string           `json:"notes"`
	Fields  []duxDetailsField `json:"fields"`
}

func (d *DuxServer) runDetails(c *duxConn, e DuxExplorer, id, itemID string) {
	det, code := e.Details(c.ctx, itemID)
	if c.ctx.Err() != nil {
		return
	}
	var line []byte
	if code == "" {
		msg := duxDetailsMsg{duxVersion, "item-details", id, itemID, det.Notes, make([]duxDetailsField, len(det.FieldNames))}
		for i, n := range det.FieldNames {
			msg.Fields[i] = duxDetailsField{i, n}
		}
		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		if enc.Encode(msg) != nil {
			code = "unavailable"
		} else if line = buf.Bytes(); len(line) > duxMaxOut {
			clear(line)
			line, code = nil, "too-large"
		}
	}
	if code != "" {
		d.writeExplorerErr(c, id, code)
		return
	}
	c.wmu.Lock()
	_ = c.writeLine(line)
	c.wmu.Unlock()
	clear(line)
}

func (d *DuxServer) runField(c *duxConn, e DuxExplorer, id, itemID string, index int) {
	val, code := e.Field(c.ctx, itemID, index)
	defer clear(val)
	if c.ctx.Err() != nil {
		return
	}
	if code == "" && !utf8.Valid(val) {
		code = "unavailable"
	}
	if code != "" {
		d.writeExplorerErr(c, id, code)
		return
	}
	line := make([]byte, 0, len(val)*6+256)
	line = append(line, `{"version":"`+duxVersion+`","type":"field","id":"`+id+`","itemId":"`+itemID+`","index":`...)
	line = strconv.AppendInt(line, int64(index), 10)
	line = append(line, `,"value":`...)
	line = appendJSONBytes(line, val)
	line = append(line, '}', '\n')
	c.wmu.Lock()
	_ = c.writeLine(line)
	c.wmu.Unlock()
	clear(line)
}

func (d *DuxServer) runCopy(c *duxConn, e DuxExplorer, req duxExplorerReq) {
	d.mu.Lock()
	clearAfter := d.clipboardClear
	has := d.hasClear
	d.mu.Unlock()
	if !has {
		clearAfter = 30
	}
	code := e.Copy(c.ctx, req.itemID, req.what, req.index, clearAfter)
	if c.ctx.Err() != nil {
		return
	}
	if code != "" {
		d.writeExplorerErr(c, req.id, code)
		return
	}
	var after *int
	if clearAfter > 0 {
		after = &clearAfter
	}
	c.wmu.Lock()
	_ = c.write(duxCopiedMsg{duxVersion, "copied", req.id, after})
	c.wmu.Unlock()
}

func (d *DuxServer) writeExplorerErr(c *duxConn, id, code string) {
	c.wmu.Lock()
	_ = c.write(duxExplorerErrMsg{duxVersion, "explorer-error", id, code})
	c.wmu.Unlock()
}

func (d *DuxServer) runOpen(ctx context.Context, c *duxConn, e DuxExplorer, id string, gen uint64) {
	items, hint, code := e.Open(ctx)
	if ctx.Err() != nil {
		return
	}
	if code != "" {
		c.endOpen(gen) // free before the reply, so Dux may reopen at once
		d.writeExplorerErr(c, id, code)
		return
	}
	if hint != nil && !ValidOrigin(*hint) {
		hint = nil
	}
	var chunk []json.RawMessage
	size := 0
	send := func(done bool) bool {
		if chunk == nil {
			chunk = []json.RawMessage{}
		}
		var msg any = duxItemsMsg{duxVersion, "explorer-items", id, chunk, false}
		if done {
			c.endOpen(gen) // free before the final line
			msg = duxItemsDoneMsg{duxVersion, "explorer-items", id, chunk, true, hint}
		}
		c.wmu.Lock()
		err := c.write(msg)
		c.wmu.Unlock()
		chunk, size = nil, 0
		return err == nil
	}
	for _, item := range items {
		if item.URIs == nil {
			item.URIs = []string{}
		}
		limit := explorerMaxItemJSON
		if hint == nil {
			item.HintMatch = nil
		} else {
			if item.HintMatch == nil {
				item.HintMatch = new(bool)
			}
			// The flag is wire overhead. The 16 KiB limit applies to vault metadata.
			limit += len(`,"hintMatch":`) + len(strconv.FormatBool(*item.HintMatch))
		}
		raw, err := json.Marshal(item)
		if err != nil || len(raw) > limit {
			continue
		}
		if len(chunk) > 0 && (len(chunk) >= duxItemsPerLine || size+len(raw) > duxChunkBytes) && !send(false) {
			return
		}
		chunk = append(chunk, raw)
		size += len(raw)
	}
	send(true)
}

func (d *DuxServer) runPassword(c *duxConn, e DuxExplorer, id, itemID string) {
	pw, code := e.Password(c.ctx, itemID)
	defer clear(pw)
	if c.ctx.Err() != nil {
		return
	}
	if code == "" && (len(pw) == 0 || !utf8.Valid(pw)) {
		code = "unavailable"
	}
	if code != "" {
		d.writeExplorerErr(c, id, code)
		return
	}
	line := make([]byte, 0, len(pw)*2+256)
	line = append(line, `{"version":"`+duxVersion+`","type":"password","id":"`+id+`","itemId":"`+itemID+`","password":`...)
	line = appendJSONBytes(line, pw)
	line = append(line, '}', '\n')
	c.wmu.Lock()
	_ = c.writeLine(line)
	c.wmu.Unlock()
	clear(line)
}

// runTOTP reads the current one-time code and its period. The code is never
// logged. The reply holds the code, the period and the seconds left.
func (d *DuxServer) runTOTP(c *duxConn, e DuxExplorer, id, itemID string) {
	code, period, remaining, errCode := e.TOTP(c.ctx, itemID)
	defer clear(code)
	if c.ctx.Err() != nil {
		return
	}
	if errCode != "" {
		d.writeExplorerErr(c, id, errCode)
		return
	}
	line := make([]byte, 0, len(code)*2+256)
	line = append(line, `{"version":"`+duxVersion+`","type":"totp","id":"`+id+`","itemId":"`+itemID+`","code":`...)
	line = appendJSONBytes(line, code)
	line = strconv.AppendInt(append(line, `,"period":`...), int64(period), 10)
	line = strconv.AppendInt(append(line, `,"remaining":`...), int64(remaining), 10)
	line = append(line, '}', '\n')
	c.wmu.Lock()
	_ = c.writeLine(line)
	c.wmu.Unlock()
	clear(line)
}

// runSync runs rbw sync, rebuilds the match index and replies synced. Dux then
// sends explorer-open again.
func (d *DuxServer) runSync(c *duxConn, e DuxExplorer, id string) {
	code := e.Sync(c.ctx)
	if c.ctx.Err() != nil {
		return
	}
	if code != "" {
		d.writeExplorerErr(c, id, code)
		return
	}
	c.wmu.Lock()
	_ = c.write(duxSyncedMsg{duxVersion, "synced", id})
	c.wmu.Unlock()
}

// appendJSONBytes appends s as a JSON string without making a string copy.
// s must be valid UTF-8.
func appendJSONBytes(dst, s []byte) []byte {
	const hexDigits = "0123456789abcdef"
	dst = append(dst, '"')
	for _, b := range s {
		switch {
		case b == '"' || b == '\\':
			dst = append(dst, '\\', b)
		case b < 0x20 || b == 0x7f:
			dst = append(dst, '\\', 'u', '0', '0', hexDigits[b>>4], hexDigits[b&15])
		default:
			dst = append(dst, b)
		}
	}
	return append(dst, '"')
}

func (d *DuxServer) clearPending(p *duxPending) {
	d.mu.Lock()
	if d.pending == p {
		d.pending = nil
	}
	d.mu.Unlock()
}
