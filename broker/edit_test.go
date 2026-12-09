package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

// editBackendTest is an in-memory edit backend for the adapter tests. It keeps
// item JSON in a map and can inject a read or write error.
type editBackendTest struct {
	*FixtureBackend
	mu          sync.Mutex
	items       map[string][]byte
	folders     []byte
	gen         []byte
	genErr      error
	getErr      error
	editErr     error
	editCalls   int
	createCalls int
	deleteCalls int
	lastApplied []byte
	lastCreated []byte
	lastDeleted string
	createReply []byte
	createErr   error
	deleteErr   error
	synced      int
	refreshed   int
}

func newEditBackendTest() *editBackendTest {
	return &editBackendTest{FixtureBackend: &FixtureBackend{Origin: fixtureOrigin}, items: map[string][]byte{}, folders: []byte("[]")}
}

func (b *editBackendTest) setItem(id, doc string) {
	b.mu.Lock()
	b.items[id] = []byte(doc)
	b.mu.Unlock()
}

func (b *editBackendTest) ItemGet(_ context.Context, id string) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.getErr != nil {
		return nil, b.getErr
	}
	doc, ok := b.items[id]
	if !ok {
		return nil, errItemNotFound
	}
	return append([]byte(nil), doc...), nil
}

func (b *editBackendTest) ItemEdit(_ context.Context, id string, doc []byte) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.editCalls++
	b.lastApplied = append([]byte(nil), doc...)
	if b.editErr != nil {
		return nil, b.editErr
	}
	b.items[id] = append([]byte(nil), doc...)
	return []byte(`{}`), nil
}

func (b *editBackendTest) ItemCreate(_ context.Context, doc []byte) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.createCalls++
	b.lastCreated = append([]byte(nil), doc...)
	if b.createErr != nil {
		return nil, b.createErr
	}
	if b.createReply != nil {
		return append([]byte(nil), b.createReply...), nil
	}
	id := "99999999-9999-4999-8999-999999999999"
	var top map[string]json.RawMessage
	if json.Unmarshal(doc, &top) == nil {
		raw, _ := json.Marshal(id)
		top["id"] = raw
		out, _ := json.Marshal(top)
		b.items[id] = append([]byte(nil), out...)
		return out, nil
	}
	return doc, nil
}

func (b *editBackendTest) ItemDelete(_ context.Context, id string) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.deleteCalls++
	b.lastDeleted = id
	if b.deleteErr != nil {
		return nil, b.deleteErr
	}
	delete(b.items, id)
	return []byte(`{}`), nil
}

func (b *editBackendTest) FolderList(context.Context) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return append([]byte(nil), b.folders...), nil
}

func (b *editBackendTest) Generate(_ context.Context, n int) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.genErr != nil {
		return nil, b.genErr
	}
	if b.gen != nil {
		return append([]byte(nil), b.gen...), nil
	}
	return bytes.Repeat([]byte("P"), n), nil
}

func (b *editBackendTest) RefreshIndex() {
	b.mu.Lock()
	b.refreshed++
	b.mu.Unlock()
}

func (b *editBackendTest) Sync(context.Context) error {
	b.mu.Lock()
	b.synced++
	b.mu.Unlock()
	return nil
}

func (b *editBackendTest) itemCount() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.editCalls
}

func (b *editBackendTest) syncCount() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.synced
}

type editRig struct {
	b     *Broker
	a     *editAdapter
	be    *editBackendTest
	pin   *testPIN
	dux   *fakeDux
	logs  *logSink
	id    string
	rev   string
	clock *clock
}

