package broker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"
)

// ---- index flag -----------------------------------------------------------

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
	return []byte(`{"version":"passsman/9","type":"native-filled","requestId":"r","grantId":"g"` + extra + `}`)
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
	if _, err := decodeRequest([]byte(`{"version":"passsman/9","type":"native-cancel","requestId":"r","grantId":"g","status":"filled"}`), true); err == nil {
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

func TestFilledWithPasswordCopiesCodeAndNotifies(t *testing.T) {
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
		if got := r.clip.copied(); !reflect.DeepEqual(got, []string{"123456"}) {
			t.Fatalf("%s: clipboard got %v", tc.status, got)
		}
		if c, ok := r.clip.lastClear(); !ok || c != 30 {
			t.Fatalf("%s: clear %d", tc.status, c)
		}
		if n := r.dux.noticesOf("totp-copied"); len(n) != 1 {
			t.Fatalf("%s: totp-copied notices %v", tc.status, n)
		}
		if n := r.dux.noticesOf("fill-done"); len(n) != 1 || n[0].Status != tc.status {
			t.Fatalf("%s: fill-done %v", tc.status, n)
		}
		// The reply to the extension never holds the code.
		encoded, _ := json.Marshal(out)
		if strings.Contains(string(encoded), "123456") {
			t.Fatal("code in reply")
		}
	}
}

