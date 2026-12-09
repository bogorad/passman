package broker

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	exID1 = "11111111111111111111111111111111"
	exID2 = "22222222222222222222222222222222"
	exID3 = "33333333333333333333333333333333"
	exUID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
	// exNoteUID is a Note item in the adapter tests.
	exNoteUID = "cccccccc-cccc-cccc-cccc-cccccccccccc"
)

type fakeExplorer struct {
	open    func(ctx context.Context) ([]ExplorerItem, *string, string)
	pw      func(ctx context.Context, id string) ([]byte, string)
	details func(ctx context.Context, id string) (ItemDetails, string)
	field   func(ctx context.Context, id string, index int) ([]byte, string)
	totp    func(ctx context.Context, id string) ([]byte, int, int, string)
	copy    func(ctx context.Context, id, what string, index, clearAfter int) string
	sync    func(ctx context.Context) string
}

func (f *fakeExplorer) Details(ctx context.Context, id string) (ItemDetails, string) {
	return f.details(ctx, id)
}
func (f *fakeExplorer) Field(ctx context.Context, id string, index int) ([]byte, string) {
	return f.field(ctx, id, index)
}

func (f *fakeExplorer) Open(ctx context.Context) ([]ExplorerItem, *string, string) {
	return f.open(ctx)
}
func (f *fakeExplorer) Password(ctx context.Context, id string) ([]byte, string) {
	return f.pw(ctx, id)
}
func (f *fakeExplorer) Copy(ctx context.Context, id, what string, index, clearAfter int) string {
	if f.copy != nil {
		return f.copy(ctx, id, what, index, clearAfter)
	}
	return "unavailable"
}
func (f *fakeExplorer) TOTP(ctx context.Context, id string) ([]byte, int, int, string) {
	if f.totp != nil {
		return f.totp(ctx, id)
	}
	return nil, 0, 0, "unavailable"
}
func (f *fakeExplorer) Sync(ctx context.Context) string {
	if f.sync != nil {
		return f.sync(ctx)
	}
	return "unavailable"
}
func (f *fakeExplorer) Close() {}

func exItems(n int) []ExplorerItem {
	items := make([]ExplorerItem, n)
	for i := range items {
		items[i] = ExplorerItem{ID: fmt.Sprintf("%08x-aaaa-aaaa-aaaa-aaaaaaaaaaaa", i), Name: fmt.Sprintf("item %d", i)}
	}
	return items
}

func openLine(id string) string {
	return `{"version":"passman-dux/9","type":"explorer-open","id":"` + id + `"}`
}

func strp(s string) *string { return &s }

func (c *duxClient) readItemsAll(id string) (n int, lines int, hint any) {
	c.t.Helper()
	for {
		m := c.read()
		if m["type"] != "explorer-items" || m["id"] != id {
			c.t.Fatalf("unexpected %v", m)
		}
		lines++
		items := m["items"].([]any)
		if len(items) > 100 {
			c.t.Fatal("chunk too big")
		}
		n += len(items)
		done := m["done"].(bool)
		_, hasHint := m["hint"]
		if !done {
			if hasHint {
				c.t.Fatal("hint on a non-final line")
			}
			continue
		}
		if !hasHint {
			c.t.Fatal("no hint on final line")
		}
		return n, lines, m["hint"]
	}
}

func TestExplorerOpenChunks(t *testing.T) {
	for _, tc := range []struct{ n, lines int }{{0, 1}, {1, 1}, {100, 1}, {101, 2}, {250, 3}} {
		h := newDuxHarness(t)
		h.d.SetExplorer(&fakeExplorer{open: func(context.Context) ([]ExplorerItem, *string, string) {
			return exItems(tc.n), strp("https://example.com"), ""
		}})
		c := h.connect()
		c.send(openLine(exID1))
		n, lines, hint := c.readItemsAll(exID1)
		if n != tc.n || lines != tc.lines || hint != "https://example.com" {
			t.Fatalf("n=%d: got %d items, %d lines, hint %v", tc.n, n, lines, hint)
		}
	}
}