func newEditRig(t *testing.T) *editRig {
	t.Helper()
	c := &clock{t: time.Unix(1700000000, 0)}
	pin := &testPIN{version: "v1", allow: true}
	be := newEditBackendTest()
	d := &fakeDux{allow: true, pin: "123456"}
	logs := &logSink{}
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Now: c.now, GrantLifetime: 10 * time.Second, Attempts: &MemoryAttempts{}, FixtureItemIDs: true, Logf: logs.logf, Clipboard: &fakeClipboard{}}, be, pin, d)
	if err != nil {
		t.Fatal(err)
	}
	be.setItem(syntheticItemID, syntheticItemJSON(syntheticItemID))
	a := &editAdapter{b: b}
	// Attach like AttachEditor does, so syncState sees the live editor.
	b.editor = a
	return &editRig{b: b, a: a, be: be, pin: pin, dux: d, logs: logs, id: syntheticItemID, rev: "2024-01-01T00:00:00.000Z", clock: c}
}

func (r *editRig) open(t *testing.T) DuxEditForm {
	t.Helper()
	form, code := r.a.EditOpen(context.Background(), r.id)
	if code != "" {
		t.Fatalf("EditOpen code %q", code)
	}
	return form
}

func TestEditOpenBuildsNonSecretForm(t *testing.T) {
	r := newEditRig(t)
	r.be.mu.Lock()
	r.be.folders = []byte(fmt.Sprintf(`[{"object":"folder","id":%q,"name":"Work"}]`, "dddddddd-dddd-dddd-dddd-dddddddddddd"))
	r.be.mu.Unlock()
	// The item points at that folder so the form carries folderId.
	doc := strings.Replace(syntheticItemJSON(r.id), `"folderId":null`, `"folderId":"dddddddd-dddd-dddd-dddd-dddddddddddd"`, 1)
	r.be.setItem(r.id, doc)

	form := r.open(t)
	if form.ItemID != r.id || form.Type != "login" || form.Name != "Synthetic account" {
		t.Fatalf("form header %+v", form)
	}
	if !form.HasPassword {
		t.Fatal("login password presence lost")
	}
	if form.Username == nil || *form.Username != "synthetic-user" {
		t.Fatalf("username %v", form.Username)
	}
	if form.Notes == nil || *form.Notes != "synthetic notes" {
		t.Fatalf("notes %v", form.Notes)
	}
	if form.FolderID == nil || *form.FolderID != "dddddddd-dddd-dddd-dddd-dddddddddddd" {
		t.Fatalf("folderId %v", form.FolderID)
	}
	if len(form.Folders) != 1 || form.Folders[0].Name != "Work" {
		t.Fatalf("folders %+v", form.Folders)
	}
	if len(form.URIs) != 2 || form.URIs[0].URI != fixtureOrigin+"/login" || form.URIs[0].Match != nil {
		t.Fatalf("uris %+v", form.URIs)
	}
	if form.URIs[1].Match == nil || *form.URIs[1].Match != 3 {
		t.Fatalf("uri match %+v", form.URIs[1])
	}
	if len(form.Fields) != 2 {
		t.Fatalf("fields %+v", form.Fields)
	}
	hidden, text := form.Fields[0], form.Fields[1]
	if hidden.Type != "hidden" || !hidden.HasValue || hidden.Value != nil {
		t.Fatalf("hidden field %+v", hidden)
	}
	if text.Type != "text" || text.Value == nil || *text.Value != "7" {
		t.Fatalf("text field %+v", text)
	}
	// The wire form must never carry the password or the hidden value.
	raw, _ := json.Marshal(form)
	for _, secret := range []string{"synthetic-password"} {
		if bytes.Contains(raw, []byte(secret)) {
			t.Fatalf("form leaked %q: %s", secret, raw)
		}
	}
}

func TestEditOpenRefusesOtherTypesAndReprompt(t *testing.T) {
	r := newEditRig(t)
	cases := map[string]string{
		"not-editable":      strings.Replace(syntheticItemJSON(r.id), `"type":1}`, `"type":3}`, 1),
		"reprompt-required": strings.Replace(syntheticItemJSON(r.id), `"reprompt":0`, `"reprompt":1`, 1),
	}
	for want, doc := range cases {
		r.be.setItem(r.id, doc)
		if _, code := r.a.EditOpen(context.Background(), r.id); code != want {
			t.Fatalf("doc %s: code %q want %q", doc, code, want)
		}
	}
}

