package fixturehost

import (
	"context"
	"fmt"
	"net"
	"os"
	broker "passsman/native"
	"path/filepath"
	"testing"
	"time"
)

func TestDesktopStateRejectsLiveStaleAndSupervisorMarkers(t *testing.T) {
	runtime := t.TempDir()
	if err := os.Chmod(runtime, 0700); err != nil {
		t.Fatal(err)
	}
	state := desktopState{runtime: runtime}
	if state.locked() {
		t.Fatal("private runtime without lock records is not unlocked")
	}
	for _, name := range []string{"desktop-lock.client", "desktop-lock.supervisor"} {
		path := filepath.Join(runtime, name)
		for _, contents := range []string{fmt.Sprintf("%d\n", os.Getpid()), "99999999\n", "", "invalid\n"} {
			if err := os.WriteFile(path, []byte(contents), 0600); err != nil {
				t.Fatal(err)
			}
			if !state.locked() {
				t.Fatal("lock marker treated as an unlocked desktop")
			}
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chmod(runtime, 0755); err != nil {
		t.Fatal(err)
	}
	if !state.locked() || !(desktopState{runtime: filepath.Join(runtime, "missing")}).locked() {
		t.Fatal("untrusted or missing runtime admitted")
	}
}

func TestSocketBrokerRetainsPINAcrossConnectionsAndRevokesOnDesktopLock(t *testing.T) {
	runtime := t.TempDir()
	if err := os.Chmod(runtime, 0700); err != nil {
		t.Fatal(err)
	}
	state := desktopState{runtime: runtime}
	host := &fixtureAccount{origin: testOrigin, locked: true, revision: 1, username: "synthetic-user", password: "synthetic-password-no-account", approve: true, desktopLocked: state.locked}
	b, err := broker.New(broker.Config{AllowedExtensions: map[string]bool{testExtension: true}, Attempts: &broker.MemoryAttempts{}, FirstRequestUI: host, FixtureItemIDs: true}, host, interactivePIN{}, host)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: filepath.Join(t.TempDir(), "host.sock"), Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- serveInteractiveSocket(ctx, b, listener, nil, state) }()
	t.Cleanup(func() {
		cancel()
		_ = listener.Close()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("socket host did not stop")
		}
	})
	sequence := 0
	newConnection := func() (*broker.Session, func(broker.Request) broker.Response) {
		s, err := b.NewSession(broker.Principal{Room: "internet", ExtensionOrigin: testExtension, Profile: "interactive-host-fixture"})
		if err != nil {
			t.Fatal(err)
		}
		send := func(q broker.Request) broker.Response {
			sequence++
			q.Version, q.RequestID = broker.Version, fmt.Sprintf("socket-test-%d", sequence)
			return s.Handle(context.Background(), q)
		}
		send(broker.Request{Type: "native-associate"})
		return s, send
	}
	approveEventually := func(send func(broker.Request) broker.Response) (broker.Response, broker.FillPlan) {
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			c := target()
			p := loginPlan(fmt.Sprintf("socket-login-%d", sequence))
			out := send(broker.Request{Type: "native-approve", Context: &c, Plan: &p, ItemID: "fixture-account"})
			if out.Type == "native-approved" {
				return out, p
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("host observer did not admit an unlocked desktop")
		return broker.Response{}, broker.FillPlan{}
	}
	first, sendFirst := newConnection()
	approveEventually(sendFirst)
	first.Close()
	second, sendSecond := newConnection()
	defer second.Close()
	approved, plan := approveEventually(sendSecond)
	if host.pinPrompts != 1 || host.approvals != 2 {
		t.Fatal("reconnection repeated the PIN or skipped approval")
	}
	marker := filepath.Join(runtime, "desktop-lock.supervisor")
	if err = os.WriteFile(marker, []byte("99999999\n"), 0600); err != nil {
		t.Fatal(err)
	}
	// This immediate release must fail even before the observer's next tick.
	c := target()
	if out := sendSecond(broker.Request{Type: "native-release", Context: &c, Operation: &plan.OperationIdentity, GrantID: approved.GrantID}); out.Type == "native-released" || len(out.Values) != 0 {
		t.Fatal("lock marker failed to stop immediate credential release")
	}
	// Let the observer see the lock, then remove the record as a real unlock does.
	time.Sleep(150 * time.Millisecond)
	if err = os.Remove(marker); err != nil {
		t.Fatal(err)
	}
	approveEventually(sendSecond)
	if host.pinPrompts != 2 {
		t.Fatal("new desktop unlock period did not require PIN again")
	}
}
