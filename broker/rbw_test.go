package broker

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func commandDir(c Command) string {
	return strings.TrimPrefix(c.Environment[1], "PASSSMAN_COMMAND_DIR=")
}

// setRBWUnlocked changes the fake rbw state the way rbw's own agent would. It
// does not go through the recorded command, so it is not a broker call.
func setRBWUnlocked(t *testing.T, c Command, unlocked bool) {
	t.Helper()
	state := filepath.Join(commandDir(c), "unlocked")
	if unlocked {
		if err := os.WriteFile(state, []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
		return
	}
	_ = os.Remove(state)
}

func recordedCalls(t *testing.T, c Command) [][]string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(commandDir(c), "calls"))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		t.Fatal(err)
	}
	var calls [][]string
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		var args []string
		if err := json.Unmarshal([]byte(line), &args); err != nil {
			t.Fatal(err)
		}
		calls = append(calls, args)
	}
	return calls
}

func rbwBackend(t *testing.T) (*RBWBackend, Command) {
	t.Helper()
	command := fixtureCommand(t)
	cache := filepath.Join(t.TempDir(), "encrypted-cache")
	if err := os.WriteFile(cache, syntheticCache(t, syntheticList(), nil), 0600); err != nil {
		t.Fatal(err)
	}
	return &RBWBackend{Command: command, CachePath: cache}, command
}

func TestRBWAdapterUsesMetadataThenExactFields(t *testing.T) {
	r, command := rbwBackend(t)
	ctx := context.Background()
	if r.Ready(ctx) {
		t.Fatal("locked rbw reported ready")
	}
	if _, err := r.Matches(ctx, fixtureOrigin, fixtureOrigin+"/login"); err == nil {
		t.Fatal("locked metadata allowed")
	}
	setRBWUnlocked(t, command, true)
	if !r.Ready(ctx) {
		t.Fatal("gate is not open from construction")
	}
	items, err := r.Matches(ctx, fixtureOrigin, fixtureOrigin+"/login")
	if err != nil || len(items) != 1 || items[0].ID != syntheticItemID {
		t.Fatalf("metadata: %v %v", items, err)
	}
	values, err := r.Extract(ctx, syntheticItemID, []string{"username", "saved-password"})
	if err != nil {
		t.Fatal(err)
	}
	if values["username"] != " synthetic-user " || values["saved-password"] != "  synthetic\npassword  " {
		t.Fatal("adapter transformed credential")
	}
	clear(values)
	if _, err := r.Extract(ctx, "name-that-might-fuzzily-match", []string{"saved-password"}); err == nil {
		t.Fatal("non-ID selection allowed")
	}
	if _, err := r.Extract(ctx, syntheticItemID, []string{"otp"}); err == nil {
		t.Fatal("implicit TOTP generation")
	}
	setRBWUnlocked(t, command, false)
	if r.Ready(ctx) {
		t.Fatal("rbw lock not reflected")
	}
	if _, err := r.Extract(ctx, syntheticItemID, []string{"saved-password"}); err == nil {
		t.Fatal("locked extraction")
	}
}

func TestRBWExplorerListIncludesCredentiallessLogin(t *testing.T) {
	r, command := rbwBackend(t)
	const passkeyID = "018f2e42-aaaa-7bbb-8ccc-000000000009"
	list := `[{
"id":"` + passkeyID + `","name":"Passkey only","user":null,"folder":null,
"uris":["https://example.com/login"],"type":"Login"
}]`
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_LIST="+list)
	setRBWUnlocked(t, command, true)
	items, err := r.List(context.Background())
	if err != nil || len(items) != 1 || items[0].ID != passkeyID || items[0].Name != "Passkey only" {
		t.Fatalf("items=%+v err=%v", items, err)
	}
}

func TestRBWRevokeCancelsInFlightCallAndReopensGate(t *testing.T) {
	r, command := rbwBackend(t)
	setRBWUnlocked(t, command, true)
	guard, cancel, err := r.guarded(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := r.Command.Run(guard, []string{"block"}, nil, 10)
		done <- err
	}()
	time.Sleep(200 * time.Millisecond)
	r.Revoke()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("in-flight call was not cancelled")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Revoke did not cancel the in-flight call")
	}
	if !r.Ready(context.Background()) {
		t.Fatal("fresh gate not open after Revoke")
	}
	for _, call := range recordedCalls(t, command) {
		if call[0] == "lock" || call[0] == "unlock" {
			t.Fatal("Revoke ran rbw", call)
		}
	}
}

func rbwBroker(t *testing.T, d *fakeDux) (*Broker, *Session, Command) {
	t.Helper()
	backend, command := rbwBackend(t)
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Attempts: &MemoryAttempts{}}, backend, &testPIN{version: "v1", allow: true}, d)
	if err != nil {
		t.Fatal(err)
	}
	s, err := b.NewSession(Principal{ExtensionOrigin: extension})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	s.Handle(context.Background(), request("native-associate"))
	return b, s, command
}

func TestRealBackendDoesNotExtractOnHostDeny(t *testing.T) {
	d := &fakeDux{allow: false, pin: "123456"}
	_, s, command := rbwBroker(t, d)
	setRBWUnlocked(t, command, true)
	c := target()
	q := fillRequest(c, plan(c))
	q.ItemID = syntheticItemID
	if out := s.Handle(context.Background(), q); out.Code != "denied" {
		t.Fatalf("host deny: %+v", out)
	}
	// The index build reads the one Login item once. Nothing reads it for release.
	if n := countCalls(t, command, "get"); n > 1 {
		t.Fatal("backend get after the index build, before approval:", n)
	}
}

func TestBrokerNeverRunsRBWLockOrUnlock(t *testing.T) {
	d := &fakeDux{allow: true, pin: "123456"}
	b, s, command := rbwBroker(t, d)
	setRBWUnlocked(t, command, true)
	c := target()
	q := fillRequest(c, plan(c))
	q.ItemID = syntheticItemID
	out := s.Handle(context.Background(), q)
	if out.Type != "native-approved" {
		t.Fatalf("approve: %+v", out)
	}
	if rel := s.Handle(context.Background(), releaseRequest(out)); rel.Type != "native-released" {
		t.Fatalf("release: %+v", rel)
	}
	b.ExpirePIN()
	s.Handle(context.Background(), request("native-lock"))
	s.Handle(context.Background(), request("native-unlock"))
	s.Handle(context.Background(), request("native-status"))
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); b.RunExpiry(ctx) }()
	time.Sleep(1200 * time.Millisecond)
	cancel()
	<-done
	for _, call := range recordedCalls(t, command) {
		if call[0] == "lock" || call[0] == "unlock" {
			t.Fatal("broker ran rbw", call)
		}
	}
}
