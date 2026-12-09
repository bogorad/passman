package broker

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func totpValue(s string) *EditTOTP { return &EditTOTP{Value: &s} }

// itemWithTotp returns the synthetic login with a stored TOTP secret.
func itemWithTotp(id, secret string) string {
	doc := strings.Replace(syntheticItemJSON(id), `"totp":null`, `"totp":"`+secret+`"`, 1)
	return strings.Replace(doc, `"hasTotp":false`, `"hasTotp":true`, 1)
}

func TestEditSaveWritesTOTP(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	row, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{TOTP: totpValue("jbswy3dpehpk3pxp")})
	if code != "" {
		t.Fatalf("code %q", code)
	}
	if !row.HasTotp {
		t.Fatalf("row not marked hasTotp: %+v", row)
	}
	var top struct {
		Login struct {
			TOTP *string `json:"totp"`
		} `json:"login"`
	}
	if json.Unmarshal(r.be.lastApplied, &top) != nil || top.Login.TOTP == nil || *top.Login.TOTP != "JBSWY3DPEHPK3PXP" {
		t.Fatalf("totp not written: %s", r.be.lastApplied)
	}
	p := r.dux.lastPrompt()
	if p.Kind != "edit" || !p.PINRequired {
		t.Fatalf("prompt %+v", p)
	}
	if len(p.Changes) != 1 || p.Changes[0] != "TOTP secret" {
		t.Fatalf("prompt changes %+v", p.Changes)
	}
}

func TestEditSaveTOTPStripsSpaces(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	_, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{TOTP: totpValue("  jbsw y3dp ehpk 3pxp  ")})
	if code != "" {
		t.Fatalf("code %q", code)
	}
	var top struct {
		Login struct {
			TOTP *string `json:"totp"`
		} `json:"login"`
	}
	if json.Unmarshal(r.be.lastApplied, &top) != nil || top.Login.TOTP == nil || *top.Login.TOTP != "JBSWY3DPEHPK3PXP" {
		t.Fatalf("totp not cleaned: %s", r.be.lastApplied)
	}
}

func TestEditSaveTOTPAcceptsOtpAuthURI(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	uri := "otpauth://totp/Acme:me?secret=JBSWY3DPEHPK3PXP&issuer=Acme"
	_, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{TOTP: totpValue(" "+uri+"\n")})
	if code != "" {
		t.Fatalf("code %q", code)
	}
	var top struct {
		Login struct {
			TOTP *string `json:"totp"`
		} `json:"login"`
	}
	if json.Unmarshal(r.be.lastApplied, &top) != nil || top.Login.TOTP == nil || *top.Login.TOTP != uri {
		t.Fatalf("otpauth URI not kept byte-for-byte: %s", r.be.lastApplied)
	}
}

// TestEditSaveTOTPKeepsOtpAuthParameters proves an otpauth URI keeps every
// parameter (digits, period, algorithm) byte-for-byte, so a non-default code
// length survives.
func TestEditSaveTOTPKeepsOtpAuthParameters(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	uri := "otpauth://totp/Acme:me?secret=JBSWY3DPEHPK3PXP&digits=8&period=60&algorithm=SHA256"
	_, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{TOTP: totpValue(uri)})
	if code != "" {
		t.Fatalf("code %q", code)
	}
	var top struct {
		Login struct {
			TOTP *string `json:"totp"`
		} `json:"login"`
	}
	if json.Unmarshal(r.be.lastApplied, &top) != nil || top.Login.TOTP == nil || *top.Login.TOTP != uri {
		t.Fatalf("otpauth parameters lost: %s", r.be.lastApplied)
	}
}