func TestEditOpenNoteIsEditable(t *testing.T) {
	r := newEditRig(t)
	note := `{"id":"` + r.id + `","type":2,"name":"N","revisionDate":"2024-01-01T00:00:00.000Z","reprompt":0,"notes":"body","folderId":null,"fields":[]}`
	r.be.setItem(r.id, note)
	form := r.open(t)
	if form.Type != "note" || form.Username != nil || len(form.URIs) != 0 || form.HasPassword {
		t.Fatalf("note form %+v", form)
	}
}

func TestEditGenerateAndRevealMasked(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	handle, code := r.a.Generate(context.Background(), 24)
	if code != "" || handle == "" {
		t.Fatalf("generate code %q", code)
	}
	val, code := r.a.GeneratedReveal(handle)
	defer clear(val)
	if code != "" || string(val) != strings.Repeat("P", 24) {
		t.Fatalf("reveal code %q val %q", code, val)
	}
	if _, code := r.a.GeneratedReveal("deadbeef"); code != "generated-not-found" {
		t.Fatalf("unknown handle code %q", code)
	}
	r.a.Close()
	if _, code := r.a.GeneratedReveal(handle); code != "invalid-request" {
		t.Fatalf("handle survived close: %q", code)
	}
}

func TestEditSaveRejectsChangedRevision(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	_, code := r.a.EditSave(context.Background(), r.id, "stale", EditChanges{SetName: true, Name: "x"})
	if code != "conflict" {
		t.Fatalf("code %q", code)
	}
}

func TestEditSaveDetectsExternalChange(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	// The item changes on the server between open and save.
	r.be.setItem(r.id, strings.Replace(syntheticItemJSON(r.id), "2024-01-01T00:00:00.000Z", "2024-09-09T09:09:09.000Z", 1))
	_, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetName: true, Name: "x"})
	if code != "conflict" {
		t.Fatalf("code %q", code)
	}
	if r.be.itemCount() != 0 {
		t.Fatal("wrote despite a conflict")
	}
}

func TestEditSaveApprovesWithoutPINWhenAuthorized(t *testing.T) {
	r := newEditRig(t)
	r.b.mu.Lock()
	r.b.pinAuthorized = true
	r.b.pinVersion = "v1"
	r.b.mu.Unlock()
	r.open(t)
	row, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetName: true, Name: "Renamed"})
	if code != "" {
		t.Fatalf("code %q", code)
	}
	if row.Name != "Renamed" || !row.HasPassword {
		t.Fatalf("row %+v", row)
	}
	p := r.dux.lastPrompt()
	if p.Kind != "edit" || p.PINRequired || len(p.Changes) != 1 || p.Changes[0] != "name" {
		t.Fatalf("prompt %+v", p)
	}
	// The changed name reached the backend, and only that key changed.
	var top map[string]json.RawMessage
	if json.Unmarshal(r.be.lastApplied, &top) != nil {
		t.Fatal("bad applied json")
	}
	var name string
	_ = json.Unmarshal(top["name"], &name)
	if name != "Renamed" {
		t.Fatalf("name %q", name)
	}
	var login map[string]json.RawMessage
	_ = json.Unmarshal(top["login"], &login)
	if _, ok := login["password"]; !ok {
		t.Fatal("password dropped from fresh item")
	}
	if _, ok := top["favorite"]; !ok {
		t.Fatal("unknown key favorite not preserved")
	}
}

func TestEditSaveAsksPINWhenAmber(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	_, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetName: true, Name: "Renamed"})
	if code != "" {
		t.Fatalf("code %q", code)
	}
	if !r.dux.lastPrompt().PINRequired {
		t.Fatal("amber prompt did not require the PIN")
	}
	if !r.pinAuthorized() {
		t.Fatal("PIN success did not authorize")
	}
}

func TestEditSaveWrongPINDenied(t *testing.T) {
	r := newEditRig(t)
	r.dux.pin = "000000"
	r.open(t)
	_, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetName: true, Name: "Renamed"})
	if code != "denied" {
		t.Fatalf("code %q", code)
	}
	if r.be.itemCount() != 0 {
		t.Fatal("wrote after a wrong PIN")
	}
}

