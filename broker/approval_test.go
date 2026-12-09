package broker

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

func (r *rig) fill(operation string) Response {
	c := target()
	p := plan(c)
	p.OperationID = operation
	return r.s.Handle(context.Background(), fillRequest(c, p))
}

func TestRedYellowGreenAsSeenByNativeStatus(t *testing.T) {
	r := setup(t)
	// Yellow: rbw unlocked, PIN not given. Chrome sees "not locked".
	if r.status(t) {
		t.Fatal("yellow reported as locked")
	}
	if r.pinAuthorized() {
		t.Fatal("PIN authorized at start")
	}
	// Green: Chrome sees the same.
	r.green(t)
	if r.status(t) {
		t.Fatal("green reported as locked")
	}
	// Red: rbw locked. Locked comes only from Ready.
	r.backend.SetLocked(true)
	if !r.status(t) {
		t.Fatal("red not reported as locked")
	}
	r.b.ExpirePIN()
	r.backend.SetLocked(false)
	if r.status(t) {
		t.Fatal("PIN expiry changed the status Chrome sees")
	}
}

func TestRedStaysRedWhilePINAuthorized(t *testing.T) {
	r := setup(t)
	r.green(t)
	r.backend.SetLocked(true)
	if !r.status(t) {
		t.Fatal("rbw lock not visible")
	}
	if !r.pinAuthorized() {
		t.Fatal("rbw lock ended PIN authorization")
	}
	if out := r.fill("red"); out.Code != "locked" || r.dux.calls.Load() != 0 {
		t.Fatal("fill while rbw locked", out.Code)
	}
	r.backend.SetLocked(false)
	if out := r.fill("back"); out.Type != "native-approved" || r.dux.lastPrompt().PINRequired {
		t.Fatal("PIN needed again after rbw unlock", out.Code)
	}
}

func TestDuxDisconnectedFailsAtOnceWithoutExtractionOrAttempt(t *testing.T) {
	r := setup(t)
	r.dux.down = true
	if out := r.fill("one"); out.Code != "dux-unavailable" {
		t.Fatal("expected dux-unavailable", out.Code)
	}
	r.green(t)
	if out := r.fill("two"); out.Code != "dux-unavailable" {
		t.Fatal("expected dux-unavailable when green", out.Code)
	}
	if r.dux.calls.Load() != 0 || r.backend.Reads != 0 || r.pin.prompts != 0 {
		t.Fatal("work happened without Dux")
	}
	r.b.mu.Lock()
	failures := r.b.failures
	r.b.mu.Unlock()
	if failures != 0 {
		t.Fatal("attempt spent without Dux")
	}
}

func TestYellowFillWithCorrectPINTurnsGreen(t *testing.T) {
	r := setup(t)
	out := r.fill("first")
	if out.Type != "native-approved" {
		t.Fatal(out.Code)
	}
	p := r.dux.lastPrompt()
	if !p.PINRequired || p.Item != "Synthetic account" || p.Site != fixtureOrigin || p.EmbeddedIn != "" || p.Overwrite {
		t.Fatalf("prompt: %+v", p)
	}
	if !r.pinAuthorized() {
		t.Fatal("not green")
	}
	if state, ok := r.dux.lastPINState(); !ok || !state {
		t.Fatal("SetPINState(true) not called")
	}
	if r.backend.Reads != 0 {
		t.Fatal("approval extracted")
	}
	if out = r.fill("second"); out.Type != "native-approved" {
		t.Fatal(out.Code)
	}
	if r.dux.lastPrompt().PINRequired || r.dux.calls.Load() != 2 || r.pin.prompts != 1 {
		t.Fatal("later fill asked for the PIN again")
	}
}

func TestPromptCarriesEmbeddingAndOverwrite(t *testing.T) {
	r := setup(t)
	r.green(t)
	r.dux.embedding = true
	c := target()
	c.TopOrigin = "https://app.example.test"
	p := plan(c)
	p.Overwrite = "explicitly-approved"
	if out := r.s.Handle(context.Background(), fillRequest(c, p)); out.Type != "native-approved" {
		t.Fatal(out.Code)
	}
	got := r.dux.lastPrompt()
	if got.EmbeddedIn != "https://app.example.test" || got.Site != fixtureOrigin || !got.Overwrite || got.PINRequired {
		t.Fatalf("prompt: %+v", got)
	}
}

