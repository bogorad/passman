package broker

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"strings"
	"testing"
)

// ---- index flag -----------------------------------------------------------

// withCacheTOTP gives the listed items an encrypted totp string in the cache
// file. The fake ciphertext must never reach the index.
const fakeTOTPCipher = "2.TOTPCIPHERTEXT|iv|mac"

func withCacheTOTP(t *testing.T, r *RBWBackend, ids ...string) {
	t.Helper()
	data, err := os.ReadFile(r.CachePath)
	if err != nil {
		t.Fatal(err)
	}
	cache := string(data)
	for _, id := range ids {
		head := `{"id":"` + id + `","name":"2.enc","data":{"Login":{"username":"2.enc","password":"2.enc","totp":null`
		if !strings.Contains(cache, head) {
			t.Fatal("cache entry not found")
		}
		cache = strings.Replace(cache, head, strings.TrimSuffix(head, "null")+`"`+fakeTOTPCipher+`"`, 1)
	}
	if err := os.WriteFile(r.CachePath, []byte(cache), 0600); err != nil {
		t.Fatal(err)
	}
}

func totpFlags(t *testing.T, r *RBWBackend, frame string) map[string]bool {
	t.Helper()
	origin := frame[:strings.Index(frame[8:]+"/", "/")+8]
	items, err := r.Matches(context.Background(), origin, frame)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]bool{}
	for _, item := range items {
		out[item.ID] = item.HasTOTP
	}
	return out
}

func TestIndexTOTPFlagFromCache(t *testing.T) {
	r, command := indexRBW(t, []string{listEntry(1, "with", "https://paypal.com/"), listEntry(2, "without", "https://paypal.com/")}, nil)
	withCacheTOTP(t, r, idN(1))
	got := totpFlags(t, r, "https://paypal.com/")
	if !reflect.DeepEqual(got, map[string]bool{idN(1): true, idN(2): false}) {
		t.Fatal(got)
	}
	if countCalls(t, command, "get") != 0 {
		t.Fatal("source B used rbw get")
	}
	r.imu.Lock()
	dump := strings.Join([]string{}, "")
	for _, item := range r.index.items {
		encoded, _ := json.Marshal(item)
		dump += string(encoded)
	}
	r.imu.Unlock()
	if strings.Contains(dump, "TOTPCIPHERTEXT") || strings.Contains(dump, "iv|mac") {
		t.Fatal("index holds the encrypted totp value:", dump)
	}
	if !strings.Contains(dump, `"hasTotp":true`) {
		t.Fatal("flag missing:", dump)
	}
}

func TestIndexTOTPOtherJSONTypeFallsBackToGet(t *testing.T) {
	r, command := indexRBW(t, []string{listEntry(1, "a", "https://paypal.com/")}, nil)
	data, _ := os.ReadFile(r.CachePath)
	if err := os.WriteFile(r.CachePath, []byte(strings.Replace(string(data), `"totp":null`, `"totp":{"x":1}`, 1)), 0600); err != nil {
		t.Fatal(err)
	}
	writeGet(t, command, idN(1), getDoc("f", [2]string{"https://paypal.com/", "0"}))
	if got := totpFlags(t, r, "https://paypal.com/"); !reflect.DeepEqual(got, map[string]bool{idN(1): true}) {
		t.Fatal(got)
	}
	if countCalls(t, command, "get") != 1 {
		t.Fatal("no fallback to rbw get")
	}
}