// TestCreateTOTPAcceptsSteamAndOtpAuth proves a steam:// secret and an otpauth
// URI are accepted unchanged on the create path, and a bad one is refused.
func TestCreateTOTPAcceptsSteamAndOtpAuth(t *testing.T) {
	uri := "otpauth://totp/Acme:me?secret=JBSWY3DPEHPK3PXP&digits=8&period=60&algorithm=SHA256"
	steam := "steam://JBSWY3DPEHPK3PXP"
	for _, secret := range []string{uri, steam} {
		r := newEditRig(t)
		if _, code := r.a.CreateOpen(context.Background(), "login"); code != "" {
			t.Fatalf("open code %q", code)
		}
		if _, code := r.a.ItemCreate(context.Background(), "login", EditChanges{SetName: true, Name: "N", TOTP: totpValue(secret)}); code != "" {
			t.Fatalf("secret %q code %q", secret, code)
		}
		var top struct {
			Login struct {
				TOTP *string `json:"totp"`
			} `json:"login"`
		}
		if json.Unmarshal(r.be.lastCreated, &top) != nil || top.Login.TOTP == nil || *top.Login.TOTP != secret {
			t.Fatalf("secret %q not kept unchanged: %s", secret, r.be.lastCreated)
		}
	}
	// A bad otpauth parameter is refused.
	bad := []string{
		"otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=7",
		"otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&period=0",
		"otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&algorithm=MD5",
		"otpauth://totp/x?secret=notbase32!!",
		"steam://notbase32!!",
	}
	for _, secret := range bad {
		r := newEditRig(t)
		if _, code := r.a.CreateOpen(context.Background(), "login"); code != "" {
			t.Fatalf("open code %q", code)
		}
		if _, code := r.a.ItemCreate(context.Background(), "login", EditChanges{SetName: true, Name: "N", TOTP: totpValue(secret)}); code != "invalid-request" {
			t.Fatalf("secret %q: code %q want invalid-request", secret, code)
		}
	}
}

func TestEditSaveTOTPRejectsInvalid(t *testing.T) {
	bad := []string{"", "JBSWY3DP", "not base32!!", "ABC123", "otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP"}
	for _, secret := range bad {
		r := newEditRig(t)
		r.open(t)
		_, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{TOTP: totpValue(secret)})
		if code != "invalid-request" {
			t.Fatalf("secret %q: code %q", secret, code)
		}
		if r.be.itemCount() != 0 {
			t.Fatalf("secret %q: wrote after validation failure", secret)
		}
	}
}

func TestEditSaveTOTPRejectedForNote(t *testing.T) {
	r := newEditRig(t)
	note := `{"id":"` + r.id + `","type":2,"name":"N","revisionDate":"2024-01-01T00:00:00.000Z","reprompt":0,"notes":"body","folderId":null,"fields":[]}`
	r.be.setItem(r.id, note)
	r.open(t)
	_, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{TOTP: totpValue("JBSWY3DPEHPK3PXP")})
	if code != "invalid-request" {
		t.Fatalf("code %q", code)
	}
}

func TestEditSaveTOTPClear(t *testing.T) {
	r := newEditRig(t)
	r.be.setItem(r.id, itemWithTotp(r.id, "JBSWY3DPEHPK3PXP"))
	form := r.open(t)
	if !form.HasTotp {
		t.Fatalf("form did not report hasTotp: %+v", form)
	}
	row, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{TOTP: &EditTOTP{Clear: true}})
	if code != "" {
		t.Fatalf("code %q", code)
	}
	if row.HasTotp {
		t.Fatalf("row still hasTotp: %+v", row)
	}
	var top struct {
		Login struct {
			TOTP json.RawMessage `json:"totp"`
		} `json:"login"`
	}
	if json.Unmarshal(r.be.lastApplied, &top) != nil || !jsonIsNull(top.Login.TOTP) {
		t.Fatalf("totp not cleared: %s", r.be.lastApplied)
	}
	if p := r.dux.lastPrompt(); len(p.Changes) != 1 || p.Changes[0] != "TOTP secret" {
		t.Fatalf("clear prompt %+v", p)
	}
}

func TestEditSaveTOTPClearIsNoopWhenUnset(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	_, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{TOTP: &EditTOTP{Clear: true}})
	if code != "nothing-changed" {
		t.Fatalf("code %q", code)
	}
	if r.be.itemCount() != 0 {
		t.Fatal("wrote a no-op clear")
	}
}

