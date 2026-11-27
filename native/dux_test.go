package broker

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type duxHarness struct {
	t      *testing.T
	d      *DuxServer
	path   string
	cancel context.CancelFunc
	done   chan error
}

func newDuxHarness(t *testing.T) *duxHarness {
	t.Helper()
	path := filepath.Join(t.TempDir(), "dux.sock")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	h := &duxHarness{t: t, d: NewDuxServer(), path: path, cancel: cancel, done: make(chan error, 1)}
	go func() { h.done <- h.d.Serve(ctx, l) }()
	t.Cleanup(func() {
		cancel()
		select {
		case <-h.done:
		case <-time.After(5 * time.Second):
			t.Error("Serve did not return")
		}
	})
	return h
}

type duxClient struct {
	t  *testing.T
	c  net.Conn
	br *bufio.Reader
}

func (h *duxHarness) dial() *duxClient {
	h.t.Helper()
	c, err := net.Dial("unix", h.path)
	if err != nil {
		h.t.Fatal(err)
	}
	h.t.Cleanup(func() { c.Close() })
	return &duxClient{t: h.t, c: c, br: bufio.NewReader(c)}
}

// connect dials and reads the initial state message.
func (h *duxHarness) connect() *duxClient {
	h.t.Helper()
	c := h.dial()
	m := c.read()
	if m["type"] != "state" {
		h.t.Fatalf("first message %v", m)
	}
	waitFor(h.t, h.d.Connected)
	return c
}

