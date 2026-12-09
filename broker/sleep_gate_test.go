package broker

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

func TestRequireSleepWatchStartsDown(t *testing.T) {
	c := &clock{t: time.Unix(1700000000, 0)}
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Now: c.now, Attempts: &MemoryAttempts{}, RequireSleepWatch: true}, &testBackend{FixtureBackend: &FixtureBackend{Origin: fixtureOrigin}}, &testPIN{version: "v1", allow: true}, &fakeDux{allow: true})
	if err != nil {
		t.Fatal(err)
	}
	if !b.sleepDown {
		t.Fatal("sleepDown must start true when the watch is required")
	}
	b, err = New(Config{AllowedExtensions: map[string]bool{extension: true}, Now: c.now, Attempts: &MemoryAttempts{}}, &testBackend{FixtureBackend: &FixtureBackend{Origin: fixtureOrigin}}, &testPIN{version: "v1", allow: true}, &fakeDux{allow: true})
	if err != nil {
		t.Fatal(err)
	}
	if b.sleepDown {
		t.Fatal("sleepDown must start false when the watch is not required")
	}
}

func TestPINGreenOnlyWhileSleepWatchReady(t *testing.T) {
	r := setup(t)
	r.b.mu.Lock()
	r.b.sleepDown = true // as RequireSleepWatch sets it
	r.b.mu.Unlock()
	readyFn := make(chan func(), 1)
	stop := make(chan struct{})
	watch := func(ctx context.Context, _, _, ready func()) error {
		readyFn <- ready
		select {
		case <-stop:
			return errors.New("bus failed")
		case <-ctx.Done():
			return nil
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); r.b.RunSleepWatch(ctx, watch) }()
	ready := <-readyFn
	// The watcher runs but holds no inhibitor yet: the PIN must be refused.
	if out := r.fill("early"); out.Code != "sleep-watch-unavailable" || r.pinAuthorized() {
		t.Fatal("PIN accepted before the watcher was ready", out.Code)
	}
	if r.pin.prompts != 0 {
		t.Fatal("PIN verified before the watcher was ready")
	}
	ready()
	if out := r.fill("ready"); out.Type != "native-approved" || !r.pinAuthorized() {
		t.Fatal("PIN refused after the watcher was ready", out.Code)
	}
	close(stop)
	deadline := time.Now().Add(2 * time.Second)
	for r.pinAuthorized() && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if r.pinAuthorized() {
		t.Fatal("watcher exit kept PIN authorization")
	}
	if out := r.fill("after-exit"); out.Code != "sleep-watch-unavailable" || r.pinAuthorized() {
		t.Fatal("PIN accepted after the watcher exited", out.Code)
	}
	cancel()
	<-done
}

func TestPINStateNotificationsEndOnCurrentState(t *testing.T) {
	r := setup(t)
	for i := 0; i < 500; i++ {
		r.dux.mu.Lock()
		r.dux.pinStates = nil
		r.dux.mu.Unlock()
		r.b.mu.Lock()
		r.b.pinAuthorized = false
		r.b.mu.Unlock()
		// Change-only pushes need a fresh change record each iteration.
		r.b.stateMu.Lock()
		r.b.stateSet = false
		r.b.stateMu.Unlock()
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			r.b.mu.Lock()
			r.b.pinAuthorized = true
			r.b.mu.Unlock()
			r.b.publishPINState()
		}()
		go func() {
			defer wg.Done()
			r.b.ExpirePIN()
		}()
		wg.Wait()
		last, ok := r.dux.lastPINState()
		if !ok || last != r.pinAuthorized() {
			t.Fatalf("iteration %d: Dux shows %v but broker is %v", i, last, r.pinAuthorized())
		}
	}
}