func (r *editRig) pinAuthorized() bool {
	r.b.mu.Lock()
	defer r.b.mu.Unlock()
	return r.b.pinAuthorized
}

func TestEditSaveMapsWriteErrors(t *testing.T) {
	cases := []struct {
		err  error
		want string
	}{
		{&CommandError{Code: "missing_revision"}, "conflict-reload"},
		{&CommandError{Code: "local_state"}, "saved-with-warning"},
		{&CommandError{Code: "forbidden"}, "forbidden"},
		{errRepromptRequired, "reprompt-required"},
	}
	for _, tc := range cases {
		r := newEditRig(t)
		r.b.mu.Lock()
		r.b.pinAuthorized = true
		r.b.pinVersion = "v1"
		r.b.mu.Unlock()
		r.open(t)
		r.be.mu.Lock()
		r.be.editErr = tc.err
		r.be.mu.Unlock()
		_, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetName: true, Name: "x"})
		if code != tc.want {
			t.Fatalf("err %v: code %q want %q", tc.err, code, tc.want)
		}
		if tc.want == "conflict-reload" && r.be.syncCount() != 1 {
			t.Fatalf("missing_revision did not sync once: %d", r.be.syncCount())
		}
		if tc.want == "saved-with-warning" && r.be.itemCount() != 1 {
			t.Fatalf("local_state retried the write: %d", r.be.itemCount())
		}
	}
}

func TestEditSaveValidation(t *testing.T) {
	big := func(prefix string, n int) string { return prefix + strings.Repeat("a", n) }
	str := func(s string) *string { return &s }
	cases := map[string]EditChanges{
		"empty name":        {SetName: true, Name: ""},
		"name control char": {SetName: true, Name: "a\x01b"},
		"name too long":     {SetName: true, Name: big("", editMaxName+1)},
		"username ctrl":     {SetUsername: true, Username: "a\x00b"},
		"notes control":     {SetNotes: true, Notes: "a\x07b"},
		"notes too long":    {SetNotes: true, Notes: big("", editMaxNotes+1)},
		"password ctrl":     {Password: &EditPassword{Value: str("a\x01b")}},
		"password too long": {Password: &EditPassword{Value: str(big("", editMaxPassword+1))}},
		"uri too long":      {SetURIs: true, URIs: []EditURI{{URI: big("", editMaxURI+1)}}},
		"uri bad match":     {SetURIs: true, URIs: []EditURI{{URI: "https://a", Match: intp(6)}}},
		"too many uris":     {SetURIs: true, URIs: make([]EditURI, editMaxURIs+1)},
		"field name ctrl":   {SetFields: true, Fields: []EditField{{Name: "a\x02b", Type: "text", Value: "v"}}},
		"field value long":  {SetFields: true, Fields: []EditField{{Name: "n", Type: "text", Value: big("", editMaxFieldValue+1)}}},
		"too many fields":   {SetFields: true, Fields: make([]EditField, editMaxFields+1)},
		"folder ctrl":       {SetFolder: true, FolderID: str("a\x03b")},
	}
	for name, ch := range cases {
		r := newEditRig(t)
		r.open(t)
		if _, code := r.a.EditSave(context.Background(), r.id, r.rev, ch); code != "invalid-request" {
			t.Fatalf("%s: code %q", name, code)
		}
		if r.be.itemCount() != 0 {
			t.Fatalf("%s: wrote invalid changes", name)
		}
	}
}

func TestEditSaveNoteRejectsLoginParts(t *testing.T) {
	r := newEditRig(t)
	r.be.setItem(r.id, `{"id":"`+r.id+`","type":2,"name":"N","revisionDate":"2024-01-01T00:00:00.000Z","notes":"b"}`)
	r.open(t)
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetUsername: true, Username: "x"}); code != "invalid-request" {
		t.Fatalf("code %q", code)
	}
}

