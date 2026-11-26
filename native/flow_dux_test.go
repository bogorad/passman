package broker

import (
	"context"
	"testing"
	"time"
)

// firstFlowRig is yellow: rbw unlocked, PIN not given.
func firstFlowRig(t *testing.T) (*rig, *flowHostFixture, *syntheticDiceware, *flowPINFixture) {
	t.Helper()
	r, host, generator := flowWireRig(t)
	r.b.ExpirePIN()
	pin := &flowPINFixture{}
	r.b.pin = pin
	return r, host, generator, pin
}

func TestFlowFirstRequestUsesOneDuxPromptWithPINBeforeGenerationOrCapture(t *testing.T) {
	for _, purpose := range []string{"generate", "capture"} {
		t.Run(purpose, func(t *testing.T) {
			r, host, generator, pin := firstFlowRig(t)
			flow := "password-reset"
			if purpose == "capture" {
				flow = "login"
			}
			r.dux.before = func() {
				if generator.calls != 0 || r.backend.Reads != 0 {
					t.Error("credential access preceded the Dux prompt")
				}
			}
			prepared := flowMustPrepare(t, r, flow, purpose)
			if r.dux.calls.Load() != 1 || pin.checks != 1 || host.approvals != 0 || !r.pinAuthorized() || !r.dux.lastPrompt().PINRequired {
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
	r, host, _, pin := firstFlowRig(t)
	flowMustPrepare(t, r, "password-reset", "generate")
	r.clock.add(2 * time.Hour)
	next := flowPrepare("login", "capture")
	next.Flow.Plan.OperationID = "later-operation"
	host.allow = false
	if out := r.s.Handle(context.Background(), next); out.Code != "denied" {
		t.Fatal("later host denial ignored", out.Code)
	}
	if r.dux.calls.Load() != 1 || pin.checks != 1 || host.approvals != 1 || !r.pinAuthorized() {
		t.Fatal("later approval repeated PIN or ended authorization")
	}
}

func TestFlowFirstRequestDenialAndWrongPINCannotGenerateOrCapture(t *testing.T) {
	for _, kind := range []string{"deny", "wrong-pin"} {
		t.Run(kind, func(t *testing.T) {
			r, host, generator, pin := firstFlowRig(t)
			if kind == "deny" {
				r.dux.allow = false
			} else {
				r.dux.pin = "654321"
			}
			if out := r.s.Handle(context.Background(), flowPrepare("password-reset", "generate")); out.Type != "native-error" {
				t.Fatal("rejected first approval succeeded")
			}
			if generator.calls != 0 || r.backend.Reads != 0 || host.writes.Load() != 0 || r.pinAuthorized() {
				t.Fatal("rejected first approval used credentials")
			}
			if kind == "deny" && pin.checks != 0 {
				t.Fatal("denial consumed a PIN attempt")
			}
		})
	}
}

func TestFlowExpirePINRevokesApprovalAndRequiresPINAgain(t *testing.T) {
	r, _, generator, pin := firstFlowRig(t)
	prepared := flowMustPrepare(t, r, "password-reset", "generate")
	r.b.ExpirePIN()
	if out := r.s.Handle(context.Background(), flowAction(prepared, "generate")); out.Type != "native-error" || generator.calls != 0 {
		t.Fatal("PIN expiry retained generated release")
	}
	next := flowPrepare("password-reset", "generate")
	next.Flow.Plan.OperationID = "next-period"
	if out := r.s.Handle(context.Background(), next); out.Type != "native-flow-approved" {
		t.Fatal(out.Code)
	}
	if r.dux.calls.Load() != 2 || pin.checks != 2 {
		t.Fatal("expired authorization did not require the PIN again")
	}
}

func TestFlowExpirePINDuringFirstPromptCancelsPreparation(t *testing.T) {
	r, host, generator, _ := firstFlowRig(t)
	r.dux.before = func() { r.b.ExpirePIN() }
	if out := r.s.Handle(context.Background(), flowPrepare("password-reset", "generate")); out.Type != "native-error" {
		t.Fatal("expiry during the prompt authorized the flow")
	}
	if r.pinAuthorized() || generator.calls != 0 || r.backend.Reads != 0 || host.writes.Load() != 0 {
		t.Fatal("expiry during the prompt released credentials")
	}
}