func TestCreateLoginAndNote(t *testing.T) {
	t.Run("login", func(t *testing.T) {
		r := newEditRig(t)
		form, code := r.a.CreateOpen(context.Background(), "login")
		if code != "" || form.Type != "login" || form.ItemID != "" || len(form.URIs) != 0 || len(form.Fields) != 0 {
			t.Fatalf("create-open form %+v code %q", form, code)
		}
		ch := EditChanges{
			SetName: true, Name: "New Login",
			SetUsername: true, Username: "alice",
			Password: &EditPassword{Value: strp("s3cret-pw")},
			SetURIs:  true, URIs: []EditURI{{URI: "https://example.com/login", Match: intp(2)}},
			SetNotes: true, Notes: "hello",
			TOTP: totpValue("jbswy3dpehpk3pxp"),
		}
		row, code := r.a.ItemCreate(context.Background(), "login", ch)
		if code != "" {
			t.Fatalf("item-create code %q", code)
		}
		if r.be.createCalls != 1 {
			t.Fatalf("createCalls %d", r.be.createCalls)
		}
		if row.ID == "" || row.Name != "New Login" || !row.HasTotp {
			t.Fatalf("row %+v", row)
		}
		var top struct {
			Type   int    `json:"type"`
			Name   string `json:"name"`
			Notes  string `json:"notes"`
			Login  *struct {
				Username *string `json:"username"`
				Password *string `json:"password"`
				TOTP     *string `json:"totp"`
				URIs     []struct {
					URI   string `json:"uri"`
					Match *int   `json:"match"`
				} `json:"uris"`
			} `json:"login"`
			SecureNote json.RawMessage `json:"secureNote"`
		}
		if json.Unmarshal(r.be.lastCreated, &top) != nil {
			t.Fatalf("bad created json %s", r.be.lastCreated)
		}
		if top.Type != 1 || top.Name != "New Login" || top.Notes != "hello" {
			t.Fatalf("created header %+v", top)
		}
		if top.SecureNote != nil {
			t.Fatalf("login carried a secureNote: %s", r.be.lastCreated)
		}
		if top.Login == nil || top.Login.Username == nil || *top.Login.Username != "alice" ||
			top.Login.Password == nil || *top.Login.Password != "s3cret-pw" ||
			top.Login.TOTP == nil || *top.Login.TOTP != "JBSWY3DPEHPK3PXP" {
			t.Fatalf("login %+v", top.Login)
		}
		if len(top.Login.URIs) != 1 || top.Login.URIs[0].URI != "https://example.com/login" ||
			top.Login.URIs[0].Match == nil || *top.Login.URIs[0].Match != 2 {
			t.Fatalf("uris %+v", top.Login.URIs)
		}
		p := r.dux.lastPrompt()
		if p.Kind != "create" || !strings.Contains(strings.Join(p.Changes, ","), "TOTP secret") {
			t.Fatalf("prompt %+v", p)
		}
		// The create session closed; a second write is refused.
		if _, code := r.a.ItemCreate(context.Background(), "login", ch); code != "invalid-request" {
			t.Fatalf("reused session code %q", code)
		}
	})

	t.Run("note", func(t *testing.T) {
		r := newEditRig(t)
		if _, code := r.a.CreateOpen(context.Background(), "note"); code != "" {
			t.Fatalf("create-open code %q", code)
		}
		ch := EditChanges{SetName: true, Name: "My Note", SetNotes: true, Notes: "body text"}
		row, code := r.a.ItemCreate(context.Background(), "note", ch)
		if code != "" {
			t.Fatalf("item-create code %q", code)
		}
		if row.Name != "My Note" || row.HasTotp {
			t.Fatalf("row %+v", row)
		}
		var top struct {
			Type       int             `json:"type"`
			Name       string          `json:"name"`
			Notes      string          `json:"notes"`
			Login      json.RawMessage `json:"login"`
			SecureNote *struct {
				Type int `json:"type"`
			} `json:"secureNote"`
		}
		if json.Unmarshal(r.be.lastCreated, &top) != nil {
			t.Fatalf("bad created json %s", r.be.lastCreated)
		}
		if top.Type != 2 || top.Name != "My Note" || top.Notes != "body text" {
			t.Fatalf("note header %+v", top)
		}
		if top.Login != nil {
			t.Fatalf("note carried a login: %s", r.be.lastCreated)
		}
		if top.SecureNote == nil || top.SecureNote.Type != 0 {
			t.Fatalf("missing secureNote marker: %s", r.be.lastCreated)
		}
	})
}