func TestExplorerNullHintAndItemShape(t *testing.T) {
	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{open: func(context.Context) ([]ExplorerItem, *string, string) {
		return []ExplorerItem{{ID: exUID, Name: "n", User: strp("u"), URIs: nil, Type: "note"}}, nil, ""
	}})
	c := h.connect()
	c.send(openLine(exID1))
	_ = c.c.SetReadDeadline(time.Now().Add(5 * time.Second))
	line, err := c.br.ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	want := `{"version":"passman-dux/9","type":"explorer-items","id":"` + exID1 + `","items":[{"id":"` + exUID + `","name":"n","user":"u","folder":null,"uris":[],"type":"note","hasPassword":false,"hasTotp":false}],"done":true,"hint":null}` + "\n"
	if line != want {
		t.Fatalf("line %q", line)
	}
}

func TestExplorerHintFlagDoesNotReduceItemSizeLimit(t *testing.T) {
	item := ExplorerItem{ID: exUID, Type: "login"}
	for range explorerMaxURIs {
		item.URIs = append(item.URIs, "https://example.com/"+strings.Repeat("x", 980))
	}
	metadata, err := json.Marshal(item)
	if err != nil {
		t.Fatal(err)
	}
	item.Name = strings.Repeat("n", explorerMaxItemJSON-len(metadata))
	item.HintMatch = new(false)
	oversized := item
	oversized.ID = exNoteUID
	oversized.Name += "n"
	oversized.HintMatch = new(true)

	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{open: func(context.Context) ([]ExplorerItem, *string, string) {
		return []ExplorerItem{item, oversized}, strp("https://example.com"), ""
	}})
	c := h.connect()
	c.send(openLine(exID1))
	rows := c.read()["items"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["id"] != exUID {
		t.Fatal("hint changed the 16 KiB metadata limit")
	}
}

func TestExplorerHugeItemsSplitBySize(t *testing.T) {
	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{open: func(context.Context) ([]ExplorerItem, *string, string) {
		items := exItems(60)
		for i := range items {
			items[i].URIs = []string{strings.Repeat("a", 900), strings.Repeat("b", 900), strings.Repeat("c", 900)}
		}
		return items, nil, ""
	}})
	c := h.connect()
	c.send(openLine(exID1))
	n, lines, _ := c.readItemsAll(exID1)
	if n != 60 || lines < 3 {
		t.Fatalf("n=%d lines=%d", n, lines)
	}
}

func TestExplorerErrors(t *testing.T) {
	for _, code := range []string{"vault-locked", "unavailable"} {
		h := newDuxHarness(t)
		h.d.SetExplorer(&fakeExplorer{open: func(context.Context) ([]ExplorerItem, *string, string) { return nil, nil, code }})
		c := h.connect()
		c.send(openLine(exID1))
		m := c.read()
		if m["type"] != "explorer-error" || m["code"] != code || m["id"] != exID1 {
			t.Fatalf("got %v", m)
		}
	}
}

func TestExplorerNotSetIsUnavailable(t *testing.T) {
	h := newDuxHarness(t)
	c := h.connect()
	c.send(openLine(exID1))
	if m := c.read(); m["type"] != "explorer-error" || m["code"] != "unavailable" {
		t.Fatalf("got %v", m)
	}
	c.send(`{"version":"passman-dux/9","type":"password","id":"` + exID2 + `","itemId":"` + exUID + `"}`)
	if m := c.read(); m["type"] != "explorer-error" || m["code"] != "unavailable" || m["id"] != exID2 {
		t.Fatalf("got %v", m)
	}
}