func TestIndexTOTPFlagFromGet(t *testing.T) {
	entries := []string{listEntry(1, "with", "https://paypal.com/"), listEntry(2, "null", "https://paypal.com/"), listEntry(3, "missing", "https://paypal.com/")}
	r, command := indexRBW(t, entries, nil)
	if err := os.WriteFile(r.CachePath, []byte("not a cache"), 0600); err != nil {
		t.Fatal(err)
	}
	writeGet(t, command, idN(1), getDoc("f", [2]string{"https://paypal.com/", "0"}))
	writeGet(t, command, idN(2), strings.Replace(getDoc("f", [2]string{"https://paypal.com/", "0"}), `"totp":"SECRET-TOTP"`, `"totp":null`, 1))
	writeGet(t, command, idN(3), strings.Replace(getDoc("f", [2]string{"https://paypal.com/", "0"}), `"totp":"SECRET-TOTP",`, ``, 1))
	got := totpFlags(t, r, "https://paypal.com/")
	if !reflect.DeepEqual(got, map[string]bool{idN(1): true, idN(2): false, idN(3): false}) {
		t.Fatal(got)
	}
	r.imu.Lock()
	dump := ""
	for _, item := range r.index.items {
		encoded, _ := json.Marshal(item)
		dump += string(encoded)
	}
	r.imu.Unlock()
	if strings.Contains(dump, "SECRET") {
		t.Fatal("index holds a secret:", dump)
	}
}

// ---- rbw code -------------------------------------------------------------

func codeBackend(t *testing.T, output string) (*RBWBackend, Command) {
	t.Helper()
	r, command := rbwBackend(t)
	setRBWUnlocked(t, command, true)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_CODE="+output)
	return r, r.Command
}

func TestRBWCodeRunsCodeDashDashID(t *testing.T) {
	r, command := codeBackend(t, "123456\n")
	code, err := r.Code(context.Background(), syntheticItemID)
	if err != nil || string(code) != "123456" {
		t.Fatal(string(code), err)
	}
	last := recordedCalls(t, command)
	if got := last[len(last)-1]; !reflect.DeepEqual(got, []string{"code", "--", syntheticItemID}) {
		t.Fatal("rbw call", got)
	}
	if _, err := r.Code(context.Background(), "a name"); err == nil {
		t.Fatal("non-ID accepted")
	}
}

func TestRBWCodeValidatesOutput(t *testing.T) {
	good := map[string]string{"123456\n": "123456", "1234567890\n": "1234567890", "00000012\n": "00000012", "654321": "654321"}
	for out, want := range good {
		r, _ := codeBackend(t, out)
		code, err := r.Code(context.Background(), syntheticItemID)
		if err != nil || string(code) != want {
			t.Fatalf("%q: %q %v", out, code, err)
		}
	}
	for _, out := range []string{"", "\n", "12345\n", "12345678901\n", "12a456\n", "123 456\n", "123456\n\n", " 123456\n", "123456 \n", "+23456\n", "１２３４５６\n", "123456\r\n"} {
		r, _ := codeBackend(t, out)
		if code, err := r.Code(context.Background(), syntheticItemID); err == nil {
			t.Fatalf("%q accepted as %q", out, code)
		}
	}
}

func TestRBWCodeFailureAndLocked(t *testing.T) {
	r, command := codeBackend(t, "123456\n")
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_CODE_FAIL=1")
	if _, err := r.Code(context.Background(), syntheticItemID); err == nil {
		t.Fatal("failed rbw code accepted")
	}
	r2, command2 := codeBackend(t, "123456\n")
	setRBWUnlocked(t, command2, false)
	if _, err := r2.Code(context.Background(), syntheticItemID); err == nil {
		t.Fatal("locked rbw gave a code")
	}
	_ = command
}

// ---- wire -----------------------------------------------------------------

func filledJSON(extra string) []byte {
	return []byte(`{"version":"passsman/4","type":"native-filled","requestId":"r","grantId":"g"` + extra + `}`)
}

