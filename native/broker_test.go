package broker

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const extension = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"
const fixtureOrigin = "https://login.example.test"

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time      { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) { c.mu.Lock(); c.t = c.t.Add(d); c.mu.Unlock() }

type testPIN struct {
	mu      sync.Mutex
	version string
	allow   bool
	prompts int
}

func (p *testPIN) Version(context.Context) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.version, nil
}
func (p *testPIN) PromptAndVerify(context.Context) (bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.prompts++
	return p.allow, nil
}
func (p *testPIN) change() { p.mu.Lock(); p.version = "changed"; p.mu.Unlock() }

type testBackend struct {
	*FixtureBackend
	extract func()
	mu      sync.Mutex
	revoked bool
	fail    bool
}

func (b *testBackend) Matches(ctx context.Context, origin string) ([]Item, error) {
	b.mu.Lock()
	revoked := b.revoked
	b.mu.Unlock()
	if revoked {
		return nil, nil
	}
	return b.FixtureBackend.Matches(ctx, origin)
}
func (b *testBackend) Extract(ctx context.Context, id string, sources []string) (map[string]string, error) {
	if b.extract != nil {
		b.extract()
	}
	if b.fail {
		return nil, errors.New("unavailable")
	}
	return b.FixtureBackend.Extract(ctx, id, sources)
}

type testApprover struct {
	allow, embedding bool
	calls            atomic.Int32
	before           func()
}

func (a *testApprover) Approve(_ context.Context, _ Principal, _ BrowserContext, _ FillPlan, item Item) (Approval, error) {
	a.calls.Add(1)
	if a.before != nil {
		a.before()
	}
	return Approval{ItemID: item.ID, AllowOnce: a.allow, AllowEmbedding: a.embedding}, nil
}

type rig struct {
	b        *Broker
	s        *Session
	backend  *testBackend
	pin      *testPIN
	approval *testApprover
	clock    *clock
}

func setup(t *testing.T) *rig {
	t.Helper()
	c := &clock{t: time.Unix(1700000000, 0)}
	p := &testPIN{version: "v1", allow: true}
	backend := &testBackend{FixtureBackend: &FixtureBackend{Origin: fixtureOrigin}}
	a := &testApprover{allow: true}
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Now: c.now, GrantLifetime: 10 * time.Second, Attempts: &MemoryAttempts{}, FixtureStandaloneUnlock: true, FixtureItemIDs: true}, backend, p, a)
	if err != nil {
		t.Fatal(err)
	}
	s, err := b.NewSession(Principal{Room: "internet", ExtensionOrigin: extension, Profile: "profile-a"})
	if err != nil {
		t.Fatal(err)
	}
	r := &rig{b: b, s: s, backend: backend, pin: p, approval: a, clock: c}
	t.Cleanup(s.Close)
	if s.Handle(context.Background(), request("native-associate")).Type != "native-status" {
		t.Fatal("association")
	}
	return r
}
func request(kind string) Request { return Request{Version: Version, Type: kind, RequestID: "request"} }
func target() BrowserContext {
	doc := "document-one"
	return BrowserContext{DocumentIdentity: DocumentIdentity{DocumentID: &doc, RegisteredNonce: "nonce-one", NavigationEpoch: 1, TopOrigin: fixtureOrigin, FrameOrigin: fixtureOrigin}, TabID: 3, FrameID: 0}
}
func plan(c BrowserContext) FillPlan {
	return FillPlan{OperationIdentity: OperationIdentity{OperationID: "operation-one", PlanDigest: "digest-one"}, GroupHandle: "login", Revision: 1, Document: c.DocumentIdentity, Operation: "login", Assignments: []Assignment{{Handle: "username", Role: "username", Source: "username"}, {Handle: "password", Role: "current-password", Source: "saved-password"}}, Overwrite: "empty-only"}
}
func (r *rig) unlock(t *testing.T) {
	t.Helper()
	response := r.s.Handle(context.Background(), request("native-unlock"))
	if response.Type != "native-status" || response.Lock.Locked {
		t.Fatalf("unlock: %+v", response)
	}
}
func (r *rig) approve(t *testing.T) Response {
	t.Helper()
	c := target()
	p := plan(c)
	q := request("native-approve")
	q.Context = &c
	q.Plan = &p
	q.ItemID = "fixture-account"
	response := r.s.Handle(context.Background(), q)
	if response.Type != "native-approved" {
		t.Fatalf("approve: %+v", response)
	}
	return response
}
func releaseRequest(approval Response) Request {
	c := approval.Grant.Binding.BrowserContext
	id := approval.Grant.OperationIdentity
	q := request("native-release")
	q.Context = &c
	q.Operation = &id
	q.GrantID = approval.GrantID
	return q
}

