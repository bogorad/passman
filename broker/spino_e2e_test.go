package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"testing"
)

// TestSpinoBrokerEdit drives the broker's real edit builder/merge against a
// disposable Vaultwarden through the guarded rbw.sh wrapper. It only runs when
// PASSMAN_SPINO_RBW (the wrapper) and PASSMAN_SPINO_ITEM (a login UUID) are set,
// for example from tests/vault-e2e/bin/write-tests.sh. It never touches a real
// vault: every call goes through the wrapper's isolated pmtest profile.
func TestSpinoBrokerEdit(t *testing.T) {
	sh := os.Getenv("PASSMAN_SPINO_RBW")
	id := os.Getenv("PASSMAN_SPINO_ITEM")
	if sh == "" || id == "" {
		t.Skip("spino e2e: set PASSMAN_SPINO_RBW and PASSMAN_SPINO_ITEM")
	}
	ctx := context.Background()
	be := spinoRBW{sh: sh}

	raw, err := be.ItemGet(ctx, id)
	if err != nil {
		t.Fatalf("item get: %v", err)
	}
	form, origURIs, code := buildForm(raw)
	if code != "" {
		t.Fatalf("buildForm: %s", code)
	}
	if form.Type != "login" {
		t.Fatalf("item is %q, want login", form.Type)
	}
	if len(origURIs) < 2 {
		t.Fatalf("want at least 2 URIs, got %d", len(origURIs))
	}
	if form.RevisionDate == "" {
		t.Fatalf("item has no revisionDate")
	}
	for i := range origURIs {
		if origURIs[i].ReadOnly {
			t.Fatalf("URI %d cannot be shown; the test needs editable URIs", i)
		}
	}
	sess := &editSession{
		itemID: id, name: form.Name, typ: form.Type, revisionDate: form.RevisionDate,
		raw: append([]byte(nil), raw...), origURIs: origURIs,
		folders: map[string]string{}, foldersOK: true, handles: map[string][]byte{},
		origName: form.Name, origUsername: copyStringPtr(form.Username),
		origNotes: copyStringPtr(form.Notes), origFolderID: copyStringPtr(form.FolderID),
		origFields: append([]EditFormField(nil), form.Fields...),
	}
	clear(raw)

	// The base item, to compare what the merge must keep.
	before, err := be.ItemGet(ctx, id)
	if err != nil {
		t.Fatalf("item get (before): %v", err)
	}
	beforeKeys := uriExtraKeys(t, before)
	beforeFields := topFields(t, before)
	beforeFavorite := topRaw(t, before, "favorite")
	origUser := loginUsername(t, before)

	// Change the username and URI 2's match type, sending every URI by index
	// like Dux does. This must merge into the stored URI objects, not replace
	// them, so uriChecksum and any other keys survive.
	newUser := "broker-e2e-user"
	newMatch := 1
	if origURIs[1].Match != nil && *origURIs[1].Match == newMatch {
		newMatch = 3
	}
	ch := EditChanges{SetUsername: true, Username: newUser, SetURIs: true}
	for i := range origURIs {
		idx := i
		e := EditURI{Index: &idx, URI: origURIs[i].URI, Match: origURIs[i].Match}
		if i == 1 {
			m := newMatch
			e.Match = &m
		}
		ch.URIs = append(ch.URIs, e)
	}
	prepared, pcode := prepareChanges(sess, ch)
	if pcode != "" {
		t.Fatalf("prepareChanges: %s", pcode)
	}

	fresh, err := be.ItemGet(ctx, id)
	if err != nil {
		t.Fatalf("item get (fresh): %v", err)
	}
	if rev, ok := itemRevision(fresh); !ok || rev != sess.revisionDate {
		t.Fatalf("revision moved before apply")
	}
	applied, acode := applyChanges(fresh, prepared, nil, form.Type)
	clear(fresh)
	if acode != "" {
		t.Fatalf("applyChanges: %s", acode)
	}
	if _, err := be.ItemEdit(ctx, id, applied); err != nil {
		t.Fatalf("item edit: %v", err)
	}
	clear(applied)

	after, err := be.ItemGet(ctx, id)
	if err != nil {
		t.Fatalf("item get (after): %v", err)
	}
	defer clear(after)

	if got := loginUsername(t, after); got != newUser {
		t.Errorf("username: got %q, want %q", got, newUser)
	} else {
		fmt.Printf("PASS  broker apply: username changed through rbw-ng\n")
	}
	if got := loginURIMatch(t, after, 1); got != newMatch {
		t.Errorf("URI 2 match: got %d, want %d", got, newMatch)
	} else {
		fmt.Printf("PASS  broker apply: URI 2 match changed through rbw-ng\n")
	}

	afterKeys := uriExtraKeys(t, after)
	kept := true
	for i := range beforeKeys {
		for k := range beforeKeys[i] {
			if !afterKeys[i][k] {
				kept = false
				t.Errorf("URI %d lost key %q", i, k)
			}
		}
	}
	if kept {
		fmt.Printf("PASS  broker apply: URI other keys (uriChecksum) kept\n")
	}

	if !equalJSON(beforeFields, topFields(t, after)) {
		t.Errorf("custom fields changed")
	} else {
		fmt.Printf("PASS  broker apply: custom fields kept\n")
	}
	if !bytes.Equal(bytes.TrimSpace(beforeFavorite), bytes.TrimSpace(topRaw(t, after, "favorite"))) {
		t.Errorf("favorite changed")
	} else {
		fmt.Printf("PASS  broker apply: favorite kept\n")
	}

	// Put the username back so the server-side web-vault check that runs after
	// this edit still sees the original username. The item key, the decryption
	// and the favorite flag are proved there (rbw item get never exposes the
	// item key: rbw uses it to decrypt and drops it).
	if err := restoreUsername(ctx, be, id, origUser); err != nil {
		t.Fatalf("restore username: %v", err)
	}
	back, err := be.ItemGet(ctx, id)
	if err != nil {
		t.Fatalf("item get (restored): %v", err)
	}
	defer clear(back)
	if got := loginUsername(t, back); got != origUser {
		t.Errorf("restored username: got %q, want %q", got, origUser)
	} else {
		fmt.Printf("PASS  broker apply: username restored for the web check\n")
	}
}