func TestExplorerReopenSupersedes(t *testing.T) {
	h := newDuxHarness(t)
	secondStarted := make(chan struct{})
	var mu sync.Mutex
	calls := 0
	release := make(chan struct{})
	h.d.SetExplorer(&fakeExplorer{open: func(ctx context.Context) ([]ExplorerItem, *string, string) {
		mu.Lock()
		calls++
		n := calls
		mu.Unlock()
		if n == 2 {
			close(secondStarted)
		}
		select {
		case <-release:
		case <-ctx.Done():
		}
		return nil, nil, ""
	}})
	c := h.connect()
	c.send(openLine(exID1))
	// The second open supersedes the first: no busy reply, no reply for exID1.
	c.send(openLine(exID2))
	<-secondStarted
	close(release)
	if n, _, _ := c.readItemsAll(exID2); n != 0 {
		t.Fatal("items")
	}
	c.send(openLine(exID3)) // free again
	if n, _, _ := c.readItemsAll(exID3); n != 0 {
		t.Fatal("items")
	}
}

func TestExplorerStrictDecode(t *testing.T) {
	bad := []string{
		`{"version":"passman-dux/9","type":"explorer-open","id":"` + exID1 + `","extra":1}`,
		`{"version":"passman-dux/9","type":"explorer-open","id":"` + exID1 + `","id":"` + exID1 + `"}`,
		`{"version":"passman-dux/9","type":"explorer-open","id":"ABC"}`,
		`{"version":"passman-dux/9","type":"explorer-open","id":1}`,
		`{"version":"passman-dux/3","type":"explorer-open","id":"` + exID1 + `"}`,
		`{"version":"passman-dux/9","type":"explorer-open"}`,
		`{"version":"passman-dux/9","type":"password","id":"` + exID1 + `"}`,
		`{"version":"passman-dux/9","type":"password","id":"` + exID1 + `","itemId":"not-a-uuid"}`,
		`{"version":"passman-dux/9","type":"password","id":"` + exID1 + `","itemId":"` + exUID + `","x":1}`,
		`{"version":"passman-dux/9","type":"explorer-open","id":"` + exID1 + `","pad":"` + strings.Repeat("a", 4100) + `"}`,
	}
	for _, line := range bad {
		h := newDuxHarness(t)
		c := h.connect()
		c.send(line)
		c.expectClosed()
	}
}

func TestExplorerPassword(t *testing.T) {
	h := newDuxHarness(t)
	h.d.SetExplorer(&fakeExplorer{pw: func(_ context.Context, id string) ([]byte, string) {
		switch id {
		case exUID:
			return []byte("p\"w\\\n é<"), ""
		case "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb":
			return nil, "item-not-found"
		}
		return nil, "vault-locked"
	}})
	c := h.connect()
	c.send(`{"version":"passman-dux/9","type":"password","id":"` + exID1 + `","itemId":"` + exUID + `"}`)
	m := c.read()
	if m["type"] != "password" || m["id"] != exID1 || m["itemId"] != exUID || m["password"] != "p\"w\\\n é<" {
		t.Fatalf("got %v", m)
	}
	c.send(`{"version":"passman-dux/9","type":"password","id":"` + exID2 + `","itemId":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"}`)
	if m := c.read(); m["code"] != "item-not-found" || m["id"] != exID2 {
		t.Fatalf("got %v", m)
	}
	c.send(`{"version":"passman-dux/9","type":"password","id":"` + exID3 + `","itemId":"cccccccc-cccc-cccc-cccc-cccccccccccc"}`)
	if m := c.read(); m["code"] != "vault-locked" {
		t.Fatalf("got %v", m)
	}
}

