package broker

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Verify counts checks. A PIN is correct when allow is set and it is 123456.
func (p *testPIN) Verify(_ context.Context, pin []byte) (bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.prompts++
	return p.allow && string(pin) == "123456", nil
}

// fakeDux is the test Dux. It records prompts and answers from its fields.
type fakeDux struct {
	mu             sync.Mutex
	down           bool // not connected
	allow          bool // approve prompts
	embedding      bool // approve prompts that show an embedding origin
	pin            string
	err            error
	calls          atomic.Int32
	before         func()
	prompts        []DuxPrompt
	pinStates      []bool
	notices        []DuxNotice
	outcomes       []fakeOutcome
	clipboardClear int
	noticeErr      error
}

type fakeOutcome struct {
	id, result string
	retry      int
}

func (d *fakeDux) Connected() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return !d.down
}
func (d *fakeDux) SetVaultState(locked, pinGiven bool) {
	d.mu.Lock()
	d.pinStates = append(d.pinStates, pinGiven)
	d.mu.Unlock()
}
func (d *fakeDux) PromptResult(id, result string, retryAfter int) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.outcomes = append(d.outcomes, fakeOutcome{id, result, retryAfter})
	return nil
}
func (d *fakeDux) Notice(n DuxNotice) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.noticeErr != nil {
		return d.noticeErr
	}
	d.notices = append(d.notices, n)
	return nil
}
func (d *fakeDux) ClipboardClear() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.clipboardClear == 0 {
		return 30
	}
	return d.clipboardClear
}
func (d *fakeDux) Prompt(ctx context.Context, p DuxPrompt) (DuxAnswer, string, error) {
	n := d.calls.Add(1)
	id := fmt.Sprintf("%032x", n)
	d.mu.Lock()
	d.prompts = append(d.prompts, p)
	before, err, allow, embedding, pin := d.before, d.err, d.allow, d.embedding, d.pin
	d.mu.Unlock()
	if before != nil {
		before()
	}
	if err != nil {
		return DuxAnswer{}, "", err
	}
	if ctx.Err() != nil {
		return DuxAnswer{}, id, ctx.Err()
	}
	if !allow || (p.EmbeddedIn != "" && !embedding) {
		return DuxAnswer{}, id, nil
	}
	ans := DuxAnswer{Approved: true}
	if p.PINRequired {
		ans.PIN = []byte(pin)
	}
	return ans, id, nil
}
func (d *fakeDux) lastPrompt() DuxPrompt {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.prompts[len(d.prompts)-1]
}
func (d *fakeDux) lastPINState() (bool, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.pinStates) == 0 {
		return false, false
	}
	return d.pinStates[len(d.pinStates)-1], true
}

type rig struct {
	b       *Broker
	s       *Session
	backend *testBackend
	pin     *testPIN
	dux     *fakeDux
	clip    *fakeClipboard
	clock   *clock
	logs    *logSink
}

func setup(t *testing.T) *rig {
	t.Helper()
	c := &clock{t: time.Unix(1700000000, 0)}
	p := &testPIN{version: "v1", allow: true}
	backend := &testBackend{FixtureBackend: &FixtureBackend{Origin: fixtureOrigin}}
	d := &fakeDux{allow: true, pin: "123456"}
	clip := &fakeClipboard{}
	logs := &logSink{}
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Now: c.now, GrantLifetime: 10 * time.Second, Attempts: &MemoryAttempts{}, FixtureItemIDs: true, Logf: logs.logf, Clipboard: clip}, backend, p, d)
	if err != nil {
		t.Fatal(err)
	}
	s, err := b.NewSession(Principal{ExtensionOrigin: extension})
	if err != nil {
		t.Fatal(err)
	}
	r := &rig{b: b, s: s, backend: backend, pin: p, dux: d, clip: clip, clock: c, logs: logs}
	t.Cleanup(s.Close)
	if s.Handle(context.Background(), request("native-associate")).Type != "native-status" {
		t.Fatal("association")
	}
	return r
}

// green puts the broker in the green state: rbw unlocked, PIN authorized.
func (r *rig) green(t *testing.T) {
	t.Helper()
	r.b.mu.Lock()
	r.b.pinAuthorized = true
	r.b.pinVersion = "v1"
	r.b.mu.Unlock()
}
func (r *rig) pinAuthorized() bool {
	r.b.mu.Lock()
	defer r.b.mu.Unlock()
	return r.b.pinAuthorized
}
func (r *rig) status(t *testing.T) bool {
	t.Helper()
	out := r.s.Handle(context.Background(), request("native-status"))
	if out.Type != "native-status" || out.Lock == nil {
		t.Fatalf("status: %+v", out)
	}
	return out.Lock.Locked
}