func TestCreateRequiresName(t *testing.T) {
	r := newEditRig(t)
	if _, code := r.a.CreateOpen(context.Background(), "login"); code != "" {
		t.Fatalf("open code %q", code)
	}
	if _, code := r.a.ItemCreate(context.Background(), "login", EditChanges{SetUsername: true, Username: "a"}); code != "invalid-request" {
		t.Fatalf("no-name code %q", code)
	}
	if _, code := r.a.ItemCreate(context.Background(), "login", EditChanges{SetName: true, Name: ""}); code != "invalid-request" {
		t.Fatalf("empty-name code %q", code)
	}
	if r.be.createCalls != 0 {
		t.Fatal("created an item without a name")
	}
}

func TestCreateOpenRejectsBadType(t *testing.T) {
	r := newEditRig(t)
	if _, code := r.a.CreateOpen(context.Background(), "card"); code != "invalid-request" {
		t.Fatalf("code %q", code)
	}
	// ItemCreate without a create session is refused.
	if _, code := r.a.ItemCreate(context.Background(), "login", EditChanges{SetName: true, Name: "x"}); code != "invalid-request" {
		t.Fatalf("no-session code %q", code)
	}
}

// A new item has nothing to clear: validateCreate refuses a totp.clear and
// createLabels never lists one as a TOTP secret change.
func TestCreateRefusesTOTPClear(t *testing.T) {
	r := newEditRig(t)
	if _, code := r.a.CreateOpen(context.Background(), "login"); code != "" {
		t.Fatalf("open code %q", code)
	}
	ch := EditChanges{SetName: true, Name: "N", TOTP: &EditTOTP{Clear: true}}
	if _, code := r.a.ItemCreate(context.Background(), "login", ch); code != "invalid-request" {
		t.Fatalf("create with totp.clear code %q", code)
	}
	if r.be.createCalls != 0 {
		t.Fatal("created an item with a totp.clear")
	}
	for _, label := range createLabels(ch) {
		if label == "TOTP secret" {
			t.Fatalf("createLabels listed a clear as a TOTP secret change: %v", createLabels(ch))
		}
	}
}

func TestItemDeleteMovesToTrash(t *testing.T) {
	r := newEditRig(t)
	if code := r.a.ItemDelete(context.Background(), r.id); code != "" {
		t.Fatalf("delete code %q", code)
	}
	if r.be.deleteCalls != 1 || r.be.lastDeleted != r.id {
		t.Fatalf("deleteCalls %d last %q", r.be.deleteCalls, r.be.lastDeleted)
	}
	p := r.dux.lastPrompt()
	if p.Kind != "delete" || !p.PINRequired || len(p.Changes) != 0 {
		t.Fatalf("prompt %+v", p)
	}
}

func TestItemDeleteRepromptRefused(t *testing.T) {
	r := newEditRig(t)
	r.be.setItem(r.id, strings.Replace(syntheticItemJSON(r.id), `"reprompt":0`, `"reprompt":1`, 1))
	if code := r.a.ItemDelete(context.Background(), r.id); code != "reprompt-required" {
		t.Fatalf("code %q", code)
	}
	if r.be.deleteCalls != 0 {
		t.Fatal("deleted a reprompt item")
	}
}

func TestItemDeleteRejectsUnknown(t *testing.T) {
	r := newEditRig(t)
	if code := r.a.ItemDelete(context.Background(), "not-an-id"); code != "invalid-request" {
		t.Fatalf("code %q", code)
	}
	unknown := "11111111-1111-4111-8111-111111111111"
	if code := r.a.ItemDelete(context.Background(), unknown); code != "item-not-found" {
		t.Fatalf("unknown code %q", code)
	}
}

func TestCreateAndDeleteApproveWithoutPINWhenAuthorized(t *testing.T) {
	r := newEditRig(t)
	r.b.mu.Lock()
	r.b.pinAuthorized = true
	r.b.pinVersion = "v1"
	r.b.mu.Unlock()

	if _, code := r.a.CreateOpen(context.Background(), "login"); code != "" {
		t.Fatalf("open code %q", code)
	}
	if _, code := r.a.ItemCreate(context.Background(), "login", EditChanges{SetName: true, Name: "N"}); code != "" {
		t.Fatalf("create code %q", code)
	}
	if p := r.dux.lastPrompt(); p.Kind != "create" || p.PINRequired {
		t.Fatalf("create prompt %+v", p)
	}

	if code := r.a.ItemDelete(context.Background(), r.id); code != "" {
		t.Fatalf("delete code %q", code)
	}
	if p := r.dux.lastPrompt(); p.Kind != "delete" || p.PINRequired {
		t.Fatalf("delete prompt %+v", p)
	}
}