func TestCompletedApprovalRequestDoesNotCancelRelease(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	ctx, cancel := context.WithCancel(context.Background())
	c := target()
	p := plan(c)
	q := request("native-approve")
	q.Context = &c
	q.Plan = &p
	q.ItemID = "fixture-account"
	approval := r.s.Handle(ctx, q)
	cancel()
	if approval.Type != "native-approved" {
		t.Fatal(approval.Code)
	}
	if out := r.s.Handle(context.Background(), releaseRequest(approval)); out.Type != "native-released" {
		t.Fatal("completed approval cancelled release", out.Code)
	}
}

func TestApprovalPrecedesExtractionAndReleaseIsScoped(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	if r.backend.Reads != 0 {
		t.Fatal("unlock extracted")
	}
	approval := r.approve(t)
	if r.backend.Reads != 0 {
		t.Fatal("approval extracted")
	}
	out := r.s.Handle(context.Background(), releaseRequest(approval))
	if out.Type != "native-released" || out.Grant.State != "reserved" || len(out.Values) != 2 || out.Values["password"] != "synthetic-password-no-account" {
		t.Fatalf("release: %+v", out)
	}
	if r.backend.Reads != 1 {
		t.Fatal("wrong extraction count")
	}
	if got := r.s.Handle(context.Background(), releaseRequest(approval)); got.Code != "replayed" {
		t.Fatal("replay accepted")
	}
}
func TestDenyAndLockedHaveZeroExtraction(t *testing.T) {
	r := setup(t)
	c := target()
	p := plan(c)
	q := request("native-approve")
	q.Context = &c
	q.Plan = &p
	q.ItemID = "fixture-account"
	if out := r.s.Handle(context.Background(), q); out.Code != "locked" {
		t.Fatal("locked approve accepted")
	}
	r.unlock(t)
	r.approval.allow = false
	if out := r.s.Handle(context.Background(), q); out.Code != "denied" {
		t.Fatal("deny accepted")
	}
	if r.backend.Reads != 0 {
		t.Fatal("deny extracted")
	}
}
func TestConcurrentReleaseExtractsOnce(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	approval := r.approve(t)
	start := make(chan struct{})
	entered := make(chan struct{}, 1)
	r.backend.extract = func() { entered <- struct{}{}; <-start }
	var wg sync.WaitGroup
	results := make(chan Response, 20)
	for range 20 {
		wg.Add(1)
		go func() { defer wg.Done(); results <- r.s.Handle(context.Background(), releaseRequest(approval)) }()
	}
	<-entered
	close(start)
	wg.Wait()
	close(results)
	released := 0
	for out := range results {
		if out.Type == "native-released" {
			released++
		}
	}
	if released != 1 || r.backend.Reads != 1 {
		t.Fatalf("released=%d reads=%d", released, r.backend.Reads)
	}
}
func TestConcurrentApprovePromptsOnce(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	entered := make(chan struct{})
	release := make(chan struct{})
	r.approval.before = func() { close(entered); <-release }
	c := target()
	p := plan(c)
	q := request("native-approve")
	q.Context = &c
	q.Plan = &p
	q.ItemID = "fixture-account"
	done := make(chan Response)
	go func() { done <- r.s.Handle(context.Background(), q) }()
	<-entered
	if out := r.s.Handle(context.Background(), q); out.Code != "replayed" {
		t.Fatal("parallel approval admitted")
	}
	close(release)
	<-done
	if r.approval.calls.Load() != 1 {
		t.Fatal("second host prompt")
	}
}
func TestFreshContextRequired(t *testing.T) {
	cases := map[string]func(*Request){
		"new-document": func(q *Request) { doc := "replacement"; q.Context.DocumentID = &doc },
		"nonce":        func(q *Request) { q.Context.RegisteredNonce = "replacement" },
		"navigation":   func(q *Request) { q.Context.NavigationEpoch++ },
		"private":      func(q *Request) { q.Context.PrivateContext = true },
		"frame":        func(q *Request) { q.Context.FrameID++ },
		"tab":          func(q *Request) { q.Context.TabID++ },
		"digest":       func(q *Request) { q.Operation.PlanDigest = "substituted" },
		"port":         func(q *Request) { q.Context.FrameOrigin = fixtureOrigin + ":8443" },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			r := setup(t)
			r.unlock(t)
			a := r.approve(t)
			q := releaseRequest(a)
			mutate(&q)
			if out := r.s.Handle(context.Background(), q); out.Code != "stale-context" {
				t.Fatalf("accepted mutation: %+v", out)
			}
			if r.backend.Reads != 0 {
				t.Fatal("stale extraction")
			}
		})
	}
}
func TestExactOriginAndExplicitEmbedding(t *testing.T) {
	for _, origin := range []string{"https://login.example.test.evil.test", "https://prefix-login.example.test", "http://login.example.test", "https://login.example.test:8443"} {
		t.Run(origin, func(t *testing.T) {
			r := setup(t)
			r.unlock(t)
			c := target()
			c.FrameOrigin = origin
			c.TopOrigin = origin
			p := plan(c)
			q := request("native-approve")
			q.Context = &c
			q.Plan = &p
			q.ItemID = "fixture-account"
			if out := r.s.Handle(context.Background(), q); out.Code != "item-not-found" {
				t.Fatal("non-exact origin accepted")
			}
		})
	}
	for _, embedding := range []bool{false, true} {
		r := setup(t)
		r.unlock(t)
		r.approval.embedding = embedding
		c := target()
		c.TopOrigin = "https://app.example.test"
		c.FrameID = 4
		p := plan(c)
		q := request("native-approve")
		q.Context = &c
		q.Plan = &p
		q.ItemID = "fixture-account"
		out := r.s.Handle(context.Background(), q)
		if (out.Type == "native-approved") != embedding {
			t.Fatal("embedding decision ignored")
		}
	}
}
func TestExpiryLockPINChangeAndRevocation(t *testing.T) {
	for _, kind := range []string{"expired", "lock", "pin-change", "revoked", "backend-lock", "cancel", "disconnect"} {
		t.Run(kind, func(t *testing.T) {
			r := setup(t)
			r.unlock(t)
			a := r.approve(t)
			switch kind {
			case "expired":
				r.clock.add(11 * time.Second)
			case "lock":
				_ = r.b.Lock(context.Background())
			case "pin-change":
				r.pin.change()
			case "revoked":
				r.backend.mu.Lock()
				r.backend.revoked = true
				r.backend.mu.Unlock()
			case "backend-lock":
				_ = r.backend.Lock(context.Background())
			case "cancel":
				q := request("native-cancel")
				q.GrantID = a.GrantID
				r.s.Handle(context.Background(), q)
			case "disconnect":
				r.s.Close()
			}
			if out := r.s.Handle(context.Background(), releaseRequest(a)); out.Type == "native-released" {
				t.Fatal("invalidated grant released")
			}
			if r.backend.Reads != 0 {
				t.Fatal("invalidated grant extracted")
			}
		})
	}
}
func TestLockDuringExtractionSuppressesResult(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	a := r.approve(t)
	entered := make(chan struct{})
	release := make(chan struct{})
	r.backend.extract = func() { close(entered); <-release }
	done := make(chan Response)
	go func() { done <- r.s.Handle(context.Background(), releaseRequest(a)) }()
	<-entered
	if err := r.b.Lock(context.Background()); err != nil {
		t.Fatal(err)
	}
	close(release)
	out := <-done
	if out.Type == "native-released" || out.Values != nil {
		t.Fatal("lock leaked result")
	}
	if r.pin.prompts != 1 {
		t.Fatal("lock asked for PIN")
	}
}

