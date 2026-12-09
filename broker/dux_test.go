package broker

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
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
	// A short temporary directory keeps the unix socket path under the length
	// limit even when TMPDIR and the test name are long.
	dir, err := os.MkdirTemp("", "dux-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	path := filepath.Join(dir, "dux.sock")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	h := &duxHarness{t: t, d: NewDuxServer(), path: path, cancel: cancel, done: make(chan error, 1)}
	h.d.Vault = func(_ context.Context, send func(bool, bool)) { send(false, false) }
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

// connect dials, answers the broker hello and reads the vault message.
func (h *duxHarness) connect() *duxClient {
	h.t.Helper()
	c := h.dial()
	if m := c.read(); m["type"] != "hello" {
		h.t.Fatalf("first message %v", m)
	}
	c.send(fmt.Sprintf(`{"version":%q,"type":"hello","clipboardClear":30}`, duxVersion))
	if m := c.read(); m["type"] != "vault" {
		h.t.Fatalf("after hello %v", m)
	}
	waitFor(h.t, h.d.Connected)
	return c
}

// dialHello dials and reads the broker hello but does not answer it.
func (h *duxHarness) dialHello() *duxClient {
	h.t.Helper()
	c := h.dial()
	if m := c.read(); m["type"] != "hello" {
		h.t.Fatalf("first message %v", m)
	}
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
	if m["version"] != duxVersion {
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
	s := `{"version":"` + duxVersion + `","type":"answer","id":"` + id + `","approved":`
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
		a, _, err := h.d.Prompt(ctx, p)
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

func TestDuxHelloThenVaultOnConnectAndChange(t *testing.T) {
	h := newDuxHarness(t)
	c := h.dialHello()
	c.send(fmt.Sprintf(`{"version":%q,"type":"hello","clipboardClear":60}`, duxVersion))
	if m := c.read(); m["type"] != "vault" || m["pin"] != "needed" || m["locked"] != false {
		t.Fatalf("got %v", m)
	}
	waitFor(t, h.d.Connected)
	h.d.SetVaultState(false, true)
	if m := c.read(); m["type"] != "vault" || m["pin"] != "given" {
		t.Fatalf("got %v", m)
	}
	h.d.SetVaultState(true, false)
	if m := c.read(); m["type"] != "vault" || m["pin"] != "needed" || m["locked"] != true {
		t.Fatalf("got %v", m)
	}
	if got := h.d.ClipboardClear(); got != 60 {
		t.Fatalf("clear %d", got)
	}
	c.c.Close()
	waitFor(t, func() bool { return !h.d.Connected() })
	if got := h.d.ClipboardClear(); got != 30 {
		t.Fatalf("clear with no Dux %d", got)
	}
}

func TestDuxRejectsBadHello(t *testing.T) {
	for name, line := range map[string]string{
		"wrong version":  `{"version":"passman-dux/4","type":"hello","clipboardClear":30}`,
		"wrong type":     `{"version":"passman-dux/9","type":"state","clipboardClear":30}`,
		"bad clear":      `{"version":"passman-dux/9","type":"hello","clipboardClear":42}`,
		"missing clear":  `{"version":"passman-dux/9","type":"hello"}`,
		"extra field":    `{"version":"passman-dux/9","type":"hello","clipboardClear":30,"x":1}`,
		"duplicate key":  `{"version":"passman-dux/9","type":"hello","clipboardClear":30,"clipboardClear":30}`,
		"not json":       `hello`,
	} {
		t.Run(name, func(t *testing.T) {
			h := newDuxHarness(t)
			c := h.dialHello()
			c.send(line)
			c.expectClosed()
			waitFor(t, func() bool { return !h.d.Connected() })
		})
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
		m["embeddedIn"] != "https://top.example" || m["pinRequired"] != true || m["overwrite"] != true ||
		m["totp"] != false || m["otp"] != false {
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

func TestDuxPromptCarriesOTPFlag(t *testing.T) {
	for _, p := range []DuxPrompt{{Item: "Example", Site: "https://example.com", TOTP: true}, {Item: "Example", Site: "https://example.com", OTP: true}} {
		h := newDuxHarness(t)
		c := h.connect()
		ch := h.prompt(context.Background(), p)
		m := c.read()
		if m["type"] != "prompt" || m["totp"] != p.TOTP || m["otp"] != p.OTP {
			t.Fatalf("got %v", m)
		}
		c.answer(m["id"].(string), false, "")
		getResult(t, ch)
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
	m := c.read()
	c.answer(m["id"].(string), false, "")
	r := getResult(t, ch)
	if r.err != nil || r.ans.Approved || r.ans.PIN != nil {
		t.Fatalf("got %+v", r)
	}
}

func TestDuxAnswerLineValidation(t *testing.T) {
	id := strings.Repeat("a", 32)
	answer := `{"version":"passman-dux/9","type":"answer","id":"` + id + `","approved":true}`
	base := `{"version":"passman-dux/9","type":"answer","id":"` + id + `","approved":false`
	cases := map[string]string{
		"pin not six":       `{"version":"passman-dux/9","type":"answer","id":"` + id + `","approved":true,"pin":"12345a"}`,
		"bad pin number":    `{"version":"passman-dux/9","type":"answer","id":"` + id + `","approved":true,"pin":123456}`,
		"pin on deny":       base + `,"pin":"123456"}`,
		"unknown field":     base + `,"extra":1}`,
		"duplicate key":     base + `,"approved":true}`,
		"wrong type":        `{"version":"passman-dux/9","type":"answer","id":"` + id + `","approved":"yes"}`,
		"trailing data":     answer + ` {}`,
		"bad version":       `{"version":"x","type":"answer","id":"` + id + `","approved":false}`,
		"bad id":            `{"version":"passman-dux/9","type":"answer","id":"ZZ","approved":false}`,
		"not json":          `hello`,
		"missing field":     `{"version":"passman-dux/9","type":"answer","id":"` + id + `"}`,
		"oversize":          base + `,"pad":"` + strings.Repeat("x", 5000) + `"}`,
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
	if _, err := c.c.Write([]byte(strings.Repeat("x", duxMaxEditLine+2000))); err != nil {
		t.Fatal(err)
	}
	c.expectClosed()
}

func TestDuxSecondConnectionReplaces(t *testing.T) {
	h := newDuxHarness(t)
	first := h.connect()
	ch := h.prompt(context.Background(), testPrompt)
	first.read() // the prompt
	second := h.connect()
	// The old connection is closed and its pending prompt ends as unavailable.
	first.expectClosed()
	if r := getResult(t, ch); !errors.Is(r.err, ErrDuxUnavailable) {
		t.Fatalf("old prompt %+v", r)
	}
	if !h.d.Connected() {
		t.Fatal("new connection lost")
	}
	h.d.SetVaultState(false, true)
	if m := second.read(); m["type"] != "vault" || m["pin"] != "given" {
		t.Fatalf("got %v", m)
	}
}

func TestDuxPromptNoPeer(t *testing.T) {
	d := NewDuxServer()
	start := time.Now()
	_, id, err := d.Prompt(context.Background(), testPrompt)
	if !errors.Is(err, ErrDuxUnavailable) || id != "" || time.Since(start) > time.Second {
		t.Fatalf("err %v id %q after %v", err, id, time.Since(start))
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
		if _, _, err := h.d.Prompt(context.Background(), p); err == nil || errors.Is(err, ErrDuxUnavailable) {
			t.Fatalf("prompt %+v: %v", p, err)
		}
	}
}

func TestDuxBusy(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	ch := h.prompt(context.Background(), testPrompt)
	id := c.read()["id"].(string)
	if _, _, err := h.d.Prompt(context.Background(), testPrompt); !errors.Is(err, ErrDuxBusy) {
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
	h.d.SetVaultState(false, true)
	if m := c.read(); m["type"] != "vault" {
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

func TestDuxNoticesAndPromptResult(t *testing.T) {
	h := newDuxHarness(t)
	if err := h.d.Notice(DuxNotice{Code: "totp-failed"}); !errors.Is(err, ErrDuxUnavailable) {
		t.Fatal("notice with no Dux:", err)
	}
	c := h.connect()
	after := 30
	if err := h.d.Notice(DuxNotice{Code: "totp-copied", ClearAfter: &after}); err != nil {
		t.Fatal(err)
	}
	if m := c.read(); m["type"] != "notice" || m["code"] != "totp-copied" || m["clearAfter"] != float64(30) {
		t.Fatalf("got %v", m)
	}
	if err := h.d.Notice(DuxNotice{Code: "totp-copied"}); err != nil {
		t.Fatal(err)
	}
	if m := c.read(); m["type"] != "notice" || m["clearAfter"] != nil {
		t.Fatalf("null clearAfter expected: %v", m)
	}
	if err := h.d.Notice(DuxNotice{Code: "fill-done", Item: "Example", Status: "filled"}); err != nil {
		t.Fatal(err)
	}
	if m := c.read(); m["code"] != "fill-done" || m["item"] != "Example" || m["status"] != "filled" {
		t.Fatalf("got %v", m)
	}
	if err := h.d.Notice(DuxNotice{Code: "otp-continued", Item: "Example"}); err != nil {
		t.Fatal(err)
	}
	if m := c.read(); m["code"] != "otp-continued" || m["item"] != "Example" {
		t.Fatalf("got %v", m)
	}
	if err := h.d.PromptResult("00000000000000000000000000000000", "wrong-pin", 3); err != nil {
		t.Fatal(err)
	}
	if m := c.read(); m["type"] != "prompt-result" || m["result"] != "wrong-pin" || m["retryAfter"] != float64(3) {
		t.Fatalf("got %v", m)
	}
}

func TestDuxSettingsUpdatesClear(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	if got := h.d.ClipboardClear(); got != 30 {
		t.Fatalf("initial clear %d", got)
	}
	c.send(`{"version":"passman-dux/9","type":"settings","clipboardClear":120}`)
	waitFor(t, func() bool { return h.d.ClipboardClear() == 120 })
	c.send(`{"version":"passman-dux/9","type":"settings","clipboardClear":7}`)
	c.expectClosed()
}
