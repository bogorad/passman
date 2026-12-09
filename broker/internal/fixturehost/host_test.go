package fixturehost

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	broker "passsman/broker"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const testExtension = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"
const testOrigin = "http://127.0.0.1:4312"

func environment(t *testing.T) map[string]string {
	t.Helper()
	return map[string]string{"PASSSMAN_FIXTURE_MODE": "synthetic-only", "PASSSMAN_FIXTURE_EXTENSION_ORIGIN": testExtension, "PASSSMAN_FIXTURE_ORIGIN": testOrigin, "PASSSMAN_FIXTURE_TMPDIR": t.TempDir()}
}

func framedHost(t *testing.T, mode Mode, env map[string]string) func(broker.Request) broker.Response {
	t.Helper()
	client, host := net.Pipe()
	done := make(chan int, 1)
	go func() {
		done <- Run(mode, []string{"test-host", testExtension}, func(key string) string { return env[key] }, host)
	}()
	if err := client.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = client.Close()
		select {
		case code := <-done:
			if code != 0 {
				t.Errorf("fixture exited %d", code)
			}
		case <-time.After(2 * time.Second):
			t.Error("fixture did not stop")
		}
		entries, err := os.ReadDir(env["PASSSMAN_FIXTURE_TMPDIR"])
		if err != nil || len(entries) != 0 {
			t.Error("fixture pending directory not cleaned")
		}
	})
	sequence := 0
	return func(q broker.Request) broker.Response {
		t.Helper()
		sequence++
		q.Version = broker.Version
		q.RequestID = fmt.Sprintf("request-%d", sequence)
		if err := broker.WriteFrame(client, q); err != nil {
			t.Fatal(err)
		}
		for {
			data, err := broker.ReadFrame(client)
			if err != nil {
				t.Fatal(err)
			}
			var response broker.Response
			if err = json.Unmarshal(data, &response); err != nil {
				t.Fatal(err)
			}
			// Skip the broker-initiated native-state push.
			if response.Type == "native-state" {
				continue
			}
			return response
		}
	}
}

func target() broker.BrowserContext {
	document := "synthetic-document"
	return broker.BrowserContext{DocumentIdentity: broker.DocumentIdentity{DocumentID: &document, RegisteredNonce: "synthetic-nonce", NavigationEpoch: 1, TopOrigin: testOrigin, FrameOrigin: testOrigin}, TabID: 1, FrameID: 0}
}
func loginPlan(id string) broker.FillPlan {
	c := target()
	return broker.FillPlan{OperationIdentity: broker.OperationIdentity{OperationID: id, PlanDigest: "synthetic-digest"}, GroupHandle: "login", Revision: 1, Document: c.DocumentIdentity, Operation: "login", Assignments: []broker.Assignment{{Handle: "username", Role: "username", Source: "username"}, {Handle: "password", Role: "current-password", Source: "saved-password"}}, Overwrite: "empty-only"}
}
func login(t *testing.T, send func(broker.Request) broker.Response, id string) map[string]string {
	t.Helper()
	c := target()
	p := loginPlan(id)
	a := send(broker.Request{Type: "native-approve", Context: &c, FrameURL: c.FrameOrigin + "/login", Plan: &p, ItemID: "fixture-account"})
	if a.Type != "native-approved" {
		t.Fatal("approval", a.Code)
	}
	out := send(broker.Request{Type: "native-release", Context: &c, FrameURL: c.FrameOrigin + "/login", Operation: &p.OperationIdentity, GrantID: a.GrantID})
	if out.Type != "native-released" {
		t.Fatal("release", out.Code)
	}
	return out.Values
}
func flowAction(prepared broker.Response, action string) broker.Request {
	c := prepared.Grant.Binding.BrowserContext
	id := prepared.Grant.OperationIdentity
	return broker.Request{Type: "native-flow", Flow: &broker.FlowCommand{Action: action, Context: &c, Operation: &id, GrantID: prepared.GrantID}}
}

