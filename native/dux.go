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
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

// Dux socket: broker side of the passman-dux/1 protocol. Dux is UI only. It
// shows approval prompts and returns the vault PIN. It never receives secrets.

const duxVersion = "passman-dux/1"
const duxMaxLine = 4096
const duxWriteTimeout = 5 * time.Second

var ErrDuxUnavailable = errors.New("dux-unavailable")
var ErrDuxBusy = errors.New("dux-busy")

type DuxPrompt struct {
	Item, Site, EmbeddedIn string
	PINRequired, Overwrite bool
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
	c   *net.UnixConn
	wmu sync.Mutex // serializes wire writes
	// ctx ends when the connection ends. Explorer work runs under it.
	ctx       context.Context
	cancel    context.CancelFunc
	wg        sync.WaitGroup // explorer handlers
	exploring atomic.Bool    // an explorer-open is running
	inflight  atomic.Int32   // running password requests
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
	pinGiven bool
	explorer DuxExplorer
}

func NewDuxServer() *DuxServer { return &DuxServer{} }

func (d *DuxServer) Connected() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.cur != nil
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

type duxState struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	PIN     string `json:"pin"`
}
type duxPromptMsg struct {
	Version     string `json:"version"`
	Type        string `json:"type"`
	ID          string `json:"id"`
	Item        string `json:"item"`
	Site        string `json:"site"`
	EmbeddedIn  string `json:"embeddedIn,omitempty"`
	PINRequired bool   `json:"pinRequired"`
	Overwrite   bool   `json:"overwrite"`
}
type duxCancelMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	ID      string `json:"id"`
}

func stateMsg(given bool) duxState {
	p := "needed"
	if given {
		p = "given"
	}
	return duxState{duxVersion, "state", p}
}

// SetPINState records the PIN state and tells the connected Dux, if any.
func (d *DuxServer) SetPINState(given bool) {
	d.mu.Lock()
	if d.pinGiven == given {
		d.mu.Unlock()
		return
	}
	d.pinGiven = given
	c := d.cur
	if c == nil {
		d.mu.Unlock()
		return
	}
	c.wmu.Lock() // taken before mu is released: keeps wire order
	d.mu.Unlock()
	defer c.wmu.Unlock()
	_ = c.write(stateMsg(given))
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
			d.mu.Lock()
			if d.cur != nil {
				_ = d.cur.c.Close()
			}
			d.mu.Unlock()
		case <-stop:
		}
	}()
	defer func() {
		close(stop)
		<-watcherDone
		d.mu.Lock()
		if d.cur != nil {
			_ = d.cur.c.Close()
		}
		d.mu.Unlock()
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
		d.mu.Lock()
		if d.cur != nil || ctx.Err() != nil {
			d.mu.Unlock()
			c.cancel()
			_ = conn.Close()
			continue
		}
		d.cur = c
		given := d.pinGiven
		c.wmu.Lock()
		d.mu.Unlock()
		wg.Add(1)
		go func() {
			defer wg.Done()
			func() {
				defer c.wmu.Unlock()
				_ = c.write(stateMsg(given))
			}()
			d.readLoop(c)
		}()
	}
}