func TestExplorerDoesNotBlockPromptAnswers(t *testing.T) {
	h := newDuxHarness(t)
	release := make(chan struct{})
	started := make(chan struct{})
	h.d.SetExplorer(&fakeExplorer{open: func(ctx context.Context) ([]ExplorerItem, *string, string) {
		close(started)
		select {
		case <-release:
		case <-ctx.Done():
		}
		return nil, nil, ""
	}})
	c := h.connect()
	c.send(openLine(exID1))
	<-started
	res := make(chan promptResult, 1)
	go func() {
		a, _, err := h.d.Prompt(context.Background(), DuxPrompt{Item: "x", Site: "https://example.com"})
		res <- promptResult{a, err}
	}()
	m := c.read()
	if m["type"] != "prompt" {
		t.Fatalf("got %v", m)
	}
	c.answer(m["id"].(string), true, "")
	select {
	case r := <-res:
		if r.err != nil || !r.ans.Approved {
			t.Fatalf("result %v", r)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("answer not processed while explorer ran")
	}
	close(release)
	c.readItemsAll(exID1)
}

func TestExplorerConnectionCloseCancelsWork(t *testing.T) {
	h := newDuxHarness(t)
	started := make(chan struct{})
	cancelled := make(chan struct{})
	h.d.SetExplorer(&fakeExplorer{open: func(ctx context.Context) ([]ExplorerItem, *string, string) {
		close(started)
		<-ctx.Done()
		close(cancelled)
		return nil, nil, ""
	}})
	c := h.connect()
	c.send(openLine(exID1))
	<-started
	_ = c.c.Close()
	select {
	case <-cancelled:
	case <-time.After(5 * time.Second):
		t.Fatal("work not cancelled")
	}
	waitFor(t, func() bool { return !h.d.Connected() })
}

// Adapter and hint tests.

type explorerFakeBackend struct {
	*FixtureBackend
	mu       sync.Mutex
	items    []ExplorerItem
	pws      map[string]string
	notes    map[string]string
	matchIDs map[string]struct{}
	listed   int
}

func (b *explorerFakeBackend) List(context.Context) ([]ExplorerItem, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.listed++
	if b.FixtureBackend.locked {
		return nil, errInvalid
	}
	return b.items, nil
}
func (b *explorerFakeBackend) Password(_ context.Context, id string) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return []byte(b.pws[id]), nil
}
func (b *explorerFakeBackend) Notes(_ context.Context, id string) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if v, ok := b.notes[id]; ok {
		return []byte(v), nil
	}
	return nil, nil
}
func (b *explorerFakeBackend) Details(_ context.Context, id string) (ItemDetails, error) {
	if id == exNoteUID {
		return ItemDetails{Notes: strp("hello")}, nil
	}
	return ItemDetails{}, nil
}
func (b *explorerFakeBackend) Field(_ context.Context, _ string, index int) ([]byte, error) {
	switch index {
	case 0:
		return []byte("fv"), nil
	case 6:
		return nil, errTooLarge
	}
	return nil, errFieldNotFound
}
func (b *explorerFakeBackend) Ready(context.Context) bool {
	b.FixtureBackend.mu.Lock()
	defer b.FixtureBackend.mu.Unlock()
	return !b.FixtureBackend.locked
}

func (b *explorerFakeBackend) ExplorerMatches(context.Context, string) (map[string]struct{}, error) {
	return b.matchIDs, nil
}

