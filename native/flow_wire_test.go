package broker

import (
	"context"
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

type flowHostFixture struct {
	allow           bool
	confirm         bool
	approvedFlow    string
	approvedPurpose string
	approvals       int
	writes          atomic.Int32
	beforeConfirm   func()
}

func (f *flowHostFixture) ApproveFlow(_ context.Context, _ Principal, _ BrowserContext, _ FillPlan, flow, purpose string, items []Item) (Approval, error) {
	f.approvedFlow = flow
	f.approvedPurpose = purpose
	f.approvals++
	if !f.allow || len(items) != 1 {
		return Approval{}, nil
	}
	return Approval{ItemID: items[0].ID, AllowOnce: true}, nil
}

type flowPINFixture struct{ checks int }

func (p *flowPINFixture) Version(context.Context) (string, error) {
	return "synthetic-vault-pin-v1", nil
}
func (p *flowPINFixture) Verify(ctx context.Context, pin []byte) (bool, error) {
	p.checks++
	return ctx.Err() == nil && string(pin) == "123456", nil
}

type flowFirstPopup struct {
	allow        bool
	pin          string
	prompts      int
	flow         string
	purpose      string
	beforePrompt func()
}

func (p *flowFirstPopup) ApproveUnlock(ctx context.Context, _ Principal, _ BrowserContext, _ FillPlan, flow, purpose string) (Approval, []byte, error) {
	p.prompts++
	p.flow = flow
	p.purpose = purpose
	if p.beforePrompt != nil {
		p.beforePrompt()
	}
	if ctx.Err() != nil || !p.allow {
		return Approval{}, nil, nil
	}
	return Approval{AllowOnce: true}, []byte(p.pin), nil
}
func (p *flowFirstPopup) SelectAccount(_ context.Context, _ Principal, _ BrowserContext, _ FillPlan, items []Item) (string, error) {
	if len(items) != 1 {
		return "", errors.New("synthetic account unavailable")
	}
	return items[0].ID, nil
}

func firstFlowRig(t *testing.T) (*rig, *flowHostFixture, *syntheticDiceware, *flowPINFixture, *flowFirstPopup) {
	t.Helper()
	r, host, generator := flowWireRig(t)
	if err := r.b.Lock(context.Background()); err != nil {
		t.Fatal(err)
	}
	pin := &flowPINFixture{}
	popup := &flowFirstPopup{allow: true, pin: "123456"}
	r.b.pin = pin
	r.b.config.FirstRequestUI = popup
	return r, host, generator, pin, popup
}

func TestFlowFirstRequestCombinedPopupUnlocksBeforeGenerationOrCapture(t *testing.T) {
	for _, purpose := range []string{"generate", "capture"} {
		t.Run(purpose, func(t *testing.T) {
			r, host, generator, pin, popup := firstFlowRig(t)
			flow := "password-reset"
			if purpose == "capture" {
				flow = "login"
			}
			popup.beforePrompt = func() {
				if generator.calls != 0 || r.backend.Reads != 0 || !r.b.state().Locked {
					t.Error("credential access preceded combined popup")
				}
			}
			prepared := flowMustPrepare(t, r, flow, purpose)
			if popup.prompts != 1 || pin.checks != 1 || popup.flow != flow || popup.purpose != purpose || host.approvals != 0 || r.b.state().Locked {
				t.Fatal("first flow did not use one combined PIN and approval prompt")
			}
			command := flowAction(prepared, purpose)
			if purpose == "capture" {
				command.Flow.Values = map[string]string{"username": "synthetic-user", "password": "Synthetic-Entered"}
			}
			out := r.s.Handle(context.Background(), command)
			if out.Type != "native-flow-generated" && out.Type != "native-flow-captured" {
				t.Fatal(out.Code)
			}
			if host.writes.Load() != 0 {
				t.Fatal("initial approval committed account without confirmation")
			}
		})
	}
}

func TestFlowLaterRequestSkipsPINButRequiresFreshApproval(t *testing.T) {
	r, host, _, pin, popup := firstFlowRig(t)
	flowMustPrepare(t, r, "password-reset", "generate")
	r.clock.add(2 * time.Hour)
	next := flowPrepare("login", "capture")
	next.Flow.Plan.OperationID = "later-operation"
	host.allow = false
	if out := r.s.Handle(context.Background(), next); out.Code != "denied" {
		t.Fatal("later host denial ignored", out.Code)
	}
	if popup.prompts != 1 || pin.checks != 1 || host.approvals != 1 || r.b.state().Locked {
		t.Fatal("later approval repeated PIN or idle-locked the vault")
	}
}

func TestFlowFirstRequestDenialAndWrongPINCannotGenerateOrCapture(t *testing.T) {
	for _, kind := range []string{"deny", "wrong-pin"} {
		t.Run(kind, func(t *testing.T) {
			r, host, generator, pin, popup := firstFlowRig(t)
			if kind == "deny" {
				popup.allow = false
			} else {
				popup.pin = "654321"
			}
			if out := r.s.Handle(context.Background(), flowPrepare("password-reset", "generate")); out.Type != "native-error" {
				t.Fatal("rejected first approval succeeded")
			}
			if generator.calls != 0 || r.backend.Reads != 0 || host.writes.Load() != 0 || !r.b.state().Locked {
				t.Fatal("rejected first approval used credentials")
			}
			if kind == "deny" && pin.checks != 0 {
				t.Fatal("denial consumed a PIN attempt")
			}
		})
	}
}

func TestFlowDesktopLockRevokesApprovalAndRequiresPINInNextPeriod(t *testing.T) {
	r, _, generator, pin, popup := firstFlowRig(t)
	prepared := flowMustPrepare(t, r, "password-reset", "generate")
	if err := r.b.DesktopLocked(context.Background()); err != nil {
		t.Fatal(err)
	}
	if out := r.s.Handle(context.Background(), flowAction(prepared, "generate")); out.Type != "native-error" || generator.calls != 0 {
		t.Fatal("desktop lock retained generated release")
	}
	whileLocked := flowPrepare("password-reset", "generate")
	whileLocked.Flow.Plan.OperationID = "while-desktop-locked"
	if out := r.s.Handle(context.Background(), whileLocked); out.Type != "native-error" || popup.prompts != 1 {
		t.Fatal("desktop locked request showed popup")
	}
	if err := r.b.DesktopUnlocked(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !r.b.state().Locked {
		t.Fatal("desktop unlock also unlocked vault")
	}
	next := flowPrepare("password-reset", "generate")
	next.Flow.Plan.OperationID = "next-period"
	if out := r.s.Handle(context.Background(), next); out.Type != "native-flow-approved" {
		t.Fatal(out.Code)
	}
	if popup.prompts != 2 || pin.checks != 2 {
		t.Fatal("new desktop period did not require new vault PIN")
	}
}

func TestFlowDesktopLockDuringFirstPopupCancelsPreparation(t *testing.T) {
	r, host, generator, _, popup := firstFlowRig(t)
	popup.beforePrompt = func() {
		if err := r.b.DesktopLocked(context.Background()); err != nil {
			t.Error(err)
		}
	}
	if out := r.s.Handle(context.Background(), flowPrepare("password-reset", "generate")); out.Type != "native-error" {
		t.Fatal("desktop lock during combined popup authorized flow")
	}
	if !r.b.state().Locked || generator.calls != 0 || r.backend.Reads != 0 || host.writes.Load() != 0 {
		t.Fatal("desktop lock during combined popup released credentials")
	}
}
func (f *flowHostFixture) ConfirmPending(context.Context, PendingMetadata, string) (bool, error) {
	if f.beforeConfirm != nil {
		f.beforeConfirm()
	}
	return f.confirm, nil
}
func (f *flowHostFixture) WritePending(ctx context.Context, write PendingWrite) error {
	if ctx.Err() != nil || write.Binding.ItemID != "fixture-account" || write.Binding.ItemRevision != "fixture-1" || !validPendingValue(write.Password) {
		return errors.New("fixture write rejected")
	}
	f.writes.Add(1)
	return nil
}

func flowWireRig(t *testing.T) (*rig, *flowHostFixture, *syntheticDiceware) {
	t.Helper()
	r := setup(t)
	r.unlock(t)
	store, _, _ := pendingTestStore(t)
	store.now = r.clock.now
	host := &flowHostFixture{allow: true, confirm: true}
	generator := &syntheticDiceware{words: []string{"synthetic", "fixture", "words"}}
	r.b.config.Flows = &FlowConfig{Store: store, Generator: generator, WordCount: 3, PendingLifetime: time.Hour, OperationLifetime: time.Minute, Approver: host, Confirmer: host, Writer: host}
	return r, host, generator
}
func flowPrepare(flow, purpose string) Request {
	c := target()
	p := plan(c)
	if flow == "registration" || flow == "password-reset" || flow == "password-change" {
		p.Operation = "generate-new-password"
		p.Assignments = []Assignment{{Handle: "new", Role: "new-password", Source: "generated-password"}, {Handle: "confirmation", Role: "confirm-new-password", Source: "generated-password"}}
		if flow == "password-change" {
			p.Operation = "change-password"
			p.Assignments = append([]Assignment{{Handle: "old", Role: "current-password", Source: "saved-password"}}, p.Assignments...)
		}
	}
	return Request{Version: Version, Type: "native-flow", RequestID: "flow-prepare", Flow: &FlowCommand{Action: "prepare", Context: &c, Plan: &p, AuthFlow: flow, Purpose: purpose}}
}
func flowAction(prepared Response, action string) Request {
	c := prepared.Grant.Binding.BrowserContext
	id := prepared.Grant.OperationIdentity
	return Request{Version: Version, Type: "native-flow", RequestID: "flow-" + action, Flow: &FlowCommand{Action: action, Context: &c, Operation: &id, GrantID: prepared.GrantID}}
}
func flowMustPrepare(t *testing.T, r *rig, flow, purpose string) Response {
	t.Helper()
	prepared := r.s.Handle(context.Background(), flowPrepare(flow, purpose))
	if prepared.Type != "native-flow-approved" {
		t.Fatalf("flow prepare failed: %s", prepared.Code)
	}
	return prepared
}

func TestFlowWireDefaultDenyAndIncompleteConfig(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	if out := r.s.Handle(context.Background(), flowPrepare("password-reset", "generate")); out.Code != "unsupported-operation" {
		t.Fatal("flow wire enabled without configuration")
	}
	config := r.b.config
	config.Flows = &FlowConfig{}
	if _, err := New(config, r.backend, r.pin, r.approval); err == nil {
		t.Fatal("incomplete adapters accepted")
	}
}

func TestFlowWireGenerateCaptureAndConfirmedUpdate(t *testing.T) {
	r, host, generator := flowWireRig(t)
	prepared := flowMustPrepare(t, r, "password-change", "generate")
	if host.approvedFlow != "password-change" || host.approvedPurpose != "generate" || generator.calls != 0 || r.backend.Reads != 0 {
		t.Fatal("preparation skipped explicit flow approval")
	}
	generated := r.s.Handle(context.Background(), flowAction(prepared, "generate"))
	if generated.Type != "native-flow-generated" || generated.Flow.PendingID == "" || len(generated.Values) != 3 {
		t.Fatalf("generation failed: %s", generated.Code)
	}
	if generated.Values["new"] != generated.Values["confirmation"] || generated.Values["new"] == generated.Values["old"] {
		t.Fatal("new/current assignment mismatch")
	}
	record, err := r.b.config.Flows.Store.Get(generated.Flow.PendingID)
	if err != nil || record.Validated {
		t.Fatal("generated candidate not durably pending")
	}
	capture := flowAction(prepared, "capture")
	capture.Flow.Values = generated.Values
	captured := r.s.Handle(context.Background(), capture)
	if captured.Type != "native-flow-captured" {
		t.Fatalf("capture failed: %s", captured.Code)
	}
	decide := flowAction(prepared, "decide")
	decide.Flow.Decision = "update"
	decide.Flow.Outcome = "outcome-unknown"
	saved := r.s.Handle(context.Background(), decide)
	if saved.Type != "native-flow-decided" || saved.Flow.State != "committed" || host.writes.Load() != 1 {
		t.Fatalf("save failed: %s", saved.Code)
	}
	if out := r.s.Handle(context.Background(), decide); out.Type == "native-flow-decided" || host.writes.Load() != 1 {
		t.Fatal("save replay accepted")
	}
}

func TestFlowWireLoginCaptureDeclineDoesNotWrite(t *testing.T) {
	r, host, _ := flowWireRig(t)
	host.confirm = false
	prepared := flowMustPrepare(t, r, "login", "capture")
	capture := flowAction(prepared, "capture")
	capture.Flow.Values = map[string]string{"username": "synthetic-user", "password": "\nSynthetic-Entered\n"}
	if out := r.s.Handle(context.Background(), capture); out.Type != "native-flow-captured" {
		t.Fatalf("capture failed: %s", out.Code)
	}
	decide := flowAction(prepared, "decide")
	decide.Flow.Decision = "update"
	decide.Flow.Outcome = "outcome-unknown"
	out := r.s.Handle(context.Background(), decide)
	if out.Type != "native-flow-decided" || out.Flow.State != "discarded" || host.writes.Load() != 0 {
		t.Fatal("host decline was ignored")
	}
	if r.backend.Reads != 0 {
		t.Fatal("capture performed saved-password extraction")
	}
}

func TestFlowWireDenialAndExplicitFlowMismatch(t *testing.T) {
	r, host, generator := flowWireRig(t)
	host.allow = false
	if out := r.s.Handle(context.Background(), flowPrepare("password-reset", "generate")); out.Code != "denied" {
		t.Fatal("denied preparation accepted")
	}
	if generator.calls != 0 || r.backend.Reads != 0 {
		t.Fatal("denial generated or extracted")
	}
	for _, bad := range []Request{flowPrepare("login", "generate"), flowPrepare("otp-challenge", "capture"), flowPrepare("registration", "unknown")} {
		if out := r.s.Handle(context.Background(), bad); out.Code != "invalid-request" {
			t.Fatal("invalid explicit flow accepted")
		}
	}
}

func TestFlowWireWrongTargetConfirmationAndContextReject(t *testing.T) {
	for _, kind := range []string{"wrong-handle", "mismatch-confirmation", "different-document", "different-account-token", "no-capture"} {
		t.Run(kind, func(t *testing.T) {
			r, host, _ := flowWireRig(t)
			prepared := flowMustPrepare(t, r, "password-reset", "generate")
			generated := r.s.Handle(context.Background(), flowAction(prepared, "generate"))
			if generated.Type != "native-flow-generated" {
				t.Fatal(generated.Code)
			}
			command := flowAction(prepared, "capture")
			command.Flow.Values = generated.Values
			switch kind {
			case "wrong-handle":
				delete(command.Flow.Values, "new")
				command.Flow.Values["other"] = "Synthetic-Value"
			case "mismatch-confirmation":
				command.Flow.Values["confirmation"] = "Different-Synthetic-Value"
			case "different-document":
				command.Flow.Context.RegisteredNonce = "changed"
			case "different-account-token":
				command.Flow.GrantID = "unapproved-token"
			case "no-capture":
				command = flowAction(prepared, "decide")
				command.Flow.Decision = "update"
				command.Flow.Outcome = "success-likely"
			}
			if out := r.s.Handle(context.Background(), command); out.Type != "native-error" {
				t.Fatal("invalid capture accepted")
			}
			if host.writes.Load() != 0 {
				t.Fatal("invalid capture wrote account")
			}
		})
	}
}

func TestFlowWireLockDuringConfirmationStopsWrite(t *testing.T) {
	r, host, _ := flowWireRig(t)
	prepared := flowMustPrepare(t, r, "login", "capture")
	capture := flowAction(prepared, "capture")
	capture.Flow.Values = map[string]string{"username": "synthetic-user", "password": "Synthetic-Value"}
	if out := r.s.Handle(context.Background(), capture); out.Type != "native-flow-captured" {
		t.Fatal(out.Code)
	}
	host.beforeConfirm = func() { _ = r.b.Lock(context.Background()) }
	decide := flowAction(prepared, "decide")
	decide.Flow.Decision = "update"
	decide.Flow.Outcome = "success-likely"
	if out := r.s.Handle(context.Background(), decide); out.Type != "native-error" || host.writes.Load() != 0 {
		t.Fatal("lock during confirmation wrote account")
	}
}

func TestFlowWireGenerationReplayAndSessionIsolation(t *testing.T) {
	r, _, generator := flowWireRig(t)
	prepared := flowMustPrepare(t, r, "registration", "generate")
	generate := flowAction(prepared, "generate")
	if out := r.s.Handle(context.Background(), generate); out.Type != "native-flow-generated" {
		t.Fatal(out.Code)
	}
	if out := r.s.Handle(context.Background(), generate); out.Code != "replayed" || generator.calls != 1 {
		t.Fatal("generation replay accepted")
	}
	other, err := r.b.NewSession(Principal{Room: "developer", ExtensionOrigin: extension, Profile: "other-profile"})
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	other.Handle(context.Background(), request("native-associate"))
	if out := other.Handle(context.Background(), generate); out.Code != "replayed" {
		t.Fatal("operation crossed session")
	}
}

func TestFlowWireCompletedPrepareRequestDoesNotCancelOperation(t *testing.T) {
	r, _, _ := flowWireRig(t)
	ctx, cancel := context.WithCancel(context.Background())
	prepared := r.s.Handle(ctx, flowPrepare("registration", "generate"))
	cancel()
	if prepared.Type != "native-flow-approved" {
		t.Fatal(prepared.Code)
	}
	if out := r.s.Handle(context.Background(), flowAction(prepared, "generate")); out.Type != "native-flow-generated" {
		t.Fatal("completed preparation cancelled operation", out.Code)
	}
}

type flowBlockingGenerator struct{ started chan struct{} }

func (g *flowBlockingGenerator) Words(ctx context.Context, _ int) ([]string, error) {
	close(g.started)
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestFlowWireRequestCancellationAndSessionCloseStopGeneration(t *testing.T) {
	for _, cause := range []string{"request-cancel", "session-close"} {
		t.Run(cause, func(t *testing.T) {
			r, host, _ := flowWireRig(t)
			generator := &flowBlockingGenerator{started: make(chan struct{})}
			r.b.config.Flows.Generator = generator
			prepared := flowMustPrepare(t, r, "registration", "generate")
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			result := make(chan Response, 1)
			go func() { result <- r.s.Handle(ctx, flowAction(prepared, "generate")) }()
			select {
			case <-generator.started:
			case <-ctx.Done():
				t.Fatal("generator did not start")
			}
			if cause == "request-cancel" {
				cancel()
			} else {
				r.s.Close()
			}
			select {
			case out := <-result:
				if out.Type != "native-error" || host.writes.Load() != 0 {
					t.Fatal("cancelled generation returned values or wrote account")
				}
			case <-time.After(time.Second):
				t.Fatal("generation ignored cancellation")
			}
		})
	}
}

func TestFlowWireStrictDecoderRejectsExtrasMissingFieldsAndRoleSwap(t *testing.T) {
	valid := flowPrepare("password-change", "generate")
	data, err := json.Marshal(valid)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = DecodeRequest(data); err != nil {
		t.Fatal("valid flow envelope rejected")
	}
	for _, mutate := range []func(map[string]any){
		func(m map[string]any) { m["itemId"] = "page-selected-account" },
		func(m map[string]any) { m["flow"].(map[string]any)["secret"] = "leak" },
		func(m map[string]any) { delete(m["flow"].(map[string]any), "authFlow") },
		func(m map[string]any) { m["flow"].(map[string]any)["authFlow"] = "login" },
		func(m map[string]any) { m["flow"].(map[string]any)["context"].(map[string]any)["privateContext"] = nil },
		func(m map[string]any) {
			m["flow"].(map[string]any)["plan"].(map[string]any)["assignments"].([]any)[0].(map[string]any)["role"] = "otp"
		},
	} {
		var object map[string]any
		if json.Unmarshal(data, &object) != nil {
			t.Fatal("fixture decode")
		}
		mutate(object)
		changed, err := json.Marshal(object)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = DecodeRequest(changed); err == nil {
			t.Fatal("invalid flow envelope accepted")
		}
	}
	duplicate := []byte(`{"version":"passsman/1","type":"native-flow","requestId":"one","flow":{"action":"capture","action":"generate"}}`)
	if _, err = DecodeRequest(duplicate); err == nil {
		t.Fatal("duplicate flow action accepted")
	}
}
