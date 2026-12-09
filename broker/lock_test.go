package broker

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"
)

// TestLockExpiresPINAndRequiresItAgain checks that the broker Lock action ends
// the PIN authorization, drops continuations, pushes the vault state, sends
// the locked notice, and makes the next approve ask for the PIN again.
func TestLockExpiresPINAndRequiresItAgain(t *testing.T) {
	r := setup(t)
	r.green(t)
	tab := target().TabID
	r.s.continuations[tab] = &continuation{itemID: "fixture-account", created: r.clock.now(), epoch: r.b.epoch}

	r.b.Lock()

	if r.pinAuthorized() {
		t.Fatal("PIN stayed authorized after lock")
	}
	if n := r.dux.noticesOf("locked"); len(n) != 1 {
		t.Fatalf("locked notice %v", n)
	}
	if pin, ok := r.dux.lastPINState(); !ok || pin {
		t.Fatalf("vault push pin %v %v", pin, ok)
	}
	if _, has := r.s.continuations[tab]; has {
		t.Fatal("continuation survived the lock")
	}

	// The next approve needs the PIN again.
	r.fill("after-lock")
	if p := r.dux.lastPrompt(); !p.PINRequired {
		t.Fatal("next approve did not need the PIN")
	}
}

// TestLockCancelsOpenPrompt checks that a lock during an open prompt ends the
// prompt with prompt-result cancelled. It uses the real Dux socket so the
// prompt waits on its context, as in production.
func TestLockCancelsOpenPrompt(t *testing.T) {
	h := newDuxHarness(t)
	be := &testBackend{FixtureBackend: &FixtureBackend{Origin: fixtureOrigin}}
	pin := &testPIN{version: "v1", allow: true}
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Attempts: &MemoryAttempts{}, FixtureItemIDs: true}, be, pin, h.d)
	if err != nil {
		t.Fatal(err)
	}
	h.d.Vault = b.currentVaultState
	h.d.Lock = b.Lock
	s, err := b.NewSession(Principal{ExtensionOrigin: extension})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	if s.Handle(context.Background(), request("native-associate")).Type != "native-status" {
		t.Fatal("association")
	}
	b.mu.Lock()
	b.pinAuthorized = true
	b.pinVersion = "v1"
	b.mu.Unlock()

	c := h.connect()
	done := make(chan Response, 1)
	go func() {
		ctx := target()
		done <- s.Handle(context.Background(), fillRequest(ctx, plan(ctx)))
	}()
	if m := c.read(); m["type"] != "prompt" {
		t.Fatalf("expected a prompt, got %v", m)
	}
	b.Lock()

	sawCancel := false
	for i := 0; i < 8 && !sawCancel; i++ {
		m := c.read()
		if m["type"] == "prompt-result" && m["result"] == "cancelled" {
			sawCancel = true
		}
	}
	if !sawCancel {
		t.Fatal("no prompt-result cancelled after lock")
	}
	select {
	case out := <-done:
		if out.Type != "native-error" {
			t.Fatalf("fill result %+v", out)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("fill request did not return")
	}
	if b.pinAuthorized {
		t.Fatal("PIN authorized after a lock during the prompt")
	}
}

// TestLockPushesNativeState checks that the lock pushes a native-state message
// to an associated extension session even when the recorded state already has
// the pushed values: the push must be forced, not diffed.
func TestLockPushesNativeState(t *testing.T) {
	r := setup(t)
	// Record the state that the lock will push (locked, no PIN) so an ordinary
	// "did it change?" check would skip the push.
	r.b.mu.Lock()
	r.b.pinAuthorized = false
	r.b.mu.Unlock()
	r.b.stateMu.Lock()
	r.b.lastLocked, r.b.lastPin, r.b.stateSet = true, false, true
	r.b.stateMu.Unlock()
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

	r.b.Lock()

	waitFor(t, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(got) >= 1
	})
	mu.Lock()
	defer mu.Unlock()
	if got[0].Type != "native-state" || got[0].Pin != "needed" {
		t.Fatalf("native-state %+v", got[0])
	}
}

// TestLockDropsExplorerSession checks that item details fail as item-not-found
// after the lock drops the explorer session list.
func TestLockDropsExplorerSession(t *testing.T) {
	be := &explorerFakeBackend{FixtureBackend: &FixtureBackend{}, items: []ExplorerItem{{ID: exUID, Type: "login"}}}
	b := exBroker(t, be)
	b.AttachExplorer(NewDuxServer())
	ctx := context.Background()
	if _, _, code := b.explorer.Open(ctx); code != "" {
		t.Fatal("open", code)
	}
	if _, code := b.explorer.Details(ctx, exUID); code != "" {
		t.Fatal("details before lock", code)
	}
	b.Lock()
	if _, code := b.explorer.Details(ctx, exUID); code != "item-not-found" {
		t.Fatalf("details after lock: %q", code)
	}
}

// TestDuxLockMessage checks that a lock line runs the real broker Lock and that
// Dux receives the vault push and the locked notice.
func TestDuxLockMessage(t *testing.T) {
	h := newDuxHarness(t)
	be := &testBackend{FixtureBackend: &FixtureBackend{Origin: fixtureOrigin}}
	pin := &testPIN{version: "v1", allow: true}
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Attempts: &MemoryAttempts{}, FixtureItemIDs: true}, be, pin, h.d)
	if err != nil {
		t.Fatal(err)
	}
	h.d.Vault = b.currentVaultState
	h.d.Lock = b.Lock
	c := h.connect()
	c.send(fmt.Sprintf(`{"version":%q,"type":"lock"}`, duxVersion))
	// Lock pushes the vault state, then the locked notice.
	if m := c.read(); m["type"] != "vault" || m["locked"] != true {
		t.Fatalf("vault push after lock %v", m)
	}
	if m := c.read(); m["type"] != "notice" || m["code"] != "locked" {
		t.Fatalf("notice after lock %v", m)
	}
}

// TestLockRefusesReservedGrant checks that a grant reserved before Lock is
// refused afterwards: the lock ends the PIN authorization and cancels grants.
func TestLockRefusesReservedGrant(t *testing.T) {
	r := setup(t)
	a := r.approveFill(t)
	r.b.Lock()
	if out := r.s.Handle(context.Background(), releaseRequest(a)); out.Type == "native-released" || r.backend.Reads != 0 {
		t.Fatalf("grant survived the lock: %+v", out)
	}
}

// TestDuxLockRejectsOldVersion checks that a passman-dux/5 hello is rejected.
func TestDuxLockRejectsOldVersion(t *testing.T) {
	h := newDuxHarness(t)
	c := h.dialHello()
	c.send(`{"version":"passman-dux/5","type":"hello","clipboardClear":30}`)
	_ = c.c.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := c.br.ReadBytes('\n'); err == nil {
		t.Fatal("old version hello was accepted")
	}
}