func TestNativeFilledWireDecode(t *testing.T) {
	good := []string{
		`,"status":"filled","completedHandles":["username","password"]`,
		`,"status":"partial","completedHandles":["password"]`,
		`,"status":"cancelled","completedHandles":[]`,
		`,"status":"abstained","completedHandles":[]`,
		`,"status":"cancelled"`,
	}
	for _, extra := range good {
		if _, err := decodeRequest(filledJSON(extra), true); err != nil {
			t.Fatalf("%s: %v", extra, err)
		}
	}
	bad := []string{
		``,
		`,"status":"filled"`,
		`,"status":"filled","completedHandles":[]`,
		`,"status":"partial","completedHandles":[]`,
		`,"status":"cancelled","completedHandles":["password"]`,
		`,"status":"done","completedHandles":["password"]`,
		`,"status":"filled","completedHandles":["a","a"]`,
		`,"status":"filled","completedHandles":[""]`,
		`,"status":"filled","completedHandles":[1]`,
		`,"status":"filled","completedHandles":null`,
		`,"status":"filled","completedHandles":["password"],"code":"123456"`,
		`,"status":"filled","completedHandles":["password"],"frameUrl":"https://login.example.test/"`,
		`,"status":"filled","completedHandles":["password"],"itemId":"fixture-account"`,
	}
	for _, extra := range bad {
		if _, err := decodeRequest(filledJSON(extra), true); err == nil {
			t.Fatalf("accepted: %s", extra)
		}
	}
	// The fields belong to native-filled only.
	if _, err := decodeRequest([]byte(`{"version":"passsman/4","type":"native-cancel","requestId":"r","grantId":"g","status":"filled"}`), true); err == nil {
		t.Fatal("status on native-cancel")
	}
	// The old version is refused.
	if _, err := decodeRequest([]byte(`{"version":"passsman/2","type":"native-filled","requestId":"r","grantId":"g","status":"cancelled"}`), true); err == nil {
		t.Fatal("old version accepted")
	}
}

// ---- broker ---------------------------------------------------------------

// fillThrough runs approve and release for the fixture item. The item has TOTP
// when hasTOTP is set.
func fillThrough(t *testing.T, r *rig, hasTOTP bool) Response {
	t.Helper()
	r.backend.FixtureBackend.HasTOTP = hasTOTP
	r.green(t)
	approval := r.approve(t)
	if out := r.s.Handle(context.Background(), releaseRequest(approval)); out.Type != "native-released" {
		t.Fatalf("release: %+v", out)
	}
	return approval
}

func report(r *rig, approval Response, status string, handles ...string) Response {
	q := request("native-filled")
	q.GrantID = approval.GrantID
	q.Status = status
	q.CompletedHandles = handles
	out := r.s.Handle(context.Background(), q)
	r.b.totpWG.Wait()
	return out
}

func TestApprovalPromptCarriesTOTPFlag(t *testing.T) {
	for _, has := range []bool{true, false} {
		r := setup(t)
		r.backend.FixtureBackend.HasTOTP = has
		r.approve(t)
		if got := r.dux.lastPrompt().TOTP; got != has {
			t.Fatalf("item has TOTP %v, prompt flag %v", has, got)
		}
	}
}

func TestApprovalPromptHasNoTOTPFlagWithoutPasswordFill(t *testing.T) {
	r := setup(t)
	r.backend.FixtureBackend.HasTOTP = true
	r.green(t)
	c := target()
	p := plan(c)
	p.Operation = "identifier"
	p.Assignments = []Assignment{{Handle: "username", Role: "username", Source: "username"}}
	q := fillRequest(c, p)
	if out := r.s.Handle(context.Background(), q); out.Type != "native-approved" {
		t.Fatalf("approve: %+v", out)
	}
	if r.dux.lastPrompt().TOTP {
		t.Fatal("flag set for a fill without the password")
	}
}

func TestFilledWithPasswordSendsCodeToDux(t *testing.T) {
	for _, tc := range []struct {
		status  string
		handles []string
	}{
		{"filled", []string{"username", "password"}},
		{"partial", []string{"password"}},
		{"partial", []string{"username", "password"}},
	} {
		r := setup(t)
		r.backend.codeOut = "123456"
		approval := fillThrough(t, r, true)
		out := report(r, approval, tc.status, tc.handles...)
		if out.Type != "native-filled" || out.GrantID != "" || out.Values != nil {
			t.Fatalf("reply %+v", out)
		}
		if got := r.backend.calls(); !reflect.DeepEqual(got, []string{"fixture-account"}) {
			t.Fatalf("%s: code calls %v", tc.status, got)
		}
		if got := r.dux.sentCodes(); !reflect.DeepEqual(got, []string{"123456"}) {
			t.Fatalf("%s: dux got %v", tc.status, got)
		}
		if r.dux.failureCount() != 0 || len(r.logs.all()) != 0 {
			t.Fatal("failure reported", r.logs.all())
		}
		// The reply to the extension never holds the code.
		encoded, _ := json.Marshal(out)
		if strings.Contains(string(encoded), "123456") {
			t.Fatal("code in reply")
		}
	}
}