func TestWrongPINDeniedRecordsAttemptAndEnforcesDelay(t *testing.T) {
	r := setup(t)
	r.dux.pin = "000000"
	if out := r.fill("one"); out.Code != "denied" {
		t.Fatal("wrong PIN accepted", out.Code)
	}
	if r.pinAuthorized() || r.pin.prompts != 1 {
		t.Fatal("wrong PIN authorized or not checked once")
	}
	if state, ok := r.dux.lastPINState(); ok && state {
		t.Fatal("PIN state set for a wrong PIN")
	}
	r.b.mu.Lock()
	failures := r.b.failures
	r.b.mu.Unlock()
	if failures != 1 {
		t.Fatal("attempt not recorded")
	}
	calls := r.dux.calls.Load()
	if out := r.fill("two"); out.Code != "rate-limited" || r.dux.calls.Load() != calls {
		t.Fatal("delay not enforced before the prompt", out.Code)
	}
	r.clock.add(time.Second)
	if out := r.fill("three"); out.Code != "denied" {
		t.Fatal("second attempt missing", out.Code)
	}
	r.clock.add(time.Second)
	if out := r.fill("four"); out.Code != "rate-limited" {
		t.Fatal("no escalation", out.Code)
	}
	r.clock.add(2 * time.Second)
	r.dux.pin = "123456"
	if out := r.fill("five"); out.Type != "native-approved" {
		t.Fatal("correct PIN refused", out.Code)
	}
	r.b.mu.Lock()
	failures, next := r.b.failures, r.b.nextAttempt
	r.b.mu.Unlock()
	if failures != 0 || !next.IsZero() {
		t.Fatal("success did not clear the counter")
	}
}

func TestWrongPINThrottleIsSharedAcrossSessions(t *testing.T) {
	r := setup(t)
	r.dux.pin = "000000"
	if out := r.fill("one"); out.Code != "denied" {
		t.Fatal("wrong PIN accepted")
	}
	s, err := r.b.NewSession(Principal{ExtensionOrigin: extension})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Handle(context.Background(), request("native-associate"))
	c := target()
	if out := s.Handle(context.Background(), fillRequest(c, plan(c))); out.Code != "rate-limited" {
		t.Fatal("second connection bypassed throttle", out.Code)
	}
	if r.pin.prompts != 1 {
		t.Fatal("second verification during throttle")
	}
}

func TestDenialSpendsNoAttempt(t *testing.T) {
	r := setup(t)
	r.dux.allow = false
	for i := range 3 {
		if out := r.fill("deny-" + string(rune('a'+i))); out.Code != "denied" {
			t.Fatal("denial", out.Code)
		}
	}
	r.b.mu.Lock()
	failures := r.b.failures
	r.b.mu.Unlock()
	if failures != 0 || r.pin.prompts != 0 || r.backend.Reads != 0 {
		t.Fatal("denial spent an attempt or extracted")
	}
	if r.pinAuthorized() {
		t.Fatal("denial authorized the PIN")
	}
}

func TestAttemptStoreErrorBlocksVerification(t *testing.T) {
	r := setup(t)
	r.b.config.Attempts = failedAttemptStore{}
	if out := r.fill("one"); out.Code != "unavailable" {
		t.Fatal("counter failure ignored", out.Code)
	}
	if r.pin.prompts != 0 || r.pinAuthorized() || r.backend.Reads != 0 {
		t.Fatal("verification ran before attempt persistence")
	}
}

func TestDuxErrorsMapToCodes(t *testing.T) {
	for _, tc := range []struct {
		err  error
		code string
	}{{ErrDuxBusy, "dux-busy"}, {ErrDuxUnavailable, "dux-unavailable"}, {errors.New("boom"), "unavailable"}} {
		r := setup(t)
		r.green(t)
		r.dux.err = tc.err
		if out := r.fill("one"); out.Code != tc.code {
			t.Fatalf("%v: got %q", tc.err, out.Code)
		}
		if r.backend.Reads != 0 {
			t.Fatal("extraction after Dux error")
		}
	}
}

func TestItemMustMatchFrameOriginBeforePrompt(t *testing.T) {
	r := setup(t)
	c := target()
	q := fillRequest(c, plan(c))
	q.ItemID = "fixture-account-2"
	if out := r.s.Handle(context.Background(), q); out.Code != "item-not-found" || r.dux.calls.Load() != 0 {
		t.Fatal("unknown item prompted", out.Code)
	}
}

func TestExpirePINDuringPendingApprovalCancelsIt(t *testing.T) {
	r := setup(t)
	r.green(t)
	entered := make(chan struct{})
	r.dux.before = func() { close(entered) }
	blocked := &blockingDux{fakeDux: r.dux, release: make(chan struct{})}
	r.b.dux = blocked
	done := make(chan Response, 1)
	go func() { done <- r.fill("pending") }()
	<-entered
	r.b.ExpirePIN()
	out := <-done
	if out.Type == "native-approved" || (out.Code != "cancelled" && out.Code != "stale-context") {
		t.Fatalf("pending approval survived: %+v", out)
	}
	if r.pinAuthorized() || r.backend.Reads != 0 {
		t.Fatal("state after expiry")
	}
}

// blockingDux waits for the prompt context to be cancelled.
type blockingDux struct {
	*fakeDux
	release chan struct{}
}