func exBroker(t *testing.T, backend Backend) *Broker {
	t.Helper()
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Attempts: &MemoryAttempts{}}, backend, &testPIN{version: "v1", allow: true}, &fakeDux{allow: true})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestExplorerAdapter(t *testing.T) {
	be := &explorerFakeBackend{FixtureBackend: &FixtureBackend{}, items: []ExplorerItem{{ID: exUID, Name: "a", Type: "login"}, {ID: exNoteUID, Name: "n", Type: "note"}}, pws: map[string]string{exUID: "secret"}}
	b := exBroker(t, be)
	a := &explorerAdapter{b: b}
	ctx := context.Background()
	items, hint, code := a.Open(ctx)
	if code != "" || len(items) != 2 || hint != nil {
		t.Fatal("open", items, hint, code)
	}
	for _, item := range items {
		if item.HintMatch != nil {
			t.Fatalf("unhinted item marked as a hint match: %+v", item)
		}
	}
	pw, code := a.Password(ctx, exUID)
	if code != "" || string(pw) != "secret" {
		t.Fatal("password", code)
	}
	if _, code := a.Password(ctx, "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"); code != "item-not-found" {
		t.Fatal("unknown item", code)
	}
	if _, code := a.Password(ctx, exNoteUID); code != "item-not-found" {
		t.Fatal("password of a note", code)
	}
	if det, code := a.Details(ctx, exNoteUID); code != "" || det.Notes == nil || *det.Notes != "hello" {
		t.Fatal("note details", code)
	}
	if _, code := a.Details(ctx, "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"); code != "item-not-found" {
		t.Fatal("unknown details", code)
	}
	if v, code := a.Field(ctx, exUID, 0); code != "" || string(v) != "fv" {
		t.Fatal("field", code)
	}
	if _, code := a.Field(ctx, exUID, 5); code != "field-not-found" {
		t.Fatal("field range", code)
	}
	if _, code := a.Field(ctx, exUID, 6); code != "too-large" {
		t.Fatal("field large", code)
	}
	be.FixtureBackend.SetLocked(true)
	if _, code := a.Password(ctx, exUID); code != "vault-locked" {
		t.Fatal("locked password", code)
	}
	if _, _, code := a.Open(ctx); code != "vault-locked" {
		t.Fatal("locked open", code)
	}
	// A failed open clears the session list, so a later request cannot use it.
	if _, code := a.Password(ctx, exUID); code != "item-not-found" {
		t.Fatal("list survived a failed open", code)
	}
	// A backend without the explorer methods opens as unavailable, so no
	// session list exists and every request says item-not-found.
	plain := &explorerAdapter{b: exBroker(t, &FixtureBackend{})}
	if _, _, code := plain.Open(ctx); code != "unavailable" {
		t.Fatal("plain open", code)
	}
	if _, code := plain.Password(ctx, exUID); code != "item-not-found" {
		t.Fatal("plain password", code)
	}
	if _, code := plain.Details(ctx, exUID); code != "item-not-found" {
		t.Fatal("plain details", code)
	}
	if _, code := plain.Field(ctx, exUID, 0); code != "item-not-found" {
		t.Fatal("plain field", code)
	}
}

func TestAttachExplorerEndToEnd(t *testing.T) {
	be := &explorerFakeBackend{FixtureBackend: &FixtureBackend{}, items: []ExplorerItem{{ID: exUID, Name: "a", URIs: []string{"https://example.com/x"}, Type: "login"}}, pws: map[string]string{exUID: "secret"}}
	b := exBroker(t, be)
	h := newDuxHarness(t)
	b.AttachExplorer(h.d)
	c := h.connect()
	c.send(openLine(exID1))
	if n, _, hint := c.readItemsAll(exID1); n != 1 || hint != nil {
		t.Fatal("open", n, hint)
	}
	c.send(`{"version":"passman-dux/9","type":"password","id":"` + exID2 + `","itemId":"` + exUID + `"}`)
	if m := c.read(); m["password"] != "secret" {
		t.Fatalf("got %v", m)
	}
}

func TestExplorerHintIsLocalToOneOpen(t *testing.T) {
	be := &explorerFakeBackend{
		FixtureBackend: &FixtureBackend{},
		items:          []ExplorerItem{{ID: exUID, Type: "login"}},
		matchIDs:       map[string]struct{}{exUID: {}},
	}
	b := exBroker(t, be)
	e := newFakeExt(t, b, hintReply("https://example.com/login", 1))
	e.associate(t)
	e.pump(t)
	items, _, code := (&explorerAdapter{b: b}).Open(context.Background())
	if code != "" || len(items) != 1 || items[0].HintMatch == nil || !*items[0].HintMatch {
		t.Fatal("hinted open did not mark its match", code)
	}
	if be.items[0].HintMatch != nil {
		t.Fatal("open stored its match flag in the backend list")
	}
}