func TestFilledDoesNotFetchCodeWhenPasswordNotWritten(t *testing.T) {
	cases := []struct {
		name    string
		status  string
		handles []string
		hasTOTP bool
	}{
		{"cancelled", "cancelled", nil, true},
		{"abstained", "abstained", nil, true},
		{"partial without password", "partial", []string{"username"}, true},
		{"filled without password handle", "filled", []string{"username"}, true},
		{"item without TOTP", "filled", []string{"username", "password"}, false},
	}
	for _, tc := range cases {
		r := setup(t)
		r.backend.codeOut = "123456"
		approval := fillThrough(t, r, tc.hasTOTP)
		if out := report(r, approval, tc.status, tc.handles...); out.Type != "native-filled" {
			t.Fatalf("%s: %+v", tc.name, out)
		}
		if got := r.backend.calls(); len(got) != 0 {
			t.Fatalf("%s: rbw code ran: %v", tc.name, got)
		}
		if len(r.dux.sentCodes()) != 0 || r.dux.failureCount() != 0 || len(r.logs.all()) != 0 {
			t.Fatalf("%s: Dux or log was used", tc.name)
		}
	}
}

func TestFilledWithoutPasswordAssignmentFetchesNoCode(t *testing.T) {
	r := setup(t)
	r.backend.FixtureBackend.HasTOTP = true
	r.backend.codeOut = "123456"
	r.green(t)
	c := target()
	p := plan(c)
	p.Operation = "identifier"
	p.Assignments = []Assignment{{Handle: "username", Role: "username", Source: "username"}}
	approval := r.s.Handle(context.Background(), fillRequest(c, p))
	if approval.Type != "native-approved" {
		t.Fatalf("approve: %+v", approval)
	}
	if out := r.s.Handle(context.Background(), releaseRequest(approval)); out.Type != "native-released" {
		t.Fatalf("release: %+v", out)
	}
	report(r, approval, "filled", "username")
	if len(r.backend.calls()) != 0 || len(r.dux.sentCodes()) != 0 {
		t.Fatal("code fetched for a fill without the password")
	}
}

func TestFilledReportIsAcceptedOnce(t *testing.T) {
	r := setup(t)
	r.backend.codeOut = "123456"
	approval := fillThrough(t, r, true)
	report(r, approval, "filled", "username", "password")
	if out := report(r, approval, "filled", "username", "password"); out.Type != "native-error" || out.Code != "replayed" {
		t.Fatalf("second report: %+v", out)
	}
	if len(r.backend.calls()) != 1 || len(r.dux.sentCodes()) != 1 {
		t.Fatal("code fetched twice")
	}
	// An unknown grant gets the same error.
	q := request("native-filled")
	q.GrantID, q.Status, q.CompletedHandles = "no-such-grant", "filled", []string{"password"}
	if out := r.s.Handle(context.Background(), q); out.Type != "native-error" {
		t.Fatalf("unknown grant: %+v", out)
	}
}

func TestFilledRejectsHandleOutsideThePlan(t *testing.T) {
	r := setup(t)
	r.backend.codeOut = "123456"
	approval := fillThrough(t, r, true)
	if out := report(r, approval, "filled", "password", "other-handle"); out.Type != "native-error" || out.Code != "invalid-request" {
		t.Fatalf("%+v", out)
	}
	if len(r.backend.calls()) != 0 {
		t.Fatal("code fetched for a bad report")
	}
}