func TestCreateAndDeleteDenied(t *testing.T) {
	r := newEditRig(t)
	r.b.mu.Lock()
	r.b.pinAuthorized = true
	r.b.pinVersion = "v1"
	r.b.mu.Unlock()
	r.dux.allow = false

	if _, code := r.a.CreateOpen(context.Background(), "login"); code != "" {
		t.Fatalf("open code %q", code)
	}
	if _, code := r.a.ItemCreate(context.Background(), "login", EditChanges{SetName: true, Name: "N"}); code != "denied" {
		t.Fatalf("create deny code %q", code)
	}
	if r.be.createCalls != 0 {
		t.Fatal("created after denial")
	}
	if code := r.a.ItemDelete(context.Background(), r.id); code != "denied" {
		t.Fatalf("delete deny code %q", code)
	}
	if r.be.deleteCalls != 0 {
		t.Fatal("deleted after denial")
	}
}

// TestTOTPSecretNeverLoggedOrInPrompt proves the secret never reaches the log
// sink or the approval prompt (which is the wire message to Dux).
func TestTOTPSecretNeverLoggedOrInPrompt(t *testing.T) {
	const secret = "MFRGGZDFMZTWQ2LKNNWG23TP"
	r := newEditRig(t)
	r.open(t)
	_, code := r.a.EditSave(context.Background(), r.id, r.rev, EditChanges{TOTP: totpValue(secret)})
	if code != "" {
		t.Fatalf("code %q", code)
	}
	for _, line := range r.logs.all() {
		if strings.Contains(line, secret) {
			t.Fatalf("secret in log: %q", line)
		}
	}
	if p := r.dux.lastPrompt(); strings.Contains(strings.Join(p.Changes, " "), secret) {
		t.Fatalf("secret in prompt: %+v", p)
	}
	// The create path is the same: the label is "TOTP secret", not the value.
	r2 := newEditRig(t)
	if _, code := r2.a.CreateOpen(context.Background(), "login"); code != "" {
		t.Fatalf("open code %q", code)
	}
	if _, code := r2.a.ItemCreate(context.Background(), "login", EditChanges{SetName: true, Name: "N", TOTP: totpValue(secret)}); code != "" {
		t.Fatalf("create code %q", code)
	}
	for _, line := range r2.logs.all() {
		if strings.Contains(line, secret) {
			t.Fatalf("secret in log: %q", line)
		}
	}
	if p := r2.dux.lastPrompt(); strings.Contains(strings.Join(p.Changes, " "), secret) {
		t.Fatalf("secret in create prompt: %+v", p)
	}
}

// TestRBWItemCreateDeleteUseStdinAndFreeArgv proves create and delete keep the
// payload on stdin and out of argv.
func TestRBWItemCreateDeleteUseStdinAndFreeArgv(t *testing.T) {
	r, command := rbwBackend(t)
	setRBWUnlocked(t, command, true)
	ctx := context.Background()
	const secret = "JBSWY3DPEHPK3PXP"
	doc := `{"type":1,"name":"New","notes":null,"folderId":null,"fields":[],"login":{"username":"u","password":"p","totp":"` + secret + `","uris":[]}}`
	out, err := r.ItemCreate(ctx, []byte(doc))
	if err != nil {
		t.Fatalf("ItemCreate: %v", err)
	}
	var created struct {
		ID           string `json:"id"`
		RevisionDate string `json:"revisionDate"`
	}
	if json.Unmarshal(out, &created) != nil || created.ID == "" {
		t.Fatalf("create reply %s", out)
	}
	clear(out)
	if _, err := r.ItemDelete(ctx, created.ID); err != nil {
		t.Fatalf("ItemDelete: %v", err)
	}
	for _, args := range recordedCalls(t, command) {
		joined := strings.Join(args, " ")
		if strings.Contains(joined, secret) || strings.Contains(joined, "new-typed") || strings.Contains(joined, `"password"`) {
			t.Fatalf("payload in argv: %q", joined)
		}
	}
	if _, err := r.ItemGet(ctx, created.ID); err == nil {
		t.Fatal("deleted item still readable")
	}
}