func TestFilledDoesNotCopyCodeWhenPasswordNotWritten(t *testing.T) {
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
		if len(r.clip.copied()) != 0 || len(r.dux.noticesOf("totp-copied")) != 0 || len(r.logs.all()) != 0 {
			t.Fatalf("%s: clipboard, totp notice or log was used", tc.name)
		}
		// The continuation store stays empty when no code was saved.
		r.b.mu.Lock()
		_, has := r.s.continuations[target().TabID]
		r.b.mu.Unlock()
		if has {
			t.Fatalf("%s: continuation saved", tc.name)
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
	if len(r.backend.calls()) != 0 || len(r.clip.copied()) != 0 {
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
	if len(r.backend.calls()) != 1 || len(r.clip.copied()) != 1 {
		t.Fatal("code copied twice")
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
	if len(r.backend.calls()) != 0 || len(r.clip.copied()) != 0 {
		t.Fatal("code fetched before release")
	}
	if len(r.dux.noticesOf("totp-failed")) != 1 || len(r.logs.all()) != 1 {
		t.Fatal("not loud", r.dux.noticesOf("totp-failed"), r.logs.all())
	}
}

// End to end with the real rbw code path: invalid output gives one failure
// notice and no clipboard write.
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
		copied := r.clip.copied()
		if wantCode == "" {
			if len(copied) != 0 || len(r.dux.noticesOf("totp-failed")) != 1 || len(r.logs.all()) != 1 {
				t.Fatalf("%q: copied %v notices %v logs %v", out, copied, r.dux.noticesOf("totp-failed"), r.logs.all())
			}
		} else if !reflect.DeepEqual(copied, []string{wantCode}) || len(r.dux.noticesOf("totp-failed")) != 0 {
			t.Fatalf("%q: copied %v", out, copied)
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
	if len(r.clip.copied()) != 0 || len(r.dux.noticesOf("totp-failed")) != 1 {
		t.Fatal("failure not reported to Dux")
	}
	lines := r.logs.all()
	if len(lines) != 1 || strings.Contains(lines[0], "exit status") {
		t.Fatal("log", lines)
	}
}

func TestClipboardFailureSendsNoticeAndDoesNotRetry(t *testing.T) {
	r := setup(t)
	r.backend.codeOut = "123456"
	r.clip.err = errors.New("no clipboard")
	approval := fillThrough(t, r, true)
	report(r, approval, "filled", "username", "password")
	if len(r.backend.calls()) != 1 {
		t.Fatal("retry", r.backend.calls())
	}
	if len(r.dux.noticesOf("totp-failed")) != 1 || len(r.dux.noticesOf("totp-copied")) != 0 {
		t.Fatal("clipboard failure not reported", r.dux.noticesOf("totp-failed"))
	}
	if lines := r.logs.all(); len(lines) != 1 || strings.Contains(lines[0], "123456") {
		t.Fatal("log", lines)
	}
}

func TestFilledCopiesWithDefaultClearWhenDuxDown(t *testing.T) {
	r := setup(t)
	r.backend.codeOut = "123456"
	approval := fillThrough(t, r, true)
	r.dux.mu.Lock()
	r.dux.down = true
	r.dux.mu.Unlock()
	report(r, approval, "filled", "username", "password")
	if len(r.clip.copied()) != 1 {
		t.Fatal("copy skipped with no Dux")
	}
	if c, ok := r.clip.lastClear(); !ok || c != 30 {
		t.Fatal("clear with no Dux", c)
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
	if len(r.backend.calls()) != 0 || len(r.clip.copied()) != 0 {
		t.Fatal("code fetched after the approval ended")
	}
}

// ---- one-time code continuation -------------------------------------------

func TestUseContinuation(t *testing.T) {
	r := setup(t)
	const tab, otherTab = int64(3), int64(4)
	const item, otherItem = "fixture-account", "fixture-account-2"
	seed := func() *continuation {
		c := &continuation{itemID: item, created: r.clock.now(), epoch: r.b.epoch}
		r.b.mu.Lock()
		r.s.continuations[tab] = c
		r.b.mu.Unlock()
		return c
	}

	// Happy path consumes the continuation once.
	seed()
	if !r.b.useContinuation(r.s, tab, item) {
		t.Fatal("happy path refused")
	}
	// Second use is refused.
	if r.b.useContinuation(r.s, tab, item) {
		t.Fatal("second use accepted")
	}

	// A different tab has no continuation.
	seed()
	if r.b.useContinuation(r.s, otherTab, item) {
		t.Fatal("other tab accepted")
	}
	// A different item is refused.
	seed()
	if r.b.useContinuation(r.s, tab, otherItem) {
		t.Fatal("other item accepted")
	}
	// A PIN epoch change (sleep) is refused.
	seed()
	r.b.mu.Lock()
	r.b.epoch++
	r.b.mu.Unlock()
	if r.b.useContinuation(r.s, tab, item) {
		t.Fatal("epoch change accepted")
	}

	// Expiry after 120 s.
	seed()
	r.clock.add(continuationLifetime - time.Second)
	if !r.b.useContinuation(r.s, tab, item) {
		t.Fatal("expired too early")
	}
	seed()
	r.clock.add(continuationLifetime)
	if r.b.useContinuation(r.s, tab, item) {
		t.Fatal("expired accepted")
	}
}

// otpPlan is a one-time code fill for the fixture item. slots above zero makes
// one otp-slot assignment for each digit.
func otpPlan(c BrowserContext, slots int) FillPlan {
	p := FillPlan{OperationIdentity: OperationIdentity{OperationID: "otp-op", PlanDigest: "otp-digest"}, GroupHandle: "otp", Revision: 1, Document: c.DocumentIdentity, Operation: "otp", Overwrite: "empty-only"}
	if slots == 0 {
		p.Assignments = []Assignment{{Handle: "otp", Role: "otp", Source: "otp"}}
		return p
	}
	for i := 0; i < slots; i++ {
		p.Assignments = append(p.Assignments, Assignment{Handle: fmt.Sprintf("slot-%d", i), Role: "otp-slot", Source: "otp"})
	}
	return p
}

func otpRequest(c BrowserContext, operationID string, slots int) Request {
	p := otpPlan(c, slots)
	p.OperationID = operationID
	q := request("native-approve")
	q.Context = &c
	q.FrameURL = frameURL(c)
	q.Plan = &p
	q.ItemID = "fixture-account"
	return q
}

func TestOtpApproveWithoutTotpIsNoTotp(t *testing.T) {
	r := setup(t)
	r.green(t)
	r.backend.FixtureBackend.HasTOTP = false
	if out := r.s.Handle(context.Background(), otpRequest(target(), "otp-one", 0)); out.Type != "native-error" || out.Code != "no-totp" {
		t.Fatalf("got %+v", out)
	}
	if r.dux.calls.Load() != 0 {
		t.Fatal("prompt sent for an item without TOTP")
	}
}

func TestOtpFillPromptsWithoutContinuation(t *testing.T) {
	r := setup(t)
	r.green(t)
	r.backend.FixtureBackend.HasTOTP = true
	if out := r.s.Handle(context.Background(), otpRequest(target(), "otp-one", 0)); out.Type != "native-approved" {
		t.Fatalf("got %+v", out)
	}
	p := r.dux.lastPrompt()
	if !p.OTP || p.TOTP {
		t.Fatalf("prompt %+v", p)
	}
	if got, ok := r.dux.lastOutcome(); !ok || got.result != "approved" {
		t.Fatalf("prompt-result %+v", got)
	}
}

func TestOtpFillUsesContinuationFromLogin(t *testing.T) {
	r := setup(t)
	r.backend.FixtureBackend.HasTOTP = true
	approval := fillThrough(t, r, true)
	report(r, approval, "filled", "username", "password")
	before := r.dux.calls.Load()
	out := r.s.Handle(context.Background(), otpRequest(target(), "otp-one", 0))
	if out.Type != "native-approved" {
		t.Fatalf("got %+v", out)
	}
	if r.dux.calls.Load() != before {
		t.Fatal("continuation asked for a prompt")
	}
	if n := r.dux.noticesOf("otp-continued"); len(n) != 0 {
		t.Fatalf("otp-continued sent before the fill: %v", n)
	}
	fillDoneBefore := len(r.dux.noticesOf("fill-done"))
	report(r, out, "filled", "otp")
	if n := r.dux.noticesOf("otp-continued"); len(n) != 1 || n[0].Item != "Synthetic account" {
		t.Fatalf("otp-continued notice %v", n)
	}
	// A continued fill gets one notice only, not a second fill-done.
	if n := r.dux.noticesOf("fill-done"); len(n) != fillDoneBefore {
		t.Fatalf("fill-done sent for a continued fill: %v", n)
	}
	// The continuation is now used, so a second otp approve prompts again.
	if out := r.s.Handle(context.Background(), otpRequest(target(), "otp-two", 0)); out.Type != "native-approved" {
		t.Fatalf("second got %+v", out)
	}
	if r.dux.calls.Load() != before+1 {
		t.Fatal("second otp approve did not prompt")
	}
}

func TestContinuationNotCreatedWithoutTotpOrPassword(t *testing.T) {
	// An item without TOTP.
	r := setup(t)
	r.backend.HasTOTP = false
	approval := fillThrough(t, r, false)
	report(r, approval, "filled", "username", "password")
	r.b.mu.Lock()
	_, has := r.s.continuations[target().TabID]
	r.b.mu.Unlock()
	if has {
		t.Fatal("continuation saved without TOTP")
	}
	// A fill with no completed password handle.
	r2 := setup(t)
	approval = fillThrough(t, r2, true)
	report(r2, approval, "filled", "username")
	r2.b.mu.Lock()
	_, has = r2.s.continuations[target().TabID]
	r2.b.mu.Unlock()
	if has {
		t.Fatal("continuation saved without the password handle")
	}
}

func TestOtpReleaseWholeCodeAndSlots(t *testing.T) {
	// One otp field gets the whole code.
	r := setup(t)
	r.green(t)
	r.backend.FixtureBackend.HasTOTP = true
	r.backend.codeOut = "135790"
	approval := r.s.Handle(context.Background(), otpRequest(target(), "otp-one", 0))
	if approval.Type != "native-approved" {
		t.Fatalf("approve %+v", approval)
	}
	out := r.s.Handle(context.Background(), releaseRequest(approval))
	if out.Type != "native-released" {
		t.Fatalf("release %+v", out)
	}
	if got := out.Values["otp"]; got != "135790" {
		t.Fatalf("whole code %q", got)
	}
	if calls := r.backend.calls(); !reflect.DeepEqual(calls, []string{"fixture-account"}) {
		t.Fatalf("code calls %v", calls)
	}
	if len(r.clip.copied()) != 0 {
		t.Fatal("otp fill copied the code")
	}

	// Six otp slots split the six-digit code.
	r2 := setup(t)
	r2.green(t)
	r2.backend.FixtureBackend.HasTOTP = true
	r2.backend.codeOut = "135790"
	c := target()
	approval = r2.s.Handle(context.Background(), otpRequest(c, "otp-two", 6))
	if approval.Type != "native-approved" {
		t.Fatalf("approve slots %+v", approval)
	}
	out = r2.s.Handle(context.Background(), releaseRequest(approval))
	if out.Type != "native-released" {
		t.Fatalf("release slots %+v", out)
	}
	for i, want := range []string{"1", "3", "5", "7", "9", "0"} {
		if got := out.Values[fmt.Sprintf("slot-%d", i)]; got != want {
			t.Fatalf("slot %d got %q want %q", i, got, want)
		}
	}

	// A slot count that does not match the code length is invalid-request.
	r3 := setup(t)
	r3.green(t)
	r3.backend.FixtureBackend.HasTOTP = true
	r3.backend.codeOut = "135790"
	approval = r3.s.Handle(context.Background(), otpRequest(target(), "otp-three", 4))
	if approval.Type != "native-approved" {
		t.Fatalf("approve bad slots %+v", approval)
	}
	if out := r3.s.Handle(context.Background(), releaseRequest(approval)); out.Code != "invalid-request" {
		t.Fatalf("bad slots %+v", out)
	}
}

func TestOtpFillDoesNotCreateContinuation(t *testing.T) {
	r := setup(t)
	r.green(t)
	r.backend.FixtureBackend.HasTOTP = true
	r.backend.codeOut = "135790"
	approval := r.s.Handle(context.Background(), otpRequest(target(), "otp-one", 0))
	if approval.Type != "native-approved" {
		t.Fatalf("approve %+v", approval)
	}
	if out := r.s.Handle(context.Background(), releaseRequest(approval)); out.Type != "native-released" {
		t.Fatalf("release %+v", out)
	}
	report(r, approval, "filled", "otp")
	r.b.mu.Lock()
	_, has := r.s.continuations[target().TabID]
	r.b.mu.Unlock()
	if has {
		t.Fatal("otp fill created a continuation")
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

func TestDuxTotpFailedNotice(t *testing.T) {
	h := newDuxHarness(t)
	if err := h.d.Notice(DuxNotice{Code: "totp-failed"}); !errors.Is(err, ErrDuxUnavailable) {
		t.Fatal("notice with no Dux:", err)
	}
	c := h.connect()
	if err := h.d.Notice(DuxNotice{Code: "totp-failed"}); err != nil {
		t.Fatal(err)
	}
	if m := c.read(); !reflect.DeepEqual(m, map[string]any{"version": duxVersion, "type": "notice", "code": "totp-failed"}) {
		t.Fatalf("got %v", m)
	}
}

func TestFullFlowOverRealDuxSocket(t *testing.T) {
	// The broker with the real DuxServer: prompt flag, then the copied notice.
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
	if got := r.clip.copied(); !reflect.DeepEqual(got, []string{"135790"}) {
		t.Fatalf("clipboard %v", got)
	}
	for {
		m := c.read()
		if m["type"] == "notice" && m["code"] == "totp-copied" {
			break
		}
	}
}