func TestFilledBeforeReleaseFetchesNoCode(t *testing.T) {
	r := setup(t)
	r.backend.FixtureBackend.HasTOTP = true
	r.backend.codeOut = "123456"
	r.green(t)
	approval := r.approve(t) // reserved, not released
	report(r, approval, "filled", "username", "password")
	if len(r.backend.calls()) != 0 || len(r.dux.sentCodes()) != 0 {
		t.Fatal("code fetched before release")
	}
	if r.dux.failureCount() != 1 || len(r.logs.all()) != 1 {
		t.Fatal("not loud", r.dux.failureCount(), r.logs.all())
	}
}

// End to end with the real adapter and a fake rbw: invalid output gives one
// failure notice and no code.
type rbwCodeBackend struct {
	*testBackend
	rbw *RBWBackend
}

func (b *rbwCodeBackend) Code(ctx context.Context, id string) ([]byte, error) {
	// The synthetic fixture ID is not an rbw UUID. Use the UUID the fake rbw knows.
	return b.rbw.Code(ctx, syntheticItemID)
}

func TestRealAdapterInvalidOutputGivesNoCode(t *testing.T) {
	for out, wantCode := range map[string]string{"12ab56\n": "", "123\n": "", "246810\n": "246810"} {
		r := setup(t)
		rbw, command := codeBackend(t, out)
		_ = command
		r.b.backend = &rbwCodeBackend{testBackend: r.backend, rbw: rbw}
		approval := fillThrough(t, r, true)
		report(r, approval, "filled", "username", "password")
		sent := r.dux.sentCodes()
		if wantCode == "" {
			if len(sent) != 0 || r.dux.failureCount() != 1 || len(r.logs.all()) != 1 {
				t.Fatalf("%q: sent %v failures %d logs %v", out, sent, r.dux.failureCount(), r.logs.all())
			}
		} else if !reflect.DeepEqual(sent, []string{wantCode}) || r.dux.failureCount() != 0 {
			t.Fatalf("%q: sent %v", out, sent)
		}
		calls := recordedCalls(t, rbw.Command)
		if got := calls[len(calls)-1]; !reflect.DeepEqual(got, []string{"code", "--", syntheticItemID}) {
			t.Fatalf("last rbw call %v", got)
		}
	}
}

func TestRBWCodeFailureIsLoud(t *testing.T) {
	r := setup(t)
	r.backend.codeErr = errors.New("exit status 1")
	approval := fillThrough(t, r, true)
	report(r, approval, "filled", "username", "password")
	if len(r.dux.sentCodes()) != 0 || r.dux.failureCount() != 1 {
		t.Fatal("failure not reported to Dux")
	}
	lines := r.logs.all()
	if len(lines) != 1 || strings.Contains(lines[0], "exit status") {
		t.Fatal("log", lines)
	}
}

func TestDuxNotConnectedAtCodeTimeIsLoud(t *testing.T) {
	r := setup(t)
	r.backend.codeOut = "123456"
	approval := fillThrough(t, r, true)
	r.dux.mu.Lock()
	r.dux.down = true
	r.dux.mu.Unlock()
	report(r, approval, "filled", "username", "password")
	if len(r.backend.calls()) != 0 || len(r.dux.sentCodes()) != 0 {
		t.Fatal("code fetched with no Dux")
	}
	if lines := r.logs.all(); len(lines) != 1 || !strings.Contains(lines[0], "dux-unavailable") {
		t.Fatal("log", lines)
	}
}

func TestDuxSendFailureIsLoudAndNotRetried(t *testing.T) {
	r := setup(t)
	r.backend.codeOut = "123456"
	approval := fillThrough(t, r, true)
	r.dux.mu.Lock()
	r.dux.sendErr = ErrDuxUnavailable
	r.dux.mu.Unlock()
	report(r, approval, "filled", "username", "password")
	if len(r.backend.calls()) != 1 {
		t.Fatal("retry", r.backend.calls())
	}
	if lines := r.logs.all(); len(lines) != 1 || strings.Contains(lines[0], "123456") {
		t.Fatal("log", lines)
	}
}

