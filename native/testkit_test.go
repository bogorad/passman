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
	mu        sync.Mutex
	down      bool // not connected
	allow     bool // approve prompts
	embedding bool // approve prompts that show an embedding origin
	pin       string
	err       error
	calls     atomic.Int32
	before    func()
	prompts   []DuxPrompt
	pinStates []bool
	codes     []string // one-time codes sent to Dux
	failures  int      // totp-failed notices
	sendErr   error    // makes SendTOTP and NotifyTOTPFailed fail
}

func (d *fakeDux) Connected() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return !d.down
}
func (d *fakeDux) SetPINState(given bool) {
	d.mu.Lock()
	d.pinStates = append(d.pinStates, given)
	d.mu.Unlock()
}
func (d *fakeDux) Prompt(ctx context.Context, p DuxPrompt) (DuxAnswer, error) {
	d.calls.Add(1)
	d.mu.Lock()
	d.prompts = append(d.prompts, p)
	before, err, allow, embedding, pin := d.before, d.err, d.allow, d.embedding, d.pin
	d.mu.Unlock()
	if before != nil {
		before()
	}
	if err != nil {
		return DuxAnswer{}, err
	}
	if ctx.Err() != nil {
		return DuxAnswer{}, ctx.Err()
	}
	if !allow || (p.EmbeddedIn != "" && !embedding) {
		return DuxAnswer{}, nil
	}
	ans := DuxAnswer{Approved: true}
	if p.PINRequired {
		ans.PIN = []byte(pin)
	}
	return ans, nil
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
	clock   *clock
	logs    *logSink
}

func setup(t *testing.T) *rig {
	t.Helper()
	c := &clock{t: time.Unix(1700000000, 0)}
	p := &testPIN{version: "v1", allow: true}
	backend := &testBackend{FixtureBackend: &FixtureBackend{Origin: fixtureOrigin}}
	d := &fakeDux{allow: true, pin: "123456"}
	logs := &logSink{}
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Now: c.now, GrantLifetime: 10 * time.Second, Attempts: &MemoryAttempts{}, FixtureItemIDs: true, Logf: logs.logf}, backend, p, d)
	if err != nil {
		t.Fatal(err)
	}
	s, err := b.NewSession(Principal{ExtensionOrigin: extension})
	if err != nil {
		t.Fatal(err)
	}
	r := &rig{b: b, s: s, backend: backend, pin: p, dux: d, clock: c, logs: logs}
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

func (d *fakeDux) SendTOTP(code []byte) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sendErr != nil {
		return d.sendErr
	}
	d.codes = append(d.codes, string(code))
	return nil
}
func (d *fakeDux) NotifyTOTPFailed() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.sendErr != nil {
		return d.sendErr
	}
	d.failures++
	return nil
}
func (d *fakeDux) sentCodes() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]string(nil), d.codes...)
}
func (d *fakeDux) failureCount() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.failures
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