func TestAlwaysYesIgnoresDenialFlagsAndWritesSyntheticAccount(t *testing.T) {
	for _, flow := range []string{"registration", "password-change", "login"} {
		t.Run(flow, func(t *testing.T) {
			env := environment(t)
			for _, key := range []string{"UNLOCK", "APPROVAL", "CONFIRM", "EMBEDDING"} {
				env["PASSSMAN_FIXTURE_"+key] = "deny"
			}
			send := framedHost(t, AlwaysYes, env)
			if out := send(broker.Request{Type: "native-associate"}); out.Type != "native-status" || out.Lock.Locked {
				t.Fatal("initial lock")
			}
			if out := send(broker.Request{Type: "native-unlock"}); out.Code != "unsupported-operation" {
				t.Fatal("standalone unlock accepted", out.Code)
			}
			if values := login(t, send, "initial-login"); values["password"] != "synthetic-password-no-account" {
				t.Fatal("unexpected initial account")
			}
			c := target()
			p := loginPlan("flow")
			purpose := "capture"
			if flow != "login" {
				purpose = "generate"
				p.Operation = "generate-new-password"
				p.Assignments = []broker.Assignment{{Handle: "new", Role: "new-password", Source: "generated-password"}, {Handle: "confirmation", Role: "confirm-new-password", Source: "generated-password"}}
				if flow == "password-change" {
					p.Operation = "change-password"
					p.Assignments = append([]broker.Assignment{{Handle: "old", Role: "current-password", Source: "saved-password"}}, p.Assignments...)
				}
			}
			prepared := send(broker.Request{Type: "native-flow", Flow: &broker.FlowCommand{Action: "prepare", Context: &c, Plan: &p, AuthFlow: flow, Purpose: purpose}})
			if prepared.Type != "native-flow-approved" {
				t.Fatal("flow approval", prepared.Code)
			}
			values := map[string]string{"username": "synthetic-user", "password": "synthetic-captured-no-account"}
			expected := values["password"]
			if purpose == "generate" {
				generated := send(flowAction(prepared, "generate"))
				if generated.Type != "native-flow-generated" {
					t.Fatal("generation", generated.Code)
				}
				values = generated.Values
				expected = values["new"]
				if !strings.HasPrefix(expected, "Synthetic") || !strings.HasSuffix(expected, "-Fixture-Words") || values["confirmation"] != expected {
					t.Fatal("non-synthetic generation")
				}
			}
			capture := flowAction(prepared, "capture")
			capture.Flow.Values = values
			if out := send(capture); out.Type != "native-flow-captured" {
				t.Fatal("capture", out.Code)
			}
			decision := flowAction(prepared, "decide")
			decision.Flow.Decision = "update"
			if flow == "registration" {
				decision.Flow.Decision = "save"
			}
			decision.Flow.Outcome = "outcome-unknown"
			if out := send(decision); out.Type != "native-flow-decided" || out.Flow.State != "committed" {
				t.Fatal("confirmation", out.Code)
			}
			if values := login(t, send, "read-back"); values["password"] != expected {
				t.Fatal("saved synthetic account was not read back")
			}
		})
	}
}

func TestConfiguredFixtureKeepsDenyControls(t *testing.T) {
	for _, denial := range []string{"unlock", "approval", "confirmation"} {
		t.Run(denial, func(t *testing.T) {
			env := environment(t)
			if denial != "unlock" {
				env["PASSSMAN_FIXTURE_UNLOCK"] = "allow"
			}
			if denial != "approval" {
				env["PASSSMAN_FIXTURE_APPROVAL"] = "allow"
			}
			send := framedHost(t, Configured, env)
			send(broker.Request{Type: "native-associate"})
			c := target()
			p := loginPlan("denied-flow")
			if denial != "confirmation" {
				if out := send(broker.Request{Type: "native-approve", Context: &c, FrameURL: c.FrameOrigin + "/login", Plan: &p, ItemID: "fixture-account"}); out.Code != "denied" {
					t.Fatal("default approval or PIN accepted")
				}
				return
			}
			prepared := send(broker.Request{Type: "native-flow", Flow: &broker.FlowCommand{Action: "prepare", Context: &c, Plan: &p, AuthFlow: "login", Purpose: "capture"}})
			if prepared.Type != "native-flow-approved" {
				t.Fatal(prepared.Code)
			}
			capture := flowAction(prepared, "capture")
			capture.Flow.Values = map[string]string{"username": "synthetic-user", "password": "synthetic-rejected"}
			if out := send(capture); out.Type != "native-flow-captured" {
				t.Fatal(out.Code)
			}
			decision := flowAction(prepared, "decide")
			decision.Flow.Decision = "update"
			decision.Flow.Outcome = "outcome-unknown"
			if out := send(decision); out.Type != "native-flow-decided" || out.Flow.State != "discarded" {
				t.Fatal("default confirmation accepted", out.Code)
			}
			if values := login(t, send, "read-back"); values["password"] != "synthetic-password-no-account" {
				t.Fatal("denied confirmation changed account")
			}
		})
	}
}