func TestLogsNeverHoldCodeNameOrID(t *testing.T) {
	r := setup(t)
	r.backend.codeOut = "987654"
	r.backend.codeErr = errors.New("987654 Synthetic account fixture-account")
	approval := fillThrough(t, r, true)
	report(r, approval, "filled", "username", "password")
	for _, line := range r.logs.all() {
		for _, secret := range []string{"987654", "Synthetic account", "fixture-account"} {
			if strings.Contains(line, secret) {
				t.Fatalf("log line %q holds %q", line, secret)
			}
		}
	}
}

func TestFilledAfterExpireFetchesNoCode(t *testing.T) {
	r := setup(t)
	r.backend.codeOut = "123456"
	approval := fillThrough(t, r, true)
	r.b.ExpirePIN()
	report(r, approval, "filled", "username", "password")
	if len(r.backend.calls()) != 0 || len(r.dux.sentCodes()) != 0 {
		t.Fatal("code fetched after the approval ended")
	}
}

// ---- Dux socket -----------------------------------------------------------

func TestDuxPromptCarriesTOTPFlag(t *testing.T) {
	for _, flag := range []bool{true, false} {
		h := newDuxHarness(t)
		c := h.connect()
		p := testPrompt
		p.TOTP = flag
		ch := h.prompt(context.Background(), p)
		m := c.read()
		if m["type"] != "prompt" || m["totp"] != flag {
			t.Fatalf("got %v", m)
		}
		c.answer(m["id"].(string), false, "")
		getResult(t, ch)
	}
}

func TestDuxSendsClipboardTOTPAndFailureNotice(t *testing.T) {
	h := newDuxHarness(t)
	if err := h.d.SendTOTP([]byte("123456")); !errors.Is(err, ErrDuxUnavailable) {
		t.Fatal("send with no Dux:", err)
	}
	if err := h.d.NotifyTOTPFailed(); !errors.Is(err, ErrDuxUnavailable) {
		t.Fatal("notice with no Dux:", err)
	}
	c := h.connect()
	code := []byte("0123456789")
	if err := h.d.SendTOTP(code); err != nil {
		t.Fatal(err)
	}
	if m := c.read(); !reflect.DeepEqual(m, map[string]any{"version": "passman-dux/3", "type": "clipboard-totp", "code": "0123456789"}) {
		t.Fatalf("got %v", m)
	}
	if err := h.d.NotifyTOTPFailed(); err != nil {
		t.Fatal(err)
	}
	if m := c.read(); !reflect.DeepEqual(m, map[string]any{"version": "passman-dux/3", "type": "totp-failed"}) {
		t.Fatalf("got %v", m)
	}
	for _, bad := range []string{"", "12345", "12345678901", "12a456", "123456\n"} {
		if err := h.d.SendTOTP([]byte(bad)); err == nil {
			t.Fatalf("%q sent", bad)
		}
	}
}

func TestFullFlowOverRealDuxSocket(t *testing.T) {
	// The broker with the real DuxServer: prompt flag, then the code line.
	h := newDuxHarness(t)
	c := h.connect()
	r := setup(t)
	r.b.dux = h.d
	r.backend.codeOut = "135790"
	r.backend.FixtureBackend.HasTOTP = true
	r.green(t)
	done := make(chan Response, 1)
	go func() {
		cx := target()
		done <- r.s.Handle(context.Background(), fillRequest(cx, plan(cx)))
	}()
	m := c.read()
	if m["type"] != "prompt" || m["totp"] != true {
		t.Fatalf("prompt %v", m)
	}
	c.answer(m["id"].(string), true, "")
	approval := <-done
	if approval.Type != "native-approved" {
		t.Fatalf("approve %+v", approval)
	}
	if out := r.s.Handle(context.Background(), releaseRequest(approval)); out.Type != "native-released" {
		t.Fatalf("release %+v", out)
	}
	report(r, approval, "filled", "username", "password")
	if m := c.read(); m["type"] != "clipboard-totp" || m["code"] != "135790" {
		t.Fatalf("got %v", m)
	}
}