func waitFor(t *testing.T, f func() bool) {
	t.Helper()
	for i := 0; i < 500; i++ {
		if f() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("condition not reached")
}

func (c *duxClient) read() map[string]any {
	c.t.Helper()
	_ = c.c.SetReadDeadline(time.Now().Add(5 * time.Second))
	line, err := c.br.ReadBytes('\n')
	if err != nil {
		c.t.Fatalf("read: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(line, &m); err != nil {
		c.t.Fatal(err)
	}
	if m["version"] != "passman-dux/3" {
		c.t.Fatalf("bad version in %v", m)
	}
	return m
}

func (c *duxClient) send(s string) {
	c.t.Helper()
	if _, err := c.c.Write([]byte(s + "\n")); err != nil {
		c.t.Fatal(err)
	}
}

func (c *duxClient) answer(id string, approved bool, pin string) {
	s := `{"version":"passman-dux/3","type":"answer","id":"` + id + `","approved":`
	if approved {
		s += "true"
	} else {
		s += "false"
	}
	if pin != "" {
		s += `,"pin":"` + pin + `"`
	}
	c.send(s + "}")
}

func (c *duxClient) expectClosed() {
	c.t.Helper()
	_ = c.c.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := c.br.ReadByte(); err == nil {
		c.t.Fatal("expected closed connection")
	} else if ne, ok := err.(net.Error); ok && ne.Timeout() {
		c.t.Fatal("connection not closed")
	}
}

type promptResult struct {
	ans DuxAnswer
	err error
}

func (h *duxHarness) prompt(ctx context.Context, p DuxPrompt) chan promptResult {
	ch := make(chan promptResult, 1)
	go func() {
		a, err := h.d.Prompt(ctx, p)
		ch <- promptResult{a, err}
	}()
	return ch
}

func getResult(t *testing.T, ch chan promptResult) promptResult {
	t.Helper()
	select {
	case r := <-ch:
		return r
	case <-time.After(5 * time.Second):
		t.Fatal("prompt did not return")
	}
	return promptResult{}
}

var testPrompt = DuxPrompt{Item: "Example", Site: "https://example.com"}

func TestDuxStateOnConnectAndChange(t *testing.T) {
	h := newDuxHarness(t)
	c := h.dial()
	if m := c.read(); m["type"] != "state" || m["pin"] != "needed" {
		t.Fatalf("got %v", m)
	}
	h.d.SetPINState(true)
	if m := c.read(); m["type"] != "state" || m["pin"] != "given" {
		t.Fatalf("got %v", m)
	}
	h.d.SetPINState(false)
	if m := c.read(); m["pin"] != "needed" {
		t.Fatalf("got %v", m)
	}
	c.c.Close()
	waitFor(t, func() bool { return !h.d.Connected() })
	h.d.SetPINState(true)
	c2 := h.dial()
	if m := c2.read(); m["pin"] != "given" {
		t.Fatalf("got %v", m)
	}
}

func TestDuxApproveWithPIN(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	p := testPrompt
	p.PINRequired = true
	p.Overwrite = true
	p.EmbeddedIn = "https://top.example"
	ch := h.prompt(context.Background(), p)
	m := c.read()
	if m["type"] != "prompt" || m["item"] != "Example" || m["site"] != "https://example.com" ||
		m["embeddedIn"] != "https://top.example" || m["pinRequired"] != true || m["overwrite"] != true {
		t.Fatalf("got %v", m)
	}
	id := m["id"].(string)
	if !validDuxID(id) {
		t.Fatalf("bad id %q", id)
	}
	c.answer(id, true, "123456")
	r := getResult(t, ch)
	if r.err != nil || !r.ans.Approved || string(r.ans.PIN) != "123456" {
		t.Fatalf("got %+v", r)
	}
}

func TestDuxApproveWithoutPIN(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	ch := h.prompt(context.Background(), testPrompt)
	m := c.read()
	if _, has := m["embeddedIn"]; has || m["pinRequired"] != false {
		t.Fatalf("got %v", m)
	}
	c.answer(m["id"].(string), true, "")
	r := getResult(t, ch)
	if r.err != nil || !r.ans.Approved || r.ans.PIN != nil {
		t.Fatalf("got %+v", r)
	}
}

func TestDuxDeny(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	p := testPrompt
	p.PINRequired = true
	ch := h.prompt(context.Background(), p)
	c.answer(c.read()["id"].(string), false, "")
	r := getResult(t, ch)
	if r.err != nil || r.ans.Approved || r.ans.PIN != nil {
		t.Fatalf("got %+v", r)
	}
	if !h.d.Connected() {
		t.Fatal("deny must keep the connection")
	}
}

func TestDuxPINNotRequiredButGiven(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	ch := h.prompt(context.Background(), testPrompt)
	c.answer(c.read()["id"].(string), true, "123456")
	r := getResult(t, ch)
	if !errors.Is(r.err, ErrDuxUnavailable) || r.ans.Approved {
		t.Fatalf("got %+v", r)
	}
	c.expectClosed()
}

func TestDuxPINRequiredButMissing(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	p := testPrompt
	p.PINRequired = true
	ch := h.prompt(context.Background(), p)
	c.answer(c.read()["id"].(string), true, "")
	if r := getResult(t, ch); !errors.Is(r.err, ErrDuxUnavailable) || r.ans.Approved {
		t.Fatalf("got %+v", r)
	}
	c.expectClosed()
}

func TestDuxProtocolErrors(t *testing.T) {
	id := strings.Repeat("a", 32)
	base := `{"version":"passman-dux/3","type":"answer","id":"` + id + `","approved":false`
	cases := map[string]string{
		"bad pin short":   `{"version":"passman-dux/3","type":"answer","id":"` + id + `","approved":true,"pin":"12345"}`,
		"bad pin letters": `{"version":"passman-dux/3","type":"answer","id":"` + id + `","approved":true,"pin":"12345a"}`,
		"bad pin number":  `{"version":"passman-dux/3","type":"answer","id":"` + id + `","approved":true,"pin":123456}`,
		"pin on deny":     base + `,"pin":"123456"}`,
		"unknown field":   base + `,"extra":1}`,
		"duplicate key":   base + `,"approved":true}`,
		"wrong type":      `{"version":"passman-dux/3","type":"answer","id":"` + id + `","approved":"yes"}`,
		"trailing data":   base + `} {}`,
		"bad version":     `{"version":"x","type":"answer","id":"` + id + `","approved":false}`,
		"bad type":        `{"version":"passman-dux/3","type":"state","id":"` + id + `","approved":false}`,
		"bad id":          `{"version":"passman-dux/3","type":"answer","id":"ZZ","approved":false}`,
		"not json":        `hello`,
		"missing field":   `{"version":"passman-dux/3","type":"answer","id":"` + id + `"}`,
		"oversize":        base + `,"pad":"` + strings.Repeat("x", 5000) + `"}`,
	}
	for name, line := range cases {
		t.Run(name, func(t *testing.T) {
			h := newDuxHarness(t)
			c := h.connect()
			c.send(line)
			c.expectClosed()
			waitFor(t, func() bool { return !h.d.Connected() })
		})
	}
}

func TestDuxOversizeWithoutNewline(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	if _, err := c.c.Write([]byte(strings.Repeat("x", 6000))); err != nil {
		t.Fatal(err)
	}
	c.expectClosed()
}

func TestDuxSecondConnectionRefused(t *testing.T) {
	h := newDuxHarness(t)
	first := h.connect()
	second := h.dial()
	second.expectClosed()
	if !h.d.Connected() {
		t.Fatal("first connection lost")
	}
	h.d.SetPINState(true)
	if m := first.read(); m["pin"] != "given" {
		t.Fatalf("got %v", m)
	}
	first.c.Close()
	waitFor(t, func() bool { return !h.d.Connected() })
	third := h.dial()
	if m := third.read(); m["type"] != "state" {
		t.Fatalf("got %v", m)
	}
	waitFor(t, h.d.Connected)
}

func TestDuxPromptNoPeer(t *testing.T) {
	d := NewDuxServer()
	start := time.Now()
	_, err := d.Prompt(context.Background(), testPrompt)
	if !errors.Is(err, ErrDuxUnavailable) || time.Since(start) > time.Second {
		t.Fatalf("err %v after %v", err, time.Since(start))
	}
}

func TestDuxPromptInvalid(t *testing.T) {
	h := newDuxHarness(t)
	h.connect()
	for _, p := range []DuxPrompt{
		{Item: "", Site: "https://example.com"},
		{Item: "x", Site: "https://example.com/path"},
		{Item: "x", Site: "https://example.com", EmbeddedIn: "https://example.com"},
		{Item: "x", Site: "https://example.com", EmbeddedIn: "bogus"},
		{Item: strings.Repeat("a", 513), Site: "https://example.com"},
	} {
		if _, err := h.d.Prompt(context.Background(), p); err == nil || errors.Is(err, ErrDuxUnavailable) {
			t.Fatalf("prompt %+v: %v", p, err)
		}
	}
}

func TestDuxBusy(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	ch := h.prompt(context.Background(), testPrompt)
	id := c.read()["id"].(string)
	if _, err := h.d.Prompt(context.Background(), testPrompt); !errors.Is(err, ErrDuxBusy) {
		t.Fatalf("got %v", err)
	}
	c.answer(id, false, "")
	if r := getResult(t, ch); r.err != nil {
		t.Fatal(r.err)
	}
}

func TestDuxCancelSendsCancel(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	ctx, cancel := context.WithCancel(context.Background())
	ch := h.prompt(ctx, testPrompt)
	id := c.read()["id"].(string)
	cancel()
	r := getResult(t, ch)
	if !errors.Is(r.err, context.Canceled) {
		t.Fatalf("got %v", r.err)
	}
	m := c.read()
	if m["type"] != "cancel" || m["id"] != id {
		t.Fatalf("got %v", m)
	}
	// A stale answer is ignored and the connection stays up.
	c.answer(id, true, "")
	h.d.SetPINState(true)
	if m := c.read(); m["type"] != "state" {
		t.Fatalf("got %v", m)
	}
	if !h.d.Connected() {
		t.Fatal("connection lost")
	}
}

func TestDuxDisconnectDuringWait(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	ch := h.prompt(context.Background(), testPrompt)
	c.read()
	c.c.Close()
	if r := getResult(t, ch); !errors.Is(r.err, ErrDuxUnavailable) || r.ans.Approved {
		t.Fatalf("got %+v", r)
	}
}

func TestDuxStaleAnswerIgnored(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	ch := h.prompt(context.Background(), testPrompt)
	id := c.read()["id"].(string)
	c.answer(strings.Repeat("0", 32), true, "")
	select {
	case r := <-ch:
		t.Fatalf("stale answer completed prompt: %+v", r)
	case <-time.After(100 * time.Millisecond):
	}
	c.answer(id, false, "")
	if r := getResult(t, ch); r.err != nil || r.ans.Approved {
		t.Fatalf("got %+v", r)
	}
}

func TestDuxServeReturnsOnCancel(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	ch := h.prompt(context.Background(), testPrompt)
	c.read()
	h.cancel()
	select {
	case err := <-h.done:
		h.done <- err // for cleanup
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("got %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Serve did not return")
	}
	if r := getResult(t, ch); !errors.Is(r.err, ErrDuxUnavailable) {
		t.Fatalf("got %+v", r)
	}
	c.expectClosed()
	if h.d.Connected() {
		t.Fatal("still connected")
	}
}