// restoreUsername sets login.username back to want and writes the item, keeping
// every other key.
func restoreUsername(ctx context.Context, be spinoRBW, id, want string) error {
	raw, err := be.ItemGet(ctx, id)
	if err != nil {
		return err
	}
	defer clear(raw)
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		return err
	}
	var login map[string]json.RawMessage
	if err := json.Unmarshal(top["login"], &login); err != nil {
		return err
	}
	u, _ := json.Marshal(want)
	login["username"] = u
	loginRaw, _ := json.Marshal(login)
	top["login"] = loginRaw
	out, err := json.Marshal(top)
	if err != nil {
		return err
	}
	_, err = be.ItemEdit(ctx, id, out)
	return err
}

// spinoRBW is an editBackend over the guarded rbw.sh wrapper.
type spinoRBW struct{ sh string }

func (s spinoRBW) run(ctx context.Context, stdin []byte, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, s.sh, args...)
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var out, errb bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errb
	if err := cmd.Run(); err != nil {
		return out.Bytes(), fmt.Errorf("%w: %s", err, bytes.TrimSpace(errb.Bytes()))
	}
	return out.Bytes(), nil
}

func (s spinoRBW) ItemGet(ctx context.Context, id string) ([]byte, error) {
	return s.run(ctx, nil, "item", "get", "--", id)
}
func (s spinoRBW) ItemEdit(ctx context.Context, id string, item []byte) ([]byte, error) {
	return s.run(ctx, item, "item", "edit", "--", id)
}
func (s spinoRBW) ItemCreate(ctx context.Context, item []byte) ([]byte, error) {
	return s.run(ctx, item, "item", "create")
}
func (s spinoRBW) ItemDelete(ctx context.Context, id string) ([]byte, error) {
	return s.run(ctx, nil, "item", "delete", "--", id)
}
func (s spinoRBW) ItemCode(ctx context.Context, id string) ([]byte, error) {
	return s.run(ctx, nil, "item", "code", id)
}
func (s spinoRBW) FolderList(ctx context.Context) ([]byte, error) {
	return s.run(ctx, nil, "folder", "list")
}
func (s spinoRBW) Generate(ctx context.Context, n int) ([]byte, error) {
	return s.run(ctx, nil, "generate", strconv.Itoa(n))
}

func topRaw(t *testing.T, raw []byte, key string) json.RawMessage {
	t.Helper()
	var top map[string]json.RawMessage
	if err := json.Unmarshal(raw, &top); err != nil {
		t.Fatalf("decode top: %v", err)
	}
	return top[key]
}

