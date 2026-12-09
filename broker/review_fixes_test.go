package broker

import (
	"context"
	"errors"
	"io"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// ---- fix 1: clipboard early-exit detection ---------------------------------

func TestExecClipboardEarlyExitFails(t *testing.T) {
	timeout, err := exec.LookPath("timeout")
	if err != nil {
		t.Skip("timeout not found")
	}
	c := ExecClipboard{WLCopy: "/bin/false", Timeout: timeout, Startup: 2 * time.Second}
	for _, clearAfter := range []int{0, 10} {
		if err := c.Copy([]byte("secret"), clearAfter); err == nil {
			t.Fatalf("clearAfter %d: a failed wl-copy reported success", clearAfter)
		}
	}
}

// ---- fix 2: the first Dux vault write is atomic with the record ------------

func TestCurrentVaultStateWritesUnderStateLock(t *testing.T) {
	r := setup(t)
	held := false
	r.b.currentVaultState(context.Background(), func(locked, pinGiven bool) {
		// The initial write must run while stateMu is held, so no state push can
		// reach the new connection between the record and this write.
		if r.b.stateMu.TryLock() {
			r.b.stateMu.Unlock()
			held = false
		} else {
			held = true
		}
	})
	if !held {
		t.Fatal("initial vault write ran outside stateMu")
	}
}

// ---- fix 5: a blocked native link does not block the state lock ------------

func TestStatePushDoesNotHoldStateLockOnBlockedLink(t *testing.T) {
	r := setup(t)
	block := make(chan struct{})
	s := &Session{broker: r.b, associated: true}
	link := newSessionLink(func(v any) error { <-block; return nil })
	sessionLinks.Store(s, link)
	r.b.mu.Lock()
	r.b.sessions[s] = true
	r.b.mu.Unlock()
	defer func() {
		close(block)
		sessionLinks.Delete(s)
		r.b.mu.Lock()
		delete(r.b.sessions, s)
		r.b.mu.Unlock()
	}()
	r.b.stateMu.Lock()
	r.b.stateSet = false
	r.b.stateMu.Unlock()
	done := make(chan struct{})
	go func() { r.b.syncState(context.Background()); close(done) }()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("syncState blocked on a link that does not read")
	}
	if !r.b.stateMu.TryLock() {
		t.Fatal("stateMu still held after the push")
	}
	r.b.stateMu.Unlock()
}

// ---- fix 6: a cancelled readiness check does not push a false lock ---------

type cancelReadyBackend struct {
	*FixtureBackend
	ready     bool
	cancelled bool
}

func (b *cancelReadyBackend) ReadyState(context.Context) (bool, bool) { return b.ready, b.cancelled }

func TestCancelledReadinessDoesNotPushLock(t *testing.T) {
	be := &cancelReadyBackend{FixtureBackend: &FixtureBackend{Origin: fixtureOrigin}, ready: false, cancelled: true}
	c := &clock{t: time.Unix(1700000000, 0)}
	d := &fakeDux{allow: true, pin: "123456"}
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Now: c.now, Attempts: &MemoryAttempts{}}, be, &testPIN{version: "v1", allow: true}, d)
	if err != nil {
		t.Fatal(err)
	}
	b.syncState(context.Background())
	if _, ok := d.lastPINState(); ok {
		t.Fatal("a cancelled check pushed a state")
	}
	if b.stateSet {
		t.Fatal("a cancelled check recorded a state")
	}
	// A real lock still pushes.
	be.cancelled, be.ready = false, false
	b.syncState(context.Background())
	if _, ok := d.lastPINState(); !ok {
		t.Fatal("a real lock did not push a state")
	}
}