// readLoop reads answers until the connection ends, then releases the slot.
func (d *DuxServer) readLoop(c *duxConn) {
	br := bufio.NewReaderSize(c.c, duxMaxLine+1)
	for {
		line, err := br.ReadSlice('\n')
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
	if d.cur == c {
		d.cur = nil
	}
	if p := d.pending; p != nil && p.conn == c {
		d.pending = nil
		p.ch <- duxResult{err: ErrDuxUnavailable}
	}
	d.mu.Unlock()
}

// handleLine returns false on a protocol error.
func (d *DuxServer) handleLine(c *duxConn, line []byte) bool {
	id, approved, pin, ok := parseDuxAnswer(line)
	defer clear(pin)
	if !ok {
		kind, id, itemID, ok := parseDuxExplorerRequest(line)
		if !ok {
			return false
		}
		d.startExplorer(c, kind, id, itemID)
		return true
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

func (d *DuxServer) Prompt(ctx context.Context, p DuxPrompt) (DuxAnswer, error) {
	if !validText(p.Item, 512) || !ValidOrigin(p.Site) || (p.EmbeddedIn != "" && (!ValidOrigin(p.EmbeddedIn) || p.EmbeddedIn == p.Site)) {
		return DuxAnswer{}, errInvalid
	}
	if ctx.Err() != nil {
		return DuxAnswer{}, ctx.Err()
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return DuxAnswer{}, err
	}
	id := hex.EncodeToString(raw[:])
	d.mu.Lock()
	c := d.cur
	if c == nil {
		d.mu.Unlock()
		return DuxAnswer{}, ErrDuxUnavailable
	}
	if d.pending != nil {
		d.mu.Unlock()
		return DuxAnswer{}, ErrDuxBusy
	}
	pp := &duxPending{id: id, pinRequired: p.PINRequired, conn: c, ch: make(chan duxResult, 1)}
	d.pending = pp
	c.wmu.Lock()
	d.mu.Unlock()
	err := c.write(duxPromptMsg{duxVersion, "prompt", id, p.Item, p.Site, p.EmbeddedIn, p.PINRequired, p.Overwrite})
	c.wmu.Unlock()
	if err != nil {
		d.clearPending(pp)
		return DuxAnswer{}, ErrDuxUnavailable
	}
	select {
	case r := <-pp.ch:
		return r.ans, r.err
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
		return DuxAnswer{}, ctx.Err()
	}
}

// Vault explorer messages. Dux sends explorer-open and password requests. The
// broker answers with explorer-items, password or explorer-error. Lines from
// the broker may be longer than duxMaxLine, but never longer than duxMaxOut.

const (
	duxMaxOut        = 64 * 1024
	duxItemsPerLine  = 100
	duxChunkBytes    = 40 * 1024
	duxMaxItemBytes  = 16 * 1024
	duxMaxPasswordIO = 4
)

// ExplorerItem is one Login item for the explorer. It never holds a password.
type ExplorerItem struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	User   *string  `json:"user"`
	Folder *string  `json:"folder"`
	URIs   []string `json:"uris"`
}

// DuxExplorer is the broker side of the explorer. The code is empty on
// success, else vault-locked, unavailable or (Password only) item-not-found.
// The caller clears the password buffer.
type DuxExplorer interface {
	Open(ctx context.Context) (items []ExplorerItem, hint *string, code string)
	Password(ctx context.Context, itemID string) (password []byte, code string)
}

// SetExplorer sets the explorer. Without one, requests get unavailable.
func (d *DuxServer) SetExplorer(e DuxExplorer) {
	d.mu.Lock()
	d.explorer = e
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

// parseDuxExplorerRequest strictly decodes explorer-open and password lines.
func parseDuxExplorerRequest(line []byte) (kind, id, itemID string, ok bool) {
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
	if required(f, "version", "type", "id") != nil {
		return
	}
	var version string
	if json.Unmarshal(f["version"], &version) != nil || version != duxVersion ||
		json.Unmarshal(f["type"], &kind) != nil ||
		json.Unmarshal(f["id"], &id) != nil || !validDuxID(id) {
		return "", "", "", false
	}
	switch kind {
	case "explorer-open":
		if len(f) != 3 {
			return "", "", "", false
		}
	case "password":
		if len(f) != 4 || required(f, "itemId") != nil || json.Unmarshal(f["itemId"], &itemID) != nil || !rbwID.MatchString(itemID) {
			return "", "", "", false
		}
	default:
		return "", "", "", false
	}
	return kind, id, itemID, true
}

// startExplorer runs one explorer request off the read loop.
func (d *DuxServer) startExplorer(c *duxConn, kind, id, itemID string) {
	d.mu.Lock()
	e := d.explorer
	d.mu.Unlock()
	fail := func(code string) { d.writeExplorerErr(c, id, code) }
	if e == nil {
		fail("unavailable")
		return
	}
	if kind == "explorer-open" {
		if !c.exploring.CompareAndSwap(false, true) {
			fail("busy")
			return
		}
	} else if c.inflight.Add(1) > duxMaxPasswordIO {
		c.inflight.Add(-1)
		fail("busy")
		return
	}
	c.wg.Add(1)
	go func() {
		defer c.wg.Done()
		if kind == "explorer-open" {
			defer c.exploring.Store(false)
			d.runOpen(c, e, id)
		} else {
			defer c.inflight.Add(-1)
			d.runPassword(c, e, id, itemID)
		}
	}()
}

func (d *DuxServer) writeExplorerErr(c *duxConn, id, code string) {
	c.wmu.Lock()
	_ = c.write(duxExplorerErrMsg{duxVersion, "explorer-error", id, code})
	c.wmu.Unlock()
}

func (d *DuxServer) runOpen(c *duxConn, e DuxExplorer, id string) {
	items, hint, code := e.Open(c.ctx)
	if c.ctx.Err() != nil {
		return
	}
	if code != "" {
		c.exploring.Store(false) // free before the reply, so Dux may reopen at once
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
			c.exploring.Store(false) // free before the final line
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
		raw, err := json.Marshal(item)
		if err != nil || len(raw) > duxMaxItemBytes {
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