func topFields(t *testing.T, raw []byte) json.RawMessage {
	t.Helper()
	return topRaw(t, raw, "fields")
}

func loginObj(t *testing.T, raw []byte) map[string]json.RawMessage {
	t.Helper()
	var login map[string]json.RawMessage
	if err := json.Unmarshal(topRaw(t, raw, "login"), &login); err != nil {
		t.Fatalf("decode login: %v", err)
	}
	return login
}

func loginUsername(t *testing.T, raw []byte) string {
	t.Helper()
	var u string
	if err := json.Unmarshal(loginObj(t, raw)["username"], &u); err != nil {
		t.Fatalf("decode username: %v", err)
	}
	return u
}

func loginURIMatch(t *testing.T, raw []byte, i int) int {
	t.Helper()
	var urs []map[string]json.RawMessage
	if err := json.Unmarshal(loginObj(t, raw)["uris"], &urs); err != nil {
		t.Fatalf("decode uris: %v", err)
	}
	if i >= len(urs) {
		t.Fatalf("URI %d missing", i)
	}
	var m int
	if err := json.Unmarshal(urs[i]["match"], &m); err != nil {
		t.Fatalf("decode match: %v", err)
	}
	return m
}

// uriExtraKeys records, per URI, the keys present besides uri and match.
func uriExtraKeys(t *testing.T, raw []byte) []map[string]bool {
	t.Helper()
	var urs []map[string]json.RawMessage
	if err := json.Unmarshal(loginObj(t, raw)["uris"], &urs); err != nil {
		t.Fatalf("decode uris: %v", err)
	}
	out := make([]map[string]bool, len(urs))
	for i, u := range urs {
		out[i] = map[string]bool{}
		for k := range u {
			if k != "uri" && k != "match" {
				out[i][k] = true
			}
		}
	}
	return out
}

func equalJSON(a, b json.RawMessage) bool {
	var va, vb any
	if json.Unmarshal(a, &va) != nil || json.Unmarshal(b, &vb) != nil {
		return false
	}
	ja, _ := json.Marshal(va)
	jb, _ := json.Marshal(vb)
	return bytes.Equal(ja, jb)
}