func TestCommandItemCreateDeleteRoundTrip(t *testing.T) {
	r, command := rbwBackend(t)
	setRBWUnlocked(t, command, true)
	ctx := context.Background()
	note := `{"type":2,"secureNote":{"type":0},"name":"Trash me","notes":"b","folderId":null,"fields":[]}`
	out, err := r.ItemCreate(ctx, []byte(note))
	if err != nil {
		t.Fatalf("ItemCreate: %v", err)
	}
	var created struct {
		ID string `json:"id"`
	}
	if json.Unmarshal(out, &created) != nil || created.ID == "" {
		t.Fatalf("reply %s", out)
	}
	clear(out)
	if !rbwID.MatchString(created.ID) {
		t.Fatalf("bad new id %q", created.ID)
	}
	// The new item is readable until it is deleted.
	if _, err := r.ItemGet(ctx, created.ID); err != nil {
		t.Fatalf("created item not readable: %v", err)
	}
	if _, err := r.ItemDelete(ctx, created.ID); err != nil {
		t.Fatalf("ItemDelete: %v", err)
	}
	if _, err := r.ItemGet(ctx, created.ID); err == nil {
		t.Fatal("item readable after delete")
	}
}

// TestCreateAndDeleteUpdateExplorerSession proves a created item joins the open
// explorer session (so its details and code load) and a deleted item leaves it.
func TestCreateAndDeleteUpdateExplorerSession(t *testing.T) {
	r := newEditRig(t)
	r.b.explorer = &explorerAdapter{b: r.b, session: map[string]string{}}
	if _, code := r.a.CreateOpen(context.Background(), "login"); code != "" {
		t.Fatalf("open code %q", code)
	}
	row, code := r.a.ItemCreate(context.Background(), "login", EditChanges{SetName: true, Name: "N"})
	if code != "" {
		t.Fatalf("create code %q", code)
	}
	if typ, ok := r.b.explorer.itemType(row.ID); !ok || typ != "login" {
		t.Fatalf("created item missing from session: %q %v", typ, ok)
	}
	if code := r.a.ItemDelete(context.Background(), row.ID); code != "" {
		t.Fatalf("delete code %q", code)
	}
	if _, ok := r.b.explorer.itemType(row.ID); ok {
		t.Fatal("deleted item still in session")
	}
}

// TestCreateLocalStateNoDuplicate proves a local_state create is a success with
// a warning: the create session is dropped and the index refreshed, so a second
// ItemCreate cannot create a second item.
func TestCreateLocalStateNoDuplicate(t *testing.T) {
	r := newEditRig(t)
	r.be.mu.Lock()
	r.be.createErr = &CommandError{Code: "local_state"}
	r.be.mu.Unlock()
	if _, code := r.a.CreateOpen(context.Background(), "login"); code != "" {
		t.Fatalf("open code %q", code)
	}
	ch := EditChanges{SetName: true, Name: "Dup"}
	if _, code := r.a.ItemCreate(context.Background(), "login", ch); code != "saved-with-warning" {
		t.Fatalf("create code %q want saved-with-warning", code)
	}
	if r.be.createCalls != 1 {
		t.Fatalf("createCalls %d, the write was retried", r.be.createCalls)
	}
	if r.be.refreshed == 0 {
		t.Fatal("index was not refreshed after a local_state create")
	}
	// The create session is gone: a second save is refused, never a duplicate.
	if _, code := r.a.ItemCreate(context.Background(), "login", ch); code != "invalid-request" {
		t.Fatalf("second create code %q want invalid-request", code)
	}
	if r.be.createCalls != 1 {
		t.Fatalf("a second item was written: %d", r.be.createCalls)
	}
}

