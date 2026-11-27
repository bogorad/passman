package broker

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

func countRequest(c BrowserContext) Request {
	q := request("native-count")
	q.Context = &c
	q.FrameURL = frameURL(c)
	return q
}

func countAt(origin string) BrowserContext {
	c := target()
	c.TopOrigin, c.FrameOrigin = origin, origin
	return c
}

func TestNativeCountHidesItemsWithoutUsernameAndPassword(t *testing.T) {
	r := setup(t)
	r.green(t)
	c := target()
	r.b.backend = manyItemsBackend{Backend: r.backend, items: []Item{
		{ID: "018f2e42-aaaa-7bbb-8ccc-000000000011", Label: "empty", Origin: c.FrameOrigin, NoUsername: true, NoPassword: true},
		{ID: "018f2e42-aaaa-7bbb-8ccc-000000000012", Label: "username only", Origin: c.FrameOrigin, NoPassword: true},
		{ID: "018f2e42-aaaa-7bbb-8ccc-000000000013", Label: "password only", Origin: c.FrameOrigin, NoUsername: true},
	}}
	out := r.s.Handle(context.Background(), countRequest(c))
	if out.Type != "native-count" || out.Count != 2 {
		t.Fatalf("unexpected count reply: %+v", out)
	}
}

func TestNativeCountFixtureWire(t *testing.T) {
	r := setup(t)
	r.s.Handle(context.Background(), request("native-associate"))
	r.green(t)
	out := r.s.Handle(context.Background(), countRequest(target()))
	data, _ := json.Marshal(out)
	if string(data) != `{"version":"passsman/6","type":"native-count","requestId":"request","count":1}` {
		t.Fatal(string(data))
	}
	out = r.s.Handle(context.Background(), countRequest(countAt("https://other.example.test")))
	data, _ = json.Marshal(out)
	if string(data) != `{"version":"passsman/6","type":"native-count","requestId":"request","count":0}` {
		t.Fatal(string(data))
	}
	if r.backend.Reads != 0 || r.dux.calls.Load() != 0 {
		t.Fatal("count read secrets or prompted")
	}
	for _, q := range []Request{request("native-status"), matchRequest(target())} {
		data, _ = json.Marshal(r.s.Handle(context.Background(), q))
		if strings.Contains(string(data), `"count"`) {
			t.Fatal(string(data))
		}
	}
	r.backend.SetLocked(true)
	out = r.s.Handle(context.Background(), countRequest(target()))
	if out.Code != "vault-locked" {
		t.Fatal(out.Code)
	}
	data, _ = json.Marshal(out)
	if strings.Contains(string(data), `"count"`) {
		t.Fatal(string(data))
	}
	b2 := setup(t)
	b2.s.associated = false
	if out := b2.s.Handle(context.Background(), countRequest(target())); out.Code != "not-associated" {
		t.Fatal(out.Code)
	}
}

func TestNativeCountStrictFields(t *testing.T) {
	ctx, _ := json.Marshal(target())
	p, _ := json.Marshal(plan(target()))
	ok := fmt.Sprintf(`{"version":"passsman/6","type":"native-count","requestId":"r","frameUrl":"https://login.example.test/login","context":%s}`, ctx)
	if _, err := decodeRequest([]byte(ok), true); err != nil {
		t.Fatal(err)
	}
	bad := []string{
		`{"version":"passsman/6","type":"native-count","requestId":"r"}`,
		strings.Replace(ok, `"requestId":"r"`, `"requestId":"r","grantId":"g"`, 1),
		strings.Replace(ok, `"requestId":"r"`, `"requestId":"r","itemId":"fixture-account"`, 1),
		strings.Replace(ok, `"requestId":"r"`, fmt.Sprintf(`"requestId":"r","plan":%s`, p), 1),
		strings.Replace(ok, `"requestId":"r"`, `"requestId":"r","operation":{"operationId":"o","planDigest":"d"}`, 1),
		strings.Replace(ok, `"requestId":"r"`, `"requestId":"r","flow":{}`, 1),
		strings.Replace(ok, `"requestId":"r"`, `"requestId":"r","extra":1`, 1),
	}
	for i, text := range bad {
		if _, err := decodeRequest([]byte(text), true); err == nil {
			t.Fatal("accepted invalid request", i)
		}
	}
}

func countRBW(t *testing.T, list string) (*RBWBackend, Command) {
	t.Helper()
	r, command := rbwBackend(t)
	if list != "" {
		r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_LIST="+list)
		if err := os.WriteFile(r.CachePath, syntheticCache(t, list, nil), 0600); err != nil {
			t.Fatal(err)
		}
		command = r.Command
	}
	setRBWUnlocked(t, command, true)
	return r, command
}

func listCalls(t *testing.T, c Command) int {
	n := 0
	for _, call := range recordedCalls(t, c) {
		if call[0] == "list" {
			n++
		}
	}
	return n
}