func TestRBWReadyStateCancelled(t *testing.T) {
	r, _ := rbwBackend(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	ready, cancelled := r.ReadyState(ctx)
	if ready || !cancelled {
		t.Fatalf("ready=%v cancelled=%v", ready, cancelled)
	}
}

// ---- fix 8: the TOTP copy rechecks the PIN epoch after rbw code ------------

func TestTOTPCopyDroppedWhenEpochChanges(t *testing.T) {
	r := setup(t)
	r.backend.FixtureBackend.HasTOTP = true
	r.backend.codeOut = "123456"
	approval := fillThrough(t, r, true)
	r.backend.beforeCode = func() {
		r.b.mu.Lock()
		r.b.epoch++
		r.b.mu.Unlock()
	}
	report(r, approval, "filled", "username", "password")
	if got := r.clip.copied(); len(got) != 0 {
		t.Fatalf("code copied after the epoch changed: %v", got)
	}
	if n := r.dux.noticesOf("totp-failed"); len(n) != 1 {
		t.Fatalf("totp-failed %v", n)
	}
	found := false
	for _, line := range r.logs.all() {
		if strings.Contains(line, "approval-ended") {
			found = true
		}
	}
	if !found {
		t.Fatalf("no approval-ended log: %v", r.logs.all())
	}
}

// ---- fix 3: otp-continued waits for the fill result ------------------------

func TestOtpContinuationNoticeOnlyOnFilled(t *testing.T) {
	r := setup(t)
	r.backend.FixtureBackend.HasTOTP = true
	approval := fillThrough(t, r, true)
	report(r, approval, "filled", "username", "password")
	otp := r.s.Handle(context.Background(), otpRequest(target(), "otp-one", 0))
	if otp.Type != "native-approved" {
		t.Fatalf("otp approve %+v", otp)
	}
	if n := r.dux.noticesOf("otp-continued"); len(n) != 0 {
		t.Fatalf("otp-continued before the fill: %v", n)
	}
	report(r, otp, "cancelled")
	if n := r.dux.noticesOf("otp-continued"); len(n) != 0 {
		t.Fatalf("otp-continued on a cancelled fill: %v", n)
	}
}

// ---- fix 7: copy counts toward the in-flight limit -------------------------

func copyLine(id string) string {
	return `{"version":"passman-dux/7","type":"copy","id":"` + id + `","itemId":"` + exUID + `","what":"password"}`
}

func TestExplorerCopyCountsTowardInflight(t *testing.T) {
	h := newDuxHarness(t)
	release := make(chan struct{})
	var started atomic.Int32
	h.d.SetExplorer(&fakeExplorer{copy: func(ctx context.Context, id, what string, index, clearAfter int) string {
		started.Add(1)
		select {
		case <-release:
		case <-ctx.Done():
		}
		return ""
	}})
	c := h.connect()
	for i := 0; i < duxMaxPasswordIO; i++ {
		c.send(copyLine(fmtID(i)))
	}
	waitFor(t, func() bool { return int(started.Load()) >= duxMaxPasswordIO })
	c.send(copyLine(fmtID(duxMaxPasswordIO)))
	m := c.read()
	if m["type"] != "explorer-error" || m["code"] != "busy" {
		t.Fatalf("copy past the limit got %v", m)
	}
	close(release)
}

func fmtID(n int) string {
	const digits = "0123456789abcdef"
	b := make([]byte, 32)
	for i := range b {
		b[i] = '0'
	}
	b[31] = digits[n%16]
	return string(b)
}

// ---- fix 9: sleep-watch logs each state change once ------------------------

func TestSleepWatchLogsTransitions(t *testing.T) {
	r := setup(t)
	var attempts atomic.Int32
	watch := func(ctx context.Context, _, _, ready func()) error {
		if attempts.Add(1) == 1 {
			return errors.New("sleep watcher: inhibit: refused")
		}
		ready()
		<-ctx.Done()
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); r.b.RunSleepWatch(ctx, watch) }()
	waitFor(t, func() bool {
		return countLog(r.logs.all(), "sleep-watch: unavailable reason=inhibit") == 1 &&
			countLog(r.logs.all(), "sleep-watch: ready") == 1
	})
	// Give the loop time to run any extra iteration; no duplicate line may appear.
	time.Sleep(50 * time.Millisecond)
	if got := countLog(r.logs.all(), "sleep-watch: unavailable reason=inhibit"); got != 1 {
		t.Fatalf("unavailable logged %d times", got)
	}
	cancel()
	<-done
}

func countLog(lines []string, want string) int {
	n := 0
	for _, line := range lines {
		if strings.Contains(line, want) {
			n++
		}
	}
	return n
}

// ---- fix 8: a read that fails after the link closed returns a clean end ----

type closedPipeConn struct{}

func (closedPipeConn) Read([]byte) (int, error)  { return 0, io.ErrClosedPipe }
func (closedPipeConn) Write([]byte) (int, error) { return 0, io.ErrClosedPipe }
func (closedPipeConn) Close() error              { return nil }

// A read that returns io.ErrClosedPipe is a normal end, not a protocol error.
func TestServeReturnsNilOnClosedPipe(t *testing.T) {
	r := setup(t)
	if err := Serve(context.Background(), closedPipeConn{}, r.s); err != nil {
		t.Fatalf("Serve on closed pipe: %v", err)
	}
}