// TestSpinoBrokerStep2 creates a login (with a TOTP secret) and a secure note
// through the broker's real create builder against the disposable
// Vaultwarden, reads the login's 6-digit code, and moves the note to the trash.
// It only runs when PASSMAN_SPINO_RBW is set, for example from
// tests/vault-e2e/bin/write-tests.sh.
func TestSpinoBrokerStep2(t *testing.T) {
	sh := os.Getenv("PASSMAN_SPINO_RBW")
	if sh == "" {
		t.Skip("spino e2e: set PASSMAN_SPINO_RBW")
	}
	ctx := context.Background()
	be := spinoRBW{sh: sh}

	const secret = "JBSWY3DPEHPK3PXP"
	pw := []byte("CreateStep2-123!")
	login := EditChanges{
		SetName: true, Name: "broker-e2e-step2-login",
		SetUsername: true, Username: "step2-user",
		Password: &EditPassword{Value: strp(string(pw))},
		SetURIs:  true, URIs: []EditURI{{URI: "https://step2.example.invalid", Match: intp(0)}},
		SetNotes: true, Notes: "step2 notes",
		TOTP: totpValue(secret),
	}
	doc, code := buildNewItem("login", login, pw)
	if code != "" {
		t.Fatalf("buildNewItem login: %s", code)
	}
	saved, err := be.ItemCreate(ctx, doc)
	clear(doc)
	if err != nil {
		t.Fatalf("item create login: %v", err)
	}
	var createdLogin struct {
		ID    string `json:"id"`
		Login struct {
			HasTotp *bool `json:"hasTotp"`
		} `json:"login"`
	}
	badLogin := json.Unmarshal(saved, &createdLogin) != nil || createdLogin.ID == ""
	clear(saved)
	if badLogin {
		t.Fatalf("create login reply has no id")
	}
	if createdLogin.Login.HasTotp == nil || !*createdLogin.Login.HasTotp {
		t.Fatalf("created login is not marked hasTotp")
	}
	fmt.Printf("PASS  broker create: login created through rbw-ng (%s)\n", createdLogin.ID)

	got, err := be.ItemGet(ctx, createdLogin.ID)
	if err != nil {
		t.Fatalf("item get login: %v", err)
	}
	var check struct {
		Login struct {
			TOTP *string `json:"totp"`
		} `json:"login"`
	}
	badSecret := json.Unmarshal(got, &check) != nil || check.Login.TOTP == nil || *check.Login.TOTP != secret
	clear(got)
	if badSecret {
		t.Fatalf("stored TOTP is not the cleaned secret")
	}
	fmt.Printf("PASS  broker create: TOTP secret stored through rbw-ng\n")

	coderaw, err := be.ItemCode(ctx, createdLogin.ID)
	if err != nil {
		t.Fatalf("item code: %v", err)
	}
	var cr struct {
		Code   string `json:"code"`
		Period int    `json:"period"`
	}
	codeOK := json.Unmarshal(coderaw, &cr) == nil && regexp.MustCompile(`^[0-9]{6}$`).MatchString(cr.Code)
	clear(coderaw)
	if !codeOK {
		t.Fatalf("rbw item code did not return a 6-digit code")
	}
	fmt.Printf("PASS  broker create: rbw item code returned a 6-digit code\n")

	note := EditChanges{SetName: true, Name: "broker-e2e-step2-note", SetNotes: true, Notes: "note body"}
	ndoc, ncode := buildNewItem("note", note, nil)
	if ncode != "" {
		t.Fatalf("buildNewItem note: %s", ncode)
	}
	nsaved, err := be.ItemCreate(ctx, ndoc)
	clear(ndoc)
	if err != nil {
		t.Fatalf("item create note: %v", err)
	}
	var createdNote struct {
		ID         string          `json:"id"`
		Type       int             `json:"type"`
		SecureNote json.RawMessage `json:"secureNote"`
	}
	badNote := json.Unmarshal(nsaved, &createdNote) != nil || createdNote.ID == "" || createdNote.Type != 2
	clear(nsaved)
	if badNote {
		t.Fatalf("create note reply missing id or type 2")
	}
	fmt.Printf("PASS  broker create: secure note created through rbw-ng (%s)\n", createdNote.ID)

	if _, err := be.ItemDelete(ctx, createdNote.ID); err != nil {
		t.Fatalf("item delete note: %v", err)
	}
	// rbw-ng `item get` reports a trashed item as not_found and leaves it out
	// of `item list`; the server-side deletedDate is proved by the web item in
	// write-tests.sh (TestSpinoBrokerDelete + register check-trash).
	if _, err := be.ItemGet(ctx, createdNote.ID); err == nil {
		t.Fatalf("trashed note is still readable")
	}
	list, err := be.run(ctx, nil, "item", "list", "--secrets")
	if err != nil {
		t.Fatalf("item list: %v", err)
	}
	stillListed := bytes.Contains(list, []byte(createdNote.ID))
	clear(list)
	if stillListed {
		t.Fatalf("trashed note is still in item list")
	}
	fmt.Printf("PASS  broker delete: note moved out of the active vault to the trash\n")
}

// TestSpinoBrokerDelete moves an item to the trash through the broker's real
// delete path. It only runs when PASSMAN_SPINO_RBW and PASSMAN_SPINO_ITEM are
// set; write-tests.sh then proves the trash view and deletedDate on the server.
func TestSpinoBrokerDelete(t *testing.T) {
	sh := os.Getenv("PASSMAN_SPINO_RBW")
	id := os.Getenv("PASSMAN_SPINO_ITEM")
	if sh == "" || id == "" {
		t.Skip("spino e2e: set PASSMAN_SPINO_RBW and PASSMAN_SPINO_ITEM")
	}
	ctx := context.Background()
	be := spinoRBW{sh: sh}
	if _, err := be.ItemDelete(ctx, id); err != nil {
		t.Fatalf("item delete: %v", err)
	}
	fmt.Printf("PASS  broker delete: item moved to the trash through rbw-ng\n")
}

// spinoBackend wraps spinoRBW so it can be the Broker's backend: the edit
// methods come from the guarded wrapper, and the browser-fill methods are
// stubs this create/delete adapter test never reaches.
type spinoBackend struct{ spinoRBW }

func (s spinoBackend) Matches(context.Context, string, string) ([]Item, error) {
	return nil, nil
}
func (s spinoBackend) Extract(context.Context, string, []string) (map[string]string, error) {
	return nil, nil
}
func (s spinoBackend) Ready(ctx context.Context) bool {
	_, err := s.run(ctx, nil, "unlocked")
	return err == nil
}