func TestRBWCountEqualsMatchItems(t *testing.T) {
	id := func(i int) string { return fmt.Sprintf("018f2e42-aaaa-7bbb-8ccc-%012d", i) }
	entry := func(i int, name string, uris ...string) string {
		u, _ := json.Marshal(uris)
		n, _ := json.Marshal(name)
		return fmt.Sprintf(`{"id":%q,"name":%s,"user":null,"folder":null,"uris":%s,"type":"Login"}`, id(i), n, u)
	}
	list := "[" + strings.Join([]string{
		entry(1, "a", "https://example.test/login", "https://example.test/other"),
		entry(2, "b", "https://example.test:8443/x"),
		entry(3, "c", "http://example.test/"),
		entry(4, "d", "https://sub.example.test/", "https://example.test"),
		entry(5, "bad\nname", "https://example.test/"),
		entry(6, "", "https://example.test/"),
		entry(7, "e", "https://user@example.test/", "not a uri", "https://EXAMPLE.test/"),
		entry(8, "f", "https://example.test:443/"),
		`{"id":"` + id(9) + `","name":"note","user":null,"folder":null,"uris":["https://example.test/"],"type":"SecureNote"}`,
	}, ",") + "]"
	r, _ := countRBW(t, list)
	for _, origin := range []string{"https://example.test", "https://example.test:8443", "http://example.test", "https://sub.example.test", "https://nothing.example.test"} {
		items, err := r.Matches(context.Background(), origin, origin+"/login")
		if err != nil {
			t.Fatal(err)
		}
		n, err := r.Count(context.Background(), origin, origin+"/login")
		if err != nil || n != len(items) {
			t.Fatalf("%s: count %d items %d %v", origin, n, len(items), err)
		}
	}
	if n, _ := r.Count(context.Background(), "https://example.test", "https://example.test"+"/login"); n != 6 {
		t.Fatal("expected 6 for base domain (incl. http upgrade)", n)
	}
}

func TestRBWCountIndexRebuildsOnlyOnRevisionChange(t *testing.T) {
	r, command := countRBW(t, "")
	ctx := context.Background()
	for range 3 {
		if n, err := r.Count(ctx, fixtureOrigin, fixtureOrigin+"/login"); err != nil || n != 1 {
			t.Fatal(n, err)
		}
	}
	if n, err := r.Count(ctx, "https://nothing.other.test", "https://nothing.other.test"+"/login"); err != nil || n != 0 {
		t.Fatal(n, err)
	}
	if got := listCalls(t, command); got != 1 {
		t.Fatal("list calls", got)
	}
	unlocked := 0
	for _, call := range recordedCalls(t, command) {
		if call[0] == "unlocked" {
			unlocked++
		}
	}
	if unlocked != 4 {
		t.Fatal("unlocked calls", unlocked)
	}
	// Replace the cache file: new inode and size, so a new revision.
	if err := os.WriteFile(r.CachePath+".new", append(syntheticCache(t, syntheticList(), nil), "\n"...), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(r.CachePath+".new", r.CachePath); err != nil {
		t.Fatal(err)
	}
	if n, err := r.Count(ctx, fixtureOrigin, fixtureOrigin+"/login"); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if got := listCalls(t, command); got != 2 {
		t.Fatal("list calls after change", got)
	}
	// Locked: vault-locked path, no list.
	setRBWUnlocked(t, command, false)
	if _, err := r.Count(ctx, fixtureOrigin, fixtureOrigin+"/login"); err == nil {
		t.Fatal("locked count allowed")
	}
	if got := listCalls(t, command); got != 2 {
		t.Fatal("list calls while locked", got)
	}
}

func TestRBWCountConcurrentSingleFlightAndRevokeClears(t *testing.T) {
	r, command := rbwBackend(t)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_LIST_SLOW=1")
	command = r.Command
	setRBWUnlocked(t, command, true)
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if n, err := r.Count(context.Background(), fixtureOrigin, fixtureOrigin+"/login"); err != nil || n != 1 {
				t.Error(n, err)
			}
		}()
		time.Sleep(10 * time.Millisecond)
	}
	wg.Wait()
	if got := listCalls(t, command); got != 1 {
		t.Fatal("concurrent list calls", got)
	}
	r.Revoke()
	if r.index != nil {
		t.Fatal("Revoke kept the index")
	}
	if n, err := r.Count(context.Background(), fixtureOrigin, fixtureOrigin+"/login"); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	if got := listCalls(t, command); got != 2 {
		t.Fatal("list calls after Revoke", got)
	}
}

func TestRBWCountThroughBrokerLockedAndNotAssociated(t *testing.T) {
	d := &fakeDux{allow: true, pin: "123456"}
	_, s, command := rbwBroker(t, d)
	if out := s.Handle(context.Background(), countRequest(target())); out.Code != "vault-locked" {
		t.Fatal(out.Code)
	}
	setRBWUnlocked(t, command, true)
	out := s.Handle(context.Background(), countRequest(target()))
	if out.Type != "native-count" || out.Count != 1 {
		t.Fatalf("%+v", out)
	}
}
