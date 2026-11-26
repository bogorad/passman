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
	if err == nil {
		line = append(line, '\n')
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
		d.mu.Lock()
		if d.cur != nil || ctx.Err() != nil {
			d.mu.Unlock()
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

func (d *DuxServer) clearPending(p *duxPending) {
	d.mu.Lock()
	if d.pending == p {
		d.pending = nil
	}
	d.mu.Unlock()
}
