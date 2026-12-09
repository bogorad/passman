package broker

import (
	"context"
	"sync"
	"testing"
)

// TestNativeStatePush checks that a PIN or lock change is pushed to an
// associated extension session as one native-state message.
func TestNativeStatePush(t *testing.T) {
	r := setup(t)
	var mu sync.Mutex
	var got []nativeStateMsg
	link := newSessionLink(func(v any) error {
		msg, ok := v.(nativeStateMsg)
		if !ok {
			t.Errorf("unexpected push %T", v)
			return nil
		}
		mu.Lock()
		got = append(got, msg)
		mu.Unlock()
		return nil
	})
	sessionLinks.Store(r.s, link)
	t.Cleanup(func() { sessionLinks.Delete(r.s) })

	// PIN given while unlocked.
	r.green(t)
	r.b.syncState(context.Background())
	// Wait for the first push so the next change cannot supersede it.
	waitFor(t, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(got) >= 1
	})
	// Lock the vault: the change is pushed again with locked true.
	r.backend.SetLocked(true)
	r.b.syncState(context.Background())
	// No change: nothing is pushed.
	r.b.syncState(context.Background())

	waitFor(t, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(got) >= 2
	})
	// A short settle checks that the unchanged state adds no third push.
	mu.Lock()
	defer mu.Unlock()
	if len(got) != 2 {
		t.Fatalf("pushes %v", got)
	}
	first := got[0]
	if first.Version != Version || first.Type != "native-state" || first.Lock.Locked || first.Pin != "given" {
		t.Fatalf("first push %+v", first)
	}
	second := got[1]
	if !second.Lock.Locked || second.Pin != "given" {
		t.Fatalf("second push %+v", second)
	}
}

// fillOutcome runs one fill and returns the last prompt-result the fake Dux saw.
func fillOutcome(t *testing.T, r *rig, operation string) (fakeOutcome, bool) {
	t.Helper()
	r.fill(operation)
	return r.dux.lastOutcome()
}

func TestPromptResultDenied(t *testing.T) {
	r := setup(t)
	r.green(t)
	r.dux.allow = false
	out, ok := fillOutcome(t, r, "denied-one")
	if !ok || out.result != "denied" {
		t.Fatalf("prompt-result %+v", out)
	}
}

func TestPromptResultApproved(t *testing.T) {
	r := setup(t)
	r.green(t)
	out, ok := fillOutcome(t, r, "approved-one")
	if !ok || out.result != "approved" {
		t.Fatalf("prompt-result %+v", out)
	}
}

func TestPromptResultWrongPINCarriesRetryAfter(t *testing.T) {
	r := setup(t)
	r.dux.pin = "000000" // the wrong PIN
	if out := r.fill("wrong-pin"); out.Code != "denied" {
		t.Fatalf("approve code %q", out.Code)
	}
	o, ok := r.dux.lastOutcome()
	if !ok || o.result != "wrong-pin" || o.retry < 1 {
		t.Fatalf("prompt-result %+v", o)
	}
}

func TestPromptResultSleepWatchUnavailable(t *testing.T) {
	r := setup(t)
	// The sleep watcher goes down while the prompt is open.
	r.dux.before = func() {
		r.b.mu.Lock()
		r.b.sleepDown = true
		r.b.mu.Unlock()
	}
	if out := r.fill("sleep-one"); out.Code != "sleep-watch-unavailable" {
		t.Fatalf("approve code %q", out.Code)
	}
	o, ok := r.dux.lastOutcome()
	if !ok || o.result != "sleep-watch-unavailable" {
		t.Fatalf("prompt-result %+v", o)
	}
}