type cancellationBackend struct {
	Backend
	entered chan struct{}
}

func (b *cancellationBackend) Extract(ctx context.Context, _ string, _ []string) (map[string]string, error) {
	close(b.entered)
	<-ctx.Done()
	return nil, ctx.Err()
}
func TestCancellationStopsActiveExtraction(t *testing.T) {
	for _, kind := range []string{"native-cancel", "request-cancel", "disconnect", "lock"} {
		t.Run(kind, func(t *testing.T) {
			r := setup(t)
			r.unlock(t)
			a := r.approve(t)
			backend := &cancellationBackend{Backend: r.backend, entered: make(chan struct{})}
			r.b.backend = backend
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			done := make(chan Response, 1)
			go func() { done <- r.s.Handle(ctx, releaseRequest(a)) }()
			select {
			case <-backend.entered:
			case <-time.After(2 * time.Second):
				t.Fatal("extraction did not start")
			}
			switch kind {
			case "native-cancel":
				q := request("native-cancel")
				q.GrantID = a.GrantID
				if out := r.s.Handle(context.Background(), q); out.Type != "native-cancelled" {
					t.Fatal("cancellation rejected")
				}
			case "request-cancel":
				cancel()
			case "disconnect":
				r.s.Close()
			case "lock":
				if err := r.b.Lock(context.Background()); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case out := <-done:
				if out.Type != "native-error" || out.Values != nil {
					t.Fatal("cancelled extraction released values")
				}
			case <-time.After(2 * time.Second):
				cancel()
				<-done
				t.Fatal("cancellation did not reach extraction")
			}
		})
	}
}
func TestRevocationDuringExtractionSuppressesResult(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	a := r.approve(t)
	r.backend.extract = func() { r.backend.mu.Lock(); r.backend.revoked = true; r.backend.mu.Unlock() }
	if out := r.s.Handle(context.Background(), releaseRequest(a)); out.Type == "native-released" {
		t.Fatal("revocation leaked result")
	}
}
func TestWrongPINThrottleIsSharedAcrossSessions(t *testing.T) {
	r := setup(t)
	r.pin.allow = false
	if out := r.s.Handle(context.Background(), request("native-unlock")); out.Code != "denied" {
		t.Fatal("wrong PIN accepted")
	}
	s, err := r.b.NewSession(Principal{Room: "developer", ExtensionOrigin: extension, Profile: "profile-b"})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Handle(context.Background(), request("native-associate"))
	if out := s.Handle(context.Background(), request("native-unlock")); out.Code != "rate-limited" {
		t.Fatal("second connection bypassed throttle")
	}
	if r.pin.prompts != 1 {
		t.Fatal("second prompt during throttle")
	}
	r.clock.add(time.Second)
	if out := s.Handle(context.Background(), request("native-unlock")); out.Code != "denied" {
		t.Fatal("second attempt missing")
	}
	r.clock.add(time.Second)
	if out := s.Handle(context.Background(), request("native-unlock")); out.Code != "rate-limited" {
		t.Fatal("no escalation")
	}
}
func TestRoomExtensionAndConnectionIsolation(t *testing.T) {
	r := setup(t)
	for _, room := range []string{"corporate", "research", "host", ""} {
		if _, err := r.b.NewSession(Principal{Room: room, ExtensionOrigin: extension, Profile: "p"}); err == nil {
			t.Fatal("unauthorized room")
		}
	}
	if _, err := r.b.NewSession(Principal{Room: "internet", ExtensionOrigin: "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/", Profile: "p"}); err == nil {
		t.Fatal("unauthorized extension")
	}
	r.unlock(t)
	a := r.approve(t)
	s, err := r.b.NewSession(Principal{Room: "developer", ExtensionOrigin: extension, Profile: "profile-b"})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Handle(context.Background(), request("native-associate"))
	if out := s.Handle(context.Background(), releaseRequest(a)); out.Code != "replayed" {
		t.Fatal("grant crossed connection")
	}
	if r.backend.Reads != 0 {
		t.Fatal("crossed extraction")
	}
}
func TestBackendFailureDoesNotRearmGrant(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	a := r.approve(t)
	r.backend.fail = true
	if out := r.s.Handle(context.Background(), releaseRequest(a)); out.Code != "unavailable" {
		t.Fatal("backend failure")
	}
	r.backend.fail = false
	if out := r.s.Handle(context.Background(), releaseRequest(a)); out.Code != "replayed" {
		t.Fatal("grant rearmed")
	}
}
func TestRoleSourceRestrictions(t *testing.T) {
	for _, role := range []string{"new-password", "confirm-new-password", "otp", "otp-slot", "pin", "recovery-code", "unknown"} {
		r := setup(t)
		r.unlock(t)
		c := target()
		p := plan(c)
		p.Assignments[1].Role = role
		q := request("native-approve")
		q.Context = &c
		q.Plan = &p
		q.ItemID = "fixture-account"
		if out := r.s.Handle(context.Background(), q); out.Code != "invalid-request" {
			t.Fatalf("saved password accepted for %s", role)
		}
	}
}