// TestSpinoBrokerAdapterCreateDelete drives the broker's real editAdapter
// ItemCreate and ItemDelete -- including the approval prompt, the create
// builder and the delete scope check -- against the disposable Vaultwarden.
// The otpauth URI keeps its 8-digit parameters, so `rbw item code` must return
// an 8-digit code. It only runs when PASSMAN_SPINO_RBW is set.
func TestSpinoBrokerAdapterCreateDelete(t *testing.T) {
	sh := os.Getenv("PASSMAN_SPINO_RBW")
	if sh == "" {
		t.Skip("spino e2e: set PASSMAN_SPINO_RBW")
	}
	ctx := context.Background()
	be := spinoBackend{spinoRBW{sh: sh}}
	d := &fakeDux{allow: true, pin: "123456"}
	pin := &testPIN{version: "v1", allow: true}
	logs := &logSink{}
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Attempts: &MemoryAttempts{}, Logf: logs.logf, Clipboard: &fakeClipboard{}}, be, pin, d)
	if err != nil {
		t.Fatalf("broker: %v", err)
	}
	a := &editAdapter{b: b}

	// Create a login through the adapter. The first approval asks for the PIN,
	// which fakeDux supplies like the in-process adapter tests do.
	if _, code := a.CreateOpen(ctx, "login"); code != "" {
		t.Fatalf("CreateOpen login: %s", code)
	}
	const otpauth = "otpauth://totp/Step2:adapter?secret=JBSWY3DPEHPK3PXP&digits=8&period=60&algorithm=SHA256"
	ch := EditChanges{
		SetName: true, Name: "adapter-e2e-login",
		SetUsername: true, Username: "adapter-user",
		Password: &EditPassword{Value: strp("Adapter-123!")},
		SetURIs:  true, URIs: []EditURI{{URI: "https://adapter.example.invalid", Match: intp(0)}},
		SetNotes: true, Notes: "adapter notes",
		TOTP: totpValue(otpauth),
	}
	row, code := a.ItemCreate(ctx, "login", ch)
	if code != "" {
		t.Fatalf("ItemCreate login: %s", code)
	}
	if row.ID == "" {
		t.Fatalf("ItemCreate returned an empty id")
	}
	fmt.Printf("PASS  broker adapter: item-create approved and written (%s)\n", row.ID)

	// The stored TOTP is the otpauth URI byte for byte, parameters kept.
	got, err := be.ItemGet(ctx, row.ID)
	if err != nil {
		t.Fatalf("item get: %v", err)
	}
	var check struct {
		Login struct {
			TOTP *string `json:"totp"`
		} `json:"login"`
	}
	badTOTP := json.Unmarshal(got, &check) != nil || check.Login.TOTP == nil || *check.Login.TOTP != otpauth
	clear(got)
	if badTOTP {
		t.Fatalf("stored TOTP is not the otpauth URI")
	}
	fmt.Printf("PASS  broker adapter: otpauth URI (digits=8) stored unchanged\n")

	coderaw, err := be.ItemCode(ctx, row.ID)
	if err != nil {
		t.Fatalf("item code: %v", err)
	}
	var cr struct {
		Code string `json:"code"`
	}
	eightOK := json.Unmarshal(coderaw, &cr) == nil && regexp.MustCompile(`^[0-9]{8}$`).MatchString(cr.Code)
	clear(coderaw)
	if !eightOK {
		t.Fatalf("rbw item code did not return an 8-digit code")
	}
	fmt.Printf("PASS  broker adapter: rbw item code returned an 8-digit code\n")

	// Delete the login through the adapter. The PIN was authorized by the create
	// approval, so this prompt needs no PIN; either way fakeDux approves.
	if code := a.ItemDelete(ctx, row.ID); code != "" {
		t.Fatalf("ItemDelete: %s", code)
	}
	if _, err := be.ItemGet(ctx, row.ID); err == nil {
		t.Fatalf("deleted item is still readable")
	}
	list, err := be.run(ctx, nil, "item", "list", "--secrets")
	if err != nil {
		t.Fatalf("item list: %v", err)
	}
	stillListed := bytes.Contains(list, []byte(row.ID))
	clear(list)
	if stillListed {
		t.Fatalf("deleted item is still in item list")
	}
	fmt.Printf("PASS  broker adapter: item-delete moved the item to the trash\n")
}