func (d *blockingDux) Prompt(ctx context.Context, p DuxPrompt) (DuxAnswer, string, error) {
	d.fakeDux.mu.Lock()
	before := d.fakeDux.before
	d.fakeDux.mu.Unlock()
	if before != nil {
		before()
	}
	select {
	case <-ctx.Done():
		return DuxAnswer{}, "", ctx.Err()
	case <-d.release:
		return DuxAnswer{Approved: true}, "00000000000000000000000000000000", nil
	}
}

func TestExpirePINInvalidatesGrantsAndNextFillNeedsPIN(t *testing.T) {
	r := setup(t)
	a := r.approveFill(t)
	if !r.pinAuthorized() {
		t.Fatal("not green")
	}
	r.b.ExpirePIN()
	if r.pinAuthorized() {
		t.Fatal("PIN still authorized")
	}
	if state, ok := r.dux.lastPINState(); !ok || state {
		t.Fatal("Dux not told the PIN expired")
	}
	if out := r.s.Handle(context.Background(), releaseRequest(a)); out.Type == "native-released" || r.backend.Reads != 0 {
		t.Fatal("grant survived expiry", out.Code)
	}
	if out := r.fill("again"); out.Type != "native-approved" || !r.dux.lastPrompt().PINRequired {
		t.Fatal("next fill did not need the PIN", out.Code)
	}
	if r.pin.prompts != 2 {
		t.Fatal("PIN not verified again")
	}
}

func (r *rig) approveFill(t *testing.T) Response {
	t.Helper()
	out := r.fill("grant")
	if out.Type != "native-approved" {
		t.Fatalf("approve: %+v", out)
	}
	return out
}

func TestScreenLockConceptIsGone(t *testing.T) {
	// There is no host method that ends PIN authorization except sleep (via
	// ExpirePIN), PIN replacement and restart. A fresh broker starts yellow.
	r := setup(t)
	r.green(t)
	for range 3 {
		r.s.Handle(context.Background(), request("native-status"))
		r.s.Handle(context.Background(), request("native-lock"))
	}
	if !r.pinAuthorized() {
		t.Fatal("status or native-lock ended PIN authorization")
	}
	if out := r.s.Handle(context.Background(), request("native-unlock")); out.Code != "unsupported-operation" {
		t.Fatal("native-unlock accepted", out.Code)
	}
}

func TestPINVerifierChangeEndsAuthorization(t *testing.T) {
	r := setup(t)
	r.approveFill(t)
	r.pin.change()
	r.s.Handle(context.Background(), request("native-status"))
	// refresh runs on the request path of fills and releases; run it directly.
	r.b.refresh(context.Background())
	if r.pinAuthorized() {
		t.Fatal("PIN replacement kept authorization")
	}
	if state, ok := r.dux.lastPINState(); !ok || state {
		t.Fatal("Dux not told")
	}
}

func TestRunSleepWatchExpiresOnSleepAndRefusesGreenWhileDown(t *testing.T) {
	r := setup(t)
	r.approveFill(t)
	var onSleep func()
	started := make(chan struct{})
	stop := make(chan struct{})
	var mu sync.Mutex
	calls := 0
	watch := func(ctx context.Context, sleep, _, ready func()) error {
		ready()
		mu.Lock()
		calls++
		n := calls
		mu.Unlock()
		if n == 1 {
			onSleep = sleep
			close(started)
			<-stop
			return errors.New("bus failed")
		}
		<-ctx.Done()
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); r.b.RunSleepWatch(ctx, watch) }()
	<-started
	onSleep()
	if r.pinAuthorized() {
		t.Fatal("sleep did not expire PIN")
	}
	// Watcher fails: authorization must be refused, even for a correct PIN.
	close(stop)
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		r.b.mu.Lock()
		down := r.b.sleepDown
		r.b.mu.Unlock()
		if down {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if out := r.fill("down"); out.Code != "sleep-watch-unavailable" || r.pinAuthorized() {
		t.Fatal("PIN accepted while the sleep watcher is down", out.Code)
	}
	if r.pin.prompts != 1 {
		t.Fatal("PIN verified while the sleep watcher is down")
	}
	cancel()
	<-done
}

func TestRunSleepWatchRetriesWithBackoffAndRecovers(t *testing.T) {
	r := setup(t)
	attempts := make(chan struct{}, 4)
	watch := func(ctx context.Context, _, _, ready func()) error {
		ready()
		attempts <- struct{}{}
		if len(attempts) < 2 {
			return errors.New("no bus")
		}
		<-ctx.Done()
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); r.b.RunSleepWatch(ctx, watch) }()
	deadline := time.Now().Add(5 * time.Second)
	for len(attempts) < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if len(attempts) < 2 {
		t.Fatal("watcher not retried")
	}
	time.Sleep(50 * time.Millisecond)
	if out := r.fill("up"); out.Type != "native-approved" {
		t.Fatal("PIN refused after the watcher recovered", out.Code)
	}
	cancel()
	<-done
}