var fillCounter atomic.Int32

// fillAs sends one fill request with a fresh operation ID on the session.
func fillAs(s *Session) Response {
	c := target()
	p := plan(c)
	p.OperationID = fmt.Sprintf("op-%d", fillCounter.Add(1))
	return s.Handle(context.Background(), fillRequest(c, p))
}
func approveNamedItem(r *rig, id, item string) Response {
	c := target()
	p := plan(c)
	p.OperationID = id
	q := fillRequest(c, p)
	q.ItemID = item
	return r.s.Handle(context.Background(), q)
}
func fillRequest(c BrowserContext, p FillPlan) Request {
	q := request("native-approve")
	q.Context = &c
	q.FrameURL = frameURL(c)
	q.Plan = &p
	q.ItemID = "fixture-account"
	return q
}

// frameURL is the synthetic frame URL the tests send for a context.
func frameURL(c BrowserContext) string { return c.FrameOrigin + "/login" }

// syntheticList is what the fake `rbw list --raw` prints when a test sets no list.
func syntheticList() string {
	return fmt.Sprintf(`[{"id":%q,"name":"Synthetic account","user":"synthetic-user","folder":null,"uris":[%q],"type":"Login"}]`, syntheticItemID, fixtureOrigin+"/login")
}

// syntheticCache builds an rbw cache file for a list. Each Login URI gets the
// raw match_type JSON from types[id][position], or null. The uri field is fake
// ciphertext, as in the real file.
func syntheticCache(t *testing.T, list string, types map[string][]string) []byte {
	t.Helper()
	var entries []rbwEntry
	if err := json.Unmarshal([]byte(list), &entries); err != nil {
		t.Fatal(err)
	}
	out := []string{}
	for _, e := range entries {
		if e.Type == nil || *e.Type != "Login" {
			out = append(out, fmt.Sprintf(`{"id":%q,"name":"2.enc","data":"SecureNote","notes":"2.enc"}`, e.ID))
			continue
		}
		uris := []string{}
		for j := range e.URIs {
			mt := "null"
			if j < len(types[e.ID]) {
				mt = types[e.ID][j]
			}
			uris = append(uris, fmt.Sprintf(`{"uri":"2.encrypted|iv|mac","match_type":%s}`, mt))
		}
		out = append(out, fmt.Sprintf(`{"id":%q,"name":"2.enc","data":{"Login":{"username":"2.enc","password":"2.enc","totp":null,"uris":[%s]}}}`, e.ID, strings.Join(uris, ",")))
	}
	return []byte(`{"entries":[` + strings.Join(out, ",") + `]}`)
}

func jsonUnmarshal(s string, v any) error { return json.Unmarshal([]byte(s), v) }

func (d *fakeDux) noticesOf(code string) []DuxNotice {
	d.mu.Lock()
	defer d.mu.Unlock()
	var out []DuxNotice
	for _, n := range d.notices {
		if n.Code == code {
			out = append(out, n)
		}
	}
	return out
}
func (d *fakeDux) lastOutcome() (fakeOutcome, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.outcomes) == 0 {
		return fakeOutcome{}, false
	}
	return d.outcomes[len(d.outcomes)-1], true
}

// fakeClipboard records each copied value.
type fakeClipboard struct {
	mu      sync.Mutex
	values  []string
	clears  []int
	err     error
}

func (c *fakeClipboard) Copy(value []byte, clearAfter int) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.err != nil {
		return c.err
	}
	c.values = append(c.values, string(value))
	c.clears = append(c.clears, clearAfter)
	return nil
}
func (c *fakeClipboard) copied() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]string(nil), c.values...)
}
func (c *fakeClipboard) lastClear() (int, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.clears) == 0 {
		return 0, false
	}
	return c.clears[len(c.clears)-1], true
}

// logSink collects broker log lines.
type logSink struct {
	mu    sync.Mutex
	lines []string
}

func (l *logSink) logf(format string, args ...any) {
	l.mu.Lock()
	l.lines = append(l.lines, fmt.Sprintf(format, args...))
	l.mu.Unlock()
}
func (l *logSink) all() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.lines...)
}