// TestCreateWithoutRowWarns proves a create whose reply has no usable row is a
// success with a warning, never an empty-ID row.
func TestCreateWithoutRowWarns(t *testing.T) {
	r := newEditRig(t)
	r.be.mu.Lock()
	r.be.createReply = []byte(`{"id":"","type":1}`) // no name: buildRow fails
	r.be.mu.Unlock()
	r.b.explorer = &explorerAdapter{b: r.b, session: map[string]string{}}
	if _, code := r.a.CreateOpen(context.Background(), "login"); code != "" {
		t.Fatalf("open code %q", code)
	}
	row, code := r.a.ItemCreate(context.Background(), "login", EditChanges{SetName: true, Name: "NoRow"})
	if code != "created-no-row" {
		t.Fatalf("create code %q want created-no-row", code)
	}
	if row.ID != "" {
		t.Fatalf("returned an empty-ID row would be pushed: %+v", row)
	}
	if len(r.b.explorer.session) != 0 {
		t.Fatalf("an empty-ID row joined the session: %+v", r.b.explorer.session)
	}
}

// TestDeleteLocalStateWarns proves a local_state delete is a success with a
// warning: the index refreshes and the row leaves the explorer session.
func TestDeleteLocalStateWarns(t *testing.T) {
	r := newEditRig(t)
	r.be.mu.Lock()
	r.be.deleteErr = &CommandError{Code: "local_state"}
	r.be.mu.Unlock()
	r.b.explorer = &explorerAdapter{b: r.b, session: map[string]string{r.id: "login"}}
	if code := r.a.ItemDelete(context.Background(), r.id); code != "deleted-with-warning" {
		t.Fatalf("delete code %q want deleted-with-warning", code)
	}
	if r.be.deleteCalls != 1 {
		t.Fatalf("deleteCalls %d", r.be.deleteCalls)
	}
	if r.be.refreshed == 0 {
		t.Fatal("index was not refreshed after a local_state delete")
	}
	if _, ok := r.b.explorer.itemType(r.id); ok {
		t.Fatal("deleted item stayed in the explorer session")
	}
}

// TestDeleteRefusesOtherTypes proves only Login and Secure Note can be deleted.
func TestDeleteRefusesOtherTypes(t *testing.T) {
	r := newEditRig(t)
	card := strings.Replace(syntheticItemJSON(r.id), `"type":1}`, `"type":3}`, 1)
	r.be.setItem(r.id, card)
	if code := r.a.ItemDelete(context.Background(), r.id); code != "invalid-request" {
		t.Fatalf("card delete code %q want invalid-request", code)
	}
	if r.be.deleteCalls != 0 {
		t.Fatal("deleted a non Login/Note item")
	}
}

// TestDeleteDropsOpenEditSession proves a delete drops an open edit of the item.
func TestDeleteDropsOpenEditSession(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	if r.a.sess == nil {
		t.Fatal("no edit session after open")
	}
	if code := r.a.ItemDelete(context.Background(), r.id); code != "" {
		t.Fatalf("delete code %q", code)
	}
	r.a.mu.Lock()
	gone := r.a.sess == nil
	r.a.mu.Unlock()
	if !gone {
		t.Fatal("an open edit session survived the delete of its item")
	}
}

// TestEditSummaryWithoutSecretValues proves the summary path carries marker
// changes (no secret value) and still reports the changed parts.
func TestEditSummaryWithoutSecretValues(t *testing.T) {
	r := newEditRig(t)
	r.open(t)
	labels, code := r.a.EditSummary(r.id, EditChanges{
		Password: &EditPassword{Set: true},
		TOTP:     &EditTOTP{Set: true},
	})
	if code != "" {
		t.Fatalf("summary code %q", code)
	}
	joined := strings.Join(labels, ",")
	if !strings.Contains(joined, "password") || !strings.Contains(joined, "TOTP secret") {
		t.Fatalf("labels %v", labels)
	}
	if r.be.itemCount() != 0 {
		t.Fatal("a summary wrote to the vault")
	}
}