func TestEditCloseDropsSession(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	r.a.Close()
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetName: true, Name: "x"}); code != "invalid-request" {
		t.Fatalf("code %q", code)
	}
}

func TestEditSavePasswordFromHandle(t *testing.T) {
	r := newEditRig(t)
	r.b.mu.Lock()
	r.b.pinAuthorized = true
	r.b.pinVersion = "v1"
	r.b.mu.Unlock()
	r.open(t)
	handle, code := r.a.Generate(context.Background(), 16)
	if code != "" {
		t.Fatalf("generate %q", code)
	}
	_, code = r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{Password: &EditPassword{Handle: &handle}})
	if code != "" {
		t.Fatalf("save code %q", code)
	}
	var top struct {
		Login struct {
			Password string `json:"password"`
		} `json:"login"`
	}
	if json.Unmarshal(r.be.lastApplied, &top) != nil || top.Login.Password != strings.Repeat("P", 16) {
		t.Fatalf("generated password not written: %s", r.be.lastApplied)
	}
	if bytes.Contains(r.be.lastApplied, []byte(handle)) {
		t.Fatal("handle written into the item")
	}
}

func TestEditSaveFieldsKeepsHiddenByIndex(t *testing.T) {
	r := newEditRig(t)
	r.b.mu.Lock()
	r.b.pinAuthorized = true
	r.b.pinVersion = "v1"
	r.b.mu.Unlock()
	r.open(t)
	keep := 0
	changes := EditChanges{SetFields: true, Fields: []EditField{
		{Keep: &keep},
		{Name: "Rank", Type: "text", Value: "9"},
	}}
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, changes); code != "" {
		t.Fatalf("code %q", code)
	}
	var top struct {
		Fields []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"fields"`
	}
	if json.Unmarshal(r.be.lastApplied, &top) != nil || len(top.Fields) != 2 {
		t.Fatalf("fields %s", r.be.lastApplied)
	}
	if top.Fields[0].Name != "PIN" || top.Fields[0].Value != "1234" {
		t.Fatalf("kept field %s", r.be.lastApplied)
	}
	if top.Fields[1].Name != "Rank" || top.Fields[1].Value != "9" {
		t.Fatalf("changed field %s", r.be.lastApplied)
	}
}

func TestEditNoSecretInLogs(t *testing.T) {
	r := newEditRig(t)
	r.b.mu.Lock()
	r.b.pinAuthorized = true
	r.b.pinVersion = "v1"
	r.b.mu.Unlock()
	r.open(t)
	_, _ = r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{Password: &EditPassword{Value: strp("typed-secret-value")}})
	for _, line := range r.logs.all() {
		if strings.Contains(line, "typed-secret-value") || strings.Contains(line, "synthetic-password") {
			t.Fatalf("secret in log: %q", line)
		}
	}
}

func intp(n int) *int { return &n }

func TestParseDuxEditRequestStrict(t *testing.T) {
	good := fmt.Sprintf(`{"version":%q,"type":"edit-open","id":%q,"itemId":%q}`, duxVersion, exID1, syntheticItemID)
	if _, ok := parseDuxEditRequest([]byte(good)); !ok {
		t.Fatal("good edit-open rejected")
	}
	id := fmt.Sprintf("%q", exID1)
	bad := []string{
		`{"version":"passman-dux/8","type":"edit-open","id":` + id + `,"itemId":` + fmt.Sprintf("%q", syntheticItemID) + `}`,
		`{"version":"` + duxVersion + `","type":"edit-open","id":` + id + `}`,
		`{"version":"` + duxVersion + `","type":"edit-open","id":` + id + `,"itemId":"x"}`,
		`{"version":"` + duxVersion + `","type":"edit-open","id":` + id + `,"itemId":` + fmt.Sprintf("%q", syntheticItemID) + `,"x":1}`,
		`{"version":"` + duxVersion + `","type":"edit-save","id":` + id + `,"itemId":` + fmt.Sprintf("%q", syntheticItemID) + `,"revisionDate":"r","changes":{"bogus":1}}`,
		`{"version":"` + duxVersion + `","type":"edit-save","id":` + id + `,"itemId":` + fmt.Sprintf("%q", syntheticItemID) + `,"revisionDate":"r","changes":{"password":{}}}`,
		`{"version":"` + duxVersion + `","type":"edit-save","id":` + id + `,"itemId":` + fmt.Sprintf("%q", syntheticItemID) + `,"revisionDate":"r","changes":{"uris":[{"uri":"x","match":9}]}}`,
	}
	for _, line := range bad {
		if _, ok := parseDuxEditRequest([]byte(line)); ok {
			t.Fatalf("accepted bad line: %s", line)
		}
	}
}

// TestRBWItemCommandsNeverPutValuesInArgv drives the real adapter against the
// subprocess fake. It checks the exact argv and that the password never leaves
// stdin.
func TestRBWItemCommandsNeverPutValuesInArgv(t *testing.T) {
	r, command := rbwBackend(t)
	setRBWUnlocked(t, command, true)
	ctx := context.Background()

	doc, err := r.ItemGet(ctx, syntheticItemID)
	if err != nil {
		t.Fatalf("ItemGet: %v", err)
	}
	if !bytes.Contains(doc, []byte("synthetic-password")) {
		t.Fatal("ItemGet did not return the full item")
	}
	clear(doc)

	edited := strings.Replace(syntheticItemJSON(syntheticItemID), "synthetic-password", "new-typed-password", 1)
	saved, err := r.ItemEdit(ctx, syntheticItemID, []byte(edited))
	if err != nil {
		t.Fatalf("ItemEdit: %v", err)
	}
	clear(saved)

	gen, err := r.Generate(ctx, 12)
	if err != nil || len(gen) != 12 {
		t.Fatalf("Generate: %v %q", err, gen)
	}
	clear(gen)

	if _, err := r.FolderList(ctx); err != nil {
		t.Fatalf("FolderList: %v", err)
	}

	calls := recordedCalls(t, command)
	sawGet, sawEdit := false, false
	for _, args := range calls {
		joined := strings.Join(args, " ")
		if strings.Contains(joined, "new-typed-password") || strings.Contains(joined, "synthetic-password") {
			t.Fatalf("password in argv: %q", joined)
		}
		if len(args) == 4 && args[0] == "item" && args[1] == "get" && args[2] == "--" && args[3] == syntheticItemID {
			sawGet = true
		}
		if len(args) == 4 && args[0] == "item" && args[1] == "edit" && args[2] == "--" && args[3] == syntheticItemID {
			sawEdit = true
		}
	}
	if !sawGet || !sawEdit {
		t.Fatalf("unexpected calls: %v", calls)
	}
	// The edit applied to the stored item, and stdin carried the secret.
	stored, _ := r.ItemGet(ctx, syntheticItemID)
	defer clear(stored)
	if !bytes.Contains(stored, []byte("new-typed-password")) {
		t.Fatal("edit did not persist through stdin")
	}
}

func TestRBWItemEditConflictRoundTrip(t *testing.T) {
	r, command := rbwBackend(t)
	setRBWUnlocked(t, command, true)
	ctx := context.Background()
	doc, err := r.ItemGet(ctx, syntheticItemID)
	if err != nil {
		t.Fatal(err)
	}
	// A stale revisionDate makes the fake report conflict.
	stale := strings.Replace(string(doc), "2024-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z", 1)
	clear(doc)
	out, err := r.ItemEdit(ctx, syntheticItemID, []byte(stale))
	if err == nil {
		clear(out)
		t.Fatal("stale edit accepted")
	}
	if rbwCode(err) != "conflict" {
		t.Fatalf("code %q", rbwCode(err))
	}
}

type fakeEditor struct {
	mu         sync.Mutex
	form       DuxEditForm
	openCode   string
	handle     string
	genCode    string
	value      []byte
	revealCode string
	row        ExplorerItem
	saveCode   string
	createRow  ExplorerItem
	createOpen DuxEditForm
	deleteCode string
	lastChange EditChanges
	lastType   string
	lastDelete string
	lastLength int
	calls      []string
	closed     int
	cancelled  int
}

func (f *fakeEditor) EditOpen(_ context.Context, id string) (DuxEditForm, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "open:"+id)
	return f.form, f.openCode
}
func (f *fakeEditor) Generate(_ context.Context, length int) (string, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lastLength = length
	return f.handle, f.genCode
}
func (f *fakeEditor) GeneratedReveal(handle string) ([]byte, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]byte(nil), f.value...), f.revealCode
}
func (f *fakeEditor) EditSummary(id string, ch EditChanges) ([]string, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lastChange = ch
	if f.saveCode != "" {
		return nil, f.saveCode
	}
	return []string{"summary"}, ""
}
func (f *fakeEditor) CreateSummary(itemType string, ch EditChanges) ([]string, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lastChange = ch
	f.lastType = itemType
	return []string{"name"}, ""
}
func (f *fakeEditor) CreateOpen(_ context.Context, itemType string) (DuxEditForm, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lastType = itemType
	return f.createOpen, f.openCode
}
func (f *fakeEditor) ItemCreate(_ context.Context, itemType string, ch EditChanges) (ExplorerItem, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lastChange = ch
	f.lastType = itemType
	return f.createRow, f.saveCode
}
func (f *fakeEditor) ItemDelete(_ context.Context, itemID string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lastDelete = itemID
	return f.deleteCode
}
func (f *fakeEditor) EditSave(_ context.Context, id, rev string, ch EditChanges) (ExplorerItem, string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.lastChange = ch
	return f.row, f.saveCode
}
func (f *fakeEditor) Cancel() { f.mu.Lock(); f.cancelled++; f.mu.Unlock() }
func (f *fakeEditor) Close()  { f.mu.Lock(); f.closed++; f.mu.Unlock() }

func (f *fakeEditor) counts() (closed, cancelled int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.closed, f.cancelled
}

func TestDuxEditMessagesOverSocket(t *testing.T) {
	h := newDuxHarness(t)
	fe := &fakeEditor{
		form: DuxEditForm{ItemID: syntheticItemID, RevisionDate: "r1", Type: "login", Name: "Synthetic account",
			Username: strp("synthetic-user"), URIs: []EditURI{{URI: "https://a", Match: intp(2)}},
			Folders:     []EditFolder{{ID: "dddddddd-dddd-dddd-dddd-dddddddddddd", Name: "Work"}},
			Fields:      []EditFormField{{Index: 0, Name: strp("PIN"), Type: "hidden", HasValue: true}},
			HasPassword: true},
		handle: exID3,
		value:  []byte("generated-pw"),
		row:    ExplorerItem{ID: syntheticItemID, Name: "Renamed", Type: "login", HasPassword: true, URIs: []string{}},
	}
	h.d.SetEditor(fe)
	c := h.connect()

	c.send(fmt.Sprintf(`{"version":%q,"type":"edit-open","id":%q,"itemId":%q}`, duxVersion, exID1, syntheticItemID))
	m := c.read()
	if m["type"] != "edit-form" || m["itemType"] != "login" || m["hasPassword"] != true || m["name"] != "Synthetic account" {
		t.Fatalf("edit-form %v", m)
	}
	if m["revisionDate"] != "r1" {
		t.Fatalf("revisionDate %v", m["revisionDate"])
	}
	if uris, _ := m["uris"].([]any); len(uris) != 1 {
		t.Fatalf("uris %v", m["uris"])
	}

	c.send(fmt.Sprintf(`{"version":%q,"type":"generate","id":%q,"length":20}`, duxVersion, exID2))
	m = c.read()
	if m["type"] != "generated" || m["handle"] != exID3 {
		t.Fatalf("generated %v", m)
	}

	c.send(fmt.Sprintf(`{"version":%q,"type":"generated-reveal","id":%q,"handle":%q}`, duxVersion, exID2, exID3))
	m = c.read()
	if m["type"] != "generated-value" || m["value"] != "generated-pw" {
		t.Fatalf("generated-value %v", m)
	}

	c.send(fmt.Sprintf(`{"version":%q,"type":"edit-save","id":%q,"itemId":%q,"revisionDate":"r1","changes":{"name":"Renamed"}}`, duxVersion, exID1, syntheticItemID))
	m = c.read()
	if m["type"] != "edit-saved" {
		t.Fatalf("edit-saved %v", m)
	}
	item, _ := m["item"].(map[string]any)
	if item["id"] != syntheticItemID || item["name"] != "Renamed" {
		t.Fatalf("saved item %v", m["item"])
	}

	c.send(fmt.Sprintf(`{"version":%q,"type":"edit-cancel","id":%q}`, duxVersion, exID1))
	waitFor(t, func() bool { _, cancelled := fe.counts(); return cancelled == 1 })
}

func TestDuxEditErrorOverSocket(t *testing.T) {
	h := newDuxHarness(t)
	fe := &fakeEditor{openCode: "not-editable"}
	h.d.SetEditor(fe)
	c := h.connect()
	c.send(fmt.Sprintf(`{"version":%q,"type":"edit-open","id":%q,"itemId":%q}`, duxVersion, exID1, syntheticItemID))
	m := c.read()
	if m["type"] != "edit-error" || m["code"] != "not-editable" {
		t.Fatalf("edit-error %v", m)
	}
}

func TestDuxEditDroppedOnDisconnect(t *testing.T) {
	h := newDuxHarness(t)
	fe := &fakeEditor{form: DuxEditForm{ItemID: syntheticItemID, Type: "login", Name: "n"}}
	h.d.SetEditor(fe)
	c := h.connect()
	c.send(fmt.Sprintf(`{"version":%q,"type":"edit-open","id":%q,"itemId":%q}`, duxVersion, exID1, syntheticItemID))
	if m := c.read(); m["type"] != "edit-form" {
		t.Fatalf("edit-form %v", m)
	}
	c.c.Close()
	waitFor(t, func() bool { closed, _ := fe.counts(); return closed >= 1 })
}

func TestBrokerLockDropsEditSession(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	r.b.editor = r.a
	r.b.Lock()
	if _, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{SetName: true, Name: "x"}); code != "invalid-request" {
		t.Fatalf("session survived lock: %q", code)
	}
}

func TestEditSummaryLabelsMatchBroker(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	ch := EditChanges{
		Password: &EditPassword{Handle: strp(exID3)},
		SetURIs:  true,
		URIs: []EditURI{
			{Index: intp(0), URI: fixtureOrigin + "/login"},
			{Index: intp(1), URI: fixtureOrigin + "/two", Match: intp(0)},
		},
	}
	labels, code := r.a.EditSummary(r.id, ch)
	if code != "" {
		t.Fatalf("EditSummary code %q", code)
	}
	want := []string{"password", "URI 2 match type"}
	if len(labels) != len(want) || labels[0] != want[0] || labels[1] != want[1] {
		t.Fatalf("labels %v want %v", labels, want)
	}
	// A no-op summary says "nothing" and never writes.
	noop, code := r.a.EditSummary(r.id, EditChanges{SetName: true, Name: "Synthetic account"})
	if code != "" || len(noop) != 1 || noop[0] != "nothing" {
		t.Fatalf("no-op summary %v code %q", noop, code)
	}
}

func TestDuxEditSummaryOverSocket(t *testing.T) {
	h := newDuxHarness(t)
	fe := &fakeEditor{}
	h.d.SetEditor(fe)
	c := h.connect()
	c.send(fmt.Sprintf(`{"version":%q,"type":"edit-summary","id":%q,"itemId":%q,"changes":{"name":"Renamed"}}`, duxVersion, exID1, syntheticItemID))
	m := c.read()
	if m["type"] != "edit-summary" {
		t.Fatalf("edit-summary %v", m)
	}
	labels, _ := m["labels"].([]any)
	if len(labels) != 1 || labels[0] != "summary" {
		t.Fatalf("labels %v", m["labels"])
	}
}