func TestShimRejectsWrongIdentityOriginAndDelay(t *testing.T) {
	for _, tc := range []struct{ key, value string }{
		{"PASSSMAN_FIXTURE_MODE", ""}, {"PASSSMAN_FIXTURE_EXTENSION_ORIGIN", "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/"}, {"PASSSMAN_FIXTURE_ORIGIN", "https://example.test"}, {"PASSSMAN_FIXTURE_ORIGIN", testOrigin + "/login"}, {"PASSSMAN_FIXTURE_TMPDIR", ""}, {"PASSSMAN_E2E_CONFIRM_DELAY_MS", "-1"}, {"PASSSMAN_E2E_CONFIRM_DELAY_MS", "2001"}, {"PASSSMAN_E2E_CONFIRM_DELAY_MS", "not-a-number"},
	} {
		t.Run(tc.key+tc.value, func(t *testing.T) {
			env := environment(t)
			env[tc.key] = tc.value
			client, host := net.Pipe()
			defer client.Close()
			defer host.Close()
			if code := Run(AlwaysYes, []string{"shim", testExtension}, func(key string) string { return env[key] }, host); code != 2 {
				t.Fatalf("invalid setup accepted: %d", code)
			}
		})
	}
}

func TestSyntheticConfirmationDelayIsCancellableAndMarked(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "confirmation-started")
	host := &fixtureAccount{origin: testOrigin, confirm: true, confirmDelay: time.Second, confirmMarker: marker}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if yes, err := host.ConfirmPending(ctx, broker.PendingMetadata{}, "save"); yes || err == nil {
		t.Fatal("cancelled confirmation accepted")
	}
	data, err := os.ReadFile(marker)
	if err != nil || string(data) != "synthetic-confirmation-started\n" {
		t.Fatal("confirmation marker")
	}
}

func TestFixtureHostReleasesIdentifierWithoutApproval(t *testing.T) {
	send := framedHost(t, AlwaysYes, environment(t))
	if send(broker.Request{Type: "native-associate"}).Type != "native-status" {
		t.Fatal("associate")
	}
	c := target()
	out := send(broker.Request{Type: "native-release-identifier", Context: &c, FrameURL: c.FrameOrigin + "/login", ItemID: "fixture-account"})
	if out.Type != "native-identifier" || out.Value != "synthetic-user" {
		t.Fatalf("%+v", out)
	}
	if out.Grant != nil || out.Values != nil {
		t.Fatalf("identifier release carried a secret: %+v", out)
	}
}

func TestFixtureHostAnswersAskJevAndKeepsMappings(t *testing.T) {
	send := framedHost(t, Configured, environment(t))
	if send(broker.Request{Type: "native-associate"}).Type != "native-status" {
		t.Fatal("associate")
	}
	c := target()
	form := broker.JevForm{Title: "Sign in", Submit: "Go", Inputs: []broker.JevInput{
		{Index: 1, Tag: "input", Type: "search", Name: "q", Flags: []string{"search"}},
		{Index: 2, Tag: "input", Type: "text", Name: "cc", Label: "Customer code", InContainer: true, Flags: []string{}},
		{Index: 3, Tag: "input", Type: "password", Name: "kk", Label: "Key", InContainer: true, Flags: []string{}},
	}}
	out := send(broker.Request{Type: "native-ask-jev", Context: &c, Form: &form})
	if out.Type != "native-jev" || out.Jev == nil || out.Jev.Username == nil || *out.Jev.Username != 2 || out.Jev.Password == nil || *out.Jev.Password != 3 {
		t.Fatalf("%+v", out)
	}
	// A form with no usable input gives the fixed code.
	empty := broker.JevForm{Inputs: []broker.JevInput{{Index: 1, Tag: "input", Type: "search", Flags: []string{"search"}}}}
	if out := send(broker.Request{Type: "native-ask-jev", Context: &c, Form: &empty}); out.Code != "jev-no-fields" {
		t.Fatalf("%+v", out)
	}
	exp := int64(2_000_000_000_000)
	path := "/login"
	mapping := broker.MappingDefinition{ID: "jev-username-1", Rule: broker.MappingRule{Version: 1, ExactOrigin: testOrigin, PathPrefix: &path, FieldFingerprint: "f", ExpectedRole: "username", UniqueMatch: true, Explanation: "e", ExpiresAt: &exp},
		Selector: "#u", Fixtures: broker.MappingFixtures{Positive: "p", Negative: "n"}, ReviewedAt: 1, Enabled: true}
	if out := send(broker.Request{Type: "native-mapping-put", Mapping: &mapping}); out.Type != "native-mapping-saved" {
		t.Fatalf("%+v", out)
	}
	list := send(broker.Request{Type: "native-mappings-list", Origin: testOrigin})
	// The Response type does not decode the items. The broker tests read them.
	if list.Type != "native-mappings" {
		t.Fatalf("%+v", list)
	}
	if out := send(broker.Request{Type: "native-mapping-delete", MappingID: "jev-username-1"}); out.Type != "native-mapping-deleted" {
		t.Fatalf("%+v", out)
	}
}