// TestTenKiBNoteSummaryAndSave proves a 10 KiB note gets a summary and saves on
// both the create and edit paths.
func TestTenKiBNoteSummaryAndSave(t *testing.T) {
	note := strings.Repeat("n", 10*1024)

	t.Run("create", func(t *testing.T) {
		r := newEditRig(t)
		if _, code := r.a.CreateOpen(context.Background(), "note"); code != "" {
			t.Fatalf("open code %q", code)
		}
		ch := EditChanges{SetName: true, Name: "Big", SetNotes: true, Notes: note}
		labels, code := r.a.CreateSummary("note", ch)
		if code != "" || !strings.Contains(strings.Join(labels, ","), "notes") {
			t.Fatalf("create summary %v code %q", labels, code)
		}
		if _, code := r.a.ItemCreate(context.Background(), "note", ch); code != "" {
			t.Fatalf("create code %q", code)
		}
	})

	t.Run("edit", func(t *testing.T) {
		r := newEditRig(t)
		noteDoc := `{"id":"` + r.id + `","type":2,"name":"N","revisionDate":"2024-01-01T00:00:00.000Z","reprompt":0,"notes":"body","folderId":null,"fields":[]}`
		r.be.setItem(r.id, noteDoc)
		r.open(t)
		ch := EditChanges{SetNotes: true, Notes: note}
		labels, code := r.a.EditSummary(r.id, ch)
		if code != "" || !strings.Contains(strings.Join(labels, ","), "notes") {
			t.Fatalf("edit summary %v code %q", labels, code)
		}
		if _, code := r.a.EditSave(context.Background(), r.id, r.rev, ch); code != "" {
			t.Fatalf("save code %q", code)
		}
	})
}

// TestSummaryParseRejectsSecretInWrite proves the marker is accepted only for
// edit-summary, never for a real edit-save or item-create.
func TestSummaryParseRejectsSecretInWrite(t *testing.T) {
	save := fmt.Sprintf(`{"version":%q,"type":"edit-save","id":%q,"itemId":%q,"revisionDate":"r1","changes":{"password":{"set":true}}}`, duxVersion, exID1, syntheticItemID)
	if _, ok := parseDuxEditRequest([]byte(save)); ok {
		t.Fatal("edit-save accepted a password set-marker")
	}
	create := fmt.Sprintf(`{"version":%q,"type":"item-create","id":%q,"itemType":"login","changes":{"totp":{"set":true}}}`, duxVersion, exID1)
	if _, ok := parseDuxEditRequest([]byte(create)); ok {
		t.Fatal("item-create accepted a totp set-marker")
	}
	summary := fmt.Sprintf(`{"version":%q,"type":"edit-summary","id":%q,"itemId":%q,"changes":{"password":{"set":true},"totp":{"set":true}}}`, duxVersion, exID1, syntheticItemID)
	req, ok := parseDuxEditRequest([]byte(summary))
	if !ok || !req.changes.Password.Set || !req.changes.TOTP.Set || req.changes.Password.Value != nil || req.changes.TOTP.Value != nil {
		t.Fatalf("summary marker not parsed: ok=%v %+v", ok, req.changes)
	}
}

// TestDuxEditSummaryBigNoSecretsKeepsConnection proves a large edit-summary line
// with marker secrets gets a reply and leaves the connection up.
func TestDuxEditSummaryBigNoSecretsKeepsConnection(t *testing.T) {
	h := newDuxHarness(t)
	fe := &fakeEditor{}
	h.d.SetEditor(fe)
	c := h.connect()
	big := strings.Repeat("a", 10*1024)
	line := fmt.Sprintf(`{"version":%q,"type":"edit-summary","id":%q,"itemId":%q,"changes":{"notes":%q,"password":{"set":true},"totp":{"set":true}}}`, duxVersion, exID1, syntheticItemID, big)
	c.send(line)
	if m := c.read(); m["type"] != "edit-summary" {
		t.Fatalf("big edit-summary reply %v", m)
	}
	fe.mu.Lock()
	ch := fe.lastChange
	fe.mu.Unlock()
	if !ch.Password.Set || ch.Password.Value != nil || !ch.TOTP.Set || ch.TOTP.Value != nil {
		t.Fatalf("summary carried a secret value: %+v", ch)
	}
	if len(ch.Notes) != len(big) {
		t.Fatalf("notes length %d want %d", len(ch.Notes), len(big))
	}
	// The connection is still usable.
	c.send(fmt.Sprintf(`{"version":%q,"type":"edit-summary","id":%q,"itemId":%q,"changes":{"name":"Renamed"}}`, duxVersion, exID1, syntheticItemID))
	if m := c.read(); m["type"] != "edit-summary" {
		t.Fatalf("second edit-summary after a big line %v", m)
	}
}