func TestExplorerOpenSendsAllItemsWithAndWithoutSiteHint(t *testing.T) {
	const origin = "https://www.paypal.com"
	const privatePath = "private-explorer-path"
	const privateQuery = "private-explorer-query"
	r, _ := indexRBW(t, []string{
		listEntry(1, "Base domain", "https://paypal.com/"),
		listEntry(2, "Exact path", origin+"/other"),
		fmt.Sprintf(`{"id":%q,"name":"Travel note","user":null,"folder":null,"uris":[],"type":"Note"}`, idN(3)),
	}, map[string][]string{idN(1): {"0"}, idN(2): {"3"}})
	b := exBroker(t, r)
	var logs logSink
	b.config.Logf = logs.logf
	h := newDuxHarness(t)
	b.AttachExplorer(h.d)
	c := h.connect()
	e := newFakeExt(t, b, hintReply(origin+"/"+privatePath+"?q="+privateQuery, 1))
	e.associate(t)
	e.pump(t)

	checkOpen := func(id string, wantHint any, flags []bool) {
		t.Helper()
		c.send(openLine(id))
		reply := c.read()
		hint, hasHint := reply["hint"]
		if reply["type"] != "explorer-items" || reply["id"] != id || reply["done"] != true || !hasHint || hint != wantHint {
			t.Fatal("unexpected final explorer-items message", reply)
		}
		rows := reply["items"].([]any)
		if len(rows) != 3 {
			t.Fatalf("got %d explorer items, want all 3", len(rows))
		}
		for i, entry := range rows {
			row := entry.(map[string]any)
			if row["id"] != idN(i+1) {
				t.Fatalf("unexpected item at row %d: %v", i, row["id"])
			}
			flag, present := row["hintMatch"]
			if flags == nil {
				if present {
					t.Fatalf("unhinted row %d has a match flag", i)
				}
			} else if flag != flags[i] {
				t.Fatalf("row %d has hintMatch %v, want %v", i, flag, flags[i])
			}
		}
		wire := fmt.Sprint(reply)
		logged := strings.Join(logs.all(), "\n")
		for _, marker := range []string{privatePath, privateQuery} {
			if strings.Contains(wire, marker) || strings.Contains(logged, marker) {
				t.Fatal("active-tab path or query appeared in the Dux reply or broker log")
			}
		}
	}
	checkOpen(exID1, origin, []bool{true, false, false})
	_ = e.client.Close()
	<-e.done
	checkOpen(exID2, nil, nil)
}

// fakeExt is the extension end of one native session.
type fakeExt struct {
	client net.Conn
	done   chan error
	s      *Session
	// answer builds the reply to a query. nil means no reply.
	answer  func(requestID string) any
	queries chan string
}

func newFakeExt(t *testing.T, b *Broker, answer func(string) any) *fakeExt {
	t.Helper()
	s, err := b.NewSession(Principal{ExtensionOrigin: extension})
	if err != nil {
		t.Fatal(err)
	}
	client, host := net.Pipe()
	e := &fakeExt{client: client, done: make(chan error, 1), s: s, answer: answer, queries: make(chan string, 8)}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { e.done <- Serve(ctx, host, s) }()
	t.Cleanup(func() { cancel(); _ = client.Close() })
	return e
}

// request sends one extension request and returns the reply type. It answers
// queries that arrive first.
func (e *fakeExt) request(t *testing.T, q Request) map[string]any {
	t.Helper()
	_ = e.client.SetDeadline(time.Now().Add(5 * time.Second))
	if err := WriteFrame(e.client, q); err != nil {
		t.Fatal(err)
	}
	for {
		data, err := ReadFrame(e.client)
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		if json.Unmarshal(data, &m) != nil {
			t.Fatal("json")
		}
		if m["type"] == hintQueryType {
			e.handleQuery(t, m)
			continue
		}
		return m
	}
}

func (e *fakeExt) handleQuery(t *testing.T, m map[string]any) {
	t.Helper()
	id := m["requestId"].(string)
	if m["version"] != Version || len(m) != 3 || !hintRequestID.MatchString(id) {
		t.Fatalf("bad query %v", m)
	}
	e.queries <- id
	if e.answer != nil {
		if v := e.answer(id); v != nil {
			if err := WriteFrame(e.client, v); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// pump answers queries in the background until the test ends.
func (e *fakeExt) pump(t *testing.T) {
	go func() {
		for {
			data, err := ReadFrame(e.client)
			if err != nil {
				return
			}
			var m map[string]any
			if json.Unmarshal(data, &m) == nil && m["type"] == hintQueryType {
				id := m["requestId"].(string)
				e.queries <- id
				if e.answer != nil {
					if v := e.answer(id); v != nil {
						_ = WriteFrame(e.client, v)
					}
				}
			}
		}
	}()
}

func (e *fakeExt) associate(t *testing.T) {
	t.Helper()
	if m := e.request(t, request("native-associate")); m["type"] != "native-status" {
		t.Fatalf("associate %v", m)
	}
}

func hintReply(rawURL string, at int64) func(string) any {
	return func(id string) any {
		return map[string]any{"version": Version, "type": hintAnswerType, "requestId": id, "url": rawURL, "focusedAt": at}
	}
}
func nullReply(id string) any {
	return map[string]any{"version": Version, "type": hintAnswerType, "requestId": id, "url": nil, "focusedAt": nil}
}

func TestHintMaxFocusWins(t *testing.T) {
	b := exBroker(t, &FixtureBackend{})
	a := newFakeExt(t, b, hintReply("https://old.example/a", 100))
	c := newFakeExt(t, b, hintReply("https://new.example/b?q=1", 900))
	n := newFakeExt(t, b, nullReply)
	for _, e := range []*fakeExt{a, c, n} {
		e.associate(t)
		e.pump(t)
	}
	hint := b.activeOriginHint(context.Background())
	if hint == nil || *hint != "https://new.example/b?q=1" {
		t.Fatalf("hint %v", hint)
	}
}

func TestHintIgnoresBadAnswersAndKeepsSession(t *testing.T) {
	b := exBroker(t, &FixtureBackend{})
	bad := []func(string) any{
		func(id string) any {
			return map[string]any{"version": Version, "type": hintAnswerType, "requestId": id, "url": "https://x.example/path#fragment", "focusedAt": 5}
		},
		func(id string) any {
			return map[string]any{"version": Version, "type": hintAnswerType, "requestId": id, "url": "https://x.example", "focusedAt": nil}
		},
		func(id string) any {
			return map[string]any{"version": Version, "type": hintAnswerType, "requestId": id, "url": nil, "focusedAt": 5}
		},
		func(id string) any {
			return map[string]any{"version": Version, "type": hintAnswerType, "requestId": id, "url": "https://x.example", "focusedAt": 1.5}
		},
		func(id string) any {
			return map[string]any{"version": Version, "type": hintAnswerType, "requestId": id, "url": "https://x.example", "focusedAt": -1}
		},
		func(id string) any {
			return map[string]any{"version": Version, "type": hintAnswerType, "requestId": id, "url": "https://x.example", "focusedAt": 5, "extra": 1}
		},
		func(id string) any {
			return map[string]any{"version": Version, "type": hintAnswerType, "requestId": id, "url": "https://x.example"}
		},
		func(string) any {
			return map[string]any{"version": Version, "type": hintAnswerType, "requestId": "h-unknown", "url": "https://x.example", "focusedAt": 5}
		},
	}
	var exts []*fakeExt
	for _, f := range bad {
		e := newFakeExt(t, b, f)
		e.associate(t)
		e.pump(t)
		exts = append(exts, e)
	}
	good := newFakeExt(t, b, hintReply("https://good.example/path", 1))
	good.associate(t)
	good.pump(t)
	start := time.Now()
	hint := b.activeOriginHint(context.Background())
	if hint == nil || *hint != "https://good.example/path" {
		t.Fatalf("hint %v", hint)
	}
	// The unknown-ID answer never matches, so the wait ends by timeout.
	if d := time.Since(start); d < hintTimeout-100*time.Millisecond || d > hintTimeout+2*time.Second {
		t.Fatalf("wait %v", d)
	}
	_ = exts
	// No session closed: all still serve requests.
	for _, e := range exts {
		select {
		case err := <-e.done:
			t.Fatalf("session closed: %v", err)
		default:
		}
	}
}

func TestHintBadAnswerDoesNotCloseSessionAndRequestsWork(t *testing.T) {
	b := exBroker(t, &FixtureBackend{})
	e := newFakeExt(t, b, func(id string) any {
		return map[string]any{"version": Version, "type": hintAnswerType, "requestId": id, "url": "nonsense", "focusedAt": 3}
	})
	e.associate(t)
	// Queries arrive while a normal request waits for its reply; both work.
	got := make(chan *string, 1)
	go func() { got <- b.activeOriginHint(context.Background()) }()
	q := request("native-status")
	q.RequestID = "again"
	if m := e.request(t, q); m["type"] != "native-status" {
		t.Fatalf("got %v", m)
	}
	if h := <-got; h != nil {
		t.Fatal("bad answer produced a hint")
	}
	q.RequestID = "again2"
	if m := e.request(t, q); m["type"] != "native-status" {
		t.Fatalf("session broke: %v", m)
	}
}

func TestHintTimeoutAndUnassociatedSkipped(t *testing.T) {
	b := exBroker(t, &FixtureBackend{})
	silent := newFakeExt(t, b, nil)
	silent.associate(t)
	silent.pump(t)
	lazy := newFakeExt(t, b, hintReply("https://never.example", 9))
	_ = lazy // never associated: must not be asked
	start := time.Now()
	if h := b.activeOriginHint(context.Background()); h != nil {
		t.Fatal("hint from silence")
	}
	if d := time.Since(start); d < hintTimeout-100*time.Millisecond || d > hintTimeout+2*time.Second {
		t.Fatalf("wait %v", d)
	}
	select {
	case <-lazy.queries:
		t.Fatal("unassociated session was queried")
	default:
	}
}

func TestRBWListAndPassword(t *testing.T) {
	r, command := rbwBackend(t)
	ctx := context.Background()
	if _, err := r.List(ctx); err == nil {
		t.Fatal("locked list allowed")
	}
	if _, err := r.Password(ctx, syntheticItemID); err == nil {
		t.Fatal("locked password allowed")
	}
	setRBWUnlocked(t, command, true)
	items, err := r.List(ctx)
	if err != nil || len(items) != 1 || items[0].ID != syntheticItemID || items[0].Name != "Synthetic account" ||
		items[0].User == nil || *items[0].User != "synthetic-user" || items[0].Folder != nil || len(items[0].URIs) != 1 {
		t.Fatalf("list: %v %v", items, err)
	}
	pw, err := r.Password(ctx, syntheticItemID)
	if err != nil || string(pw) != "  synthetic\npassword  " {
		t.Fatal("password", err)
	}
	if _, err := r.Password(ctx, "not-an-id"); err == nil {
		t.Fatal("bad id allowed")
	}
}

func TestHintSessionEndUnregisters(t *testing.T) {
	b := exBroker(t, &FixtureBackend{})
	e := newFakeExt(t, b, hintReply("https://a.example", 1))
	e.associate(t)
	_ = e.client.Close()
	<-e.done
	if _, ok := sessionLinks.Load(e.s); ok {
		t.Fatal("link kept")
	}
	if h := b.activeOriginHint(context.Background()); h != nil {
		t.Fatal("hint from closed session")
	}
}
