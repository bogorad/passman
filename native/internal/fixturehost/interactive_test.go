package fixturehost

import (
	"context"
	"net"
	"os"
	broker "passsman/native"
	"path/filepath"
	"testing"
)

func TestInteractivePINRequiresExactSyntheticValue(t *testing.T) {
	for _, value := range []string{"123456", "654321", "12345", "1234567", "abcdef", ""} {
		allowed, err := (interactivePIN{}).Verify(context.Background(), []byte(value))
		if err != nil || allowed != (value == "123456") {
			t.Fatal("incorrect synthetic PIN verification result")
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if allowed, err := (interactivePIN{}).Verify(ctx, []byte("123456")); allowed || err == nil {
		t.Fatal("cancelled PIN verification accepted")
	}
}

func TestInteractiveHostRequiresSyntheticSetupAndExecutableDialog(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	nonExecutable := filepath.Join(t.TempDir(), "not-executable")
	if err = os.WriteFile(nonExecutable, []byte("synthetic fixture\n"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ key, value string }{
		{"PASSSMAN_INTERACTIVE_ZENITY", ""},
		{"PASSSMAN_INTERACTIVE_ZENITY", "zenity"},
		{"PASSSMAN_INTERACTIVE_ZENITY", nonExecutable},
		{"PASSSMAN_FIXTURE_MODE", ""},
		{"PASSSMAN_FIXTURE_TMPDIR", ""},
		{"PASSSMAN_FIXTURE_ORIGIN", "https://example.test"},
		{"PASSSMAN_FIXTURE_ROOM", "corporate"},
		{"GDK_BACKEND", "unknown"},
	} {
		t.Run(tc.key+tc.value, func(t *testing.T) {
			env := environment(t)
			env["PASSSMAN_INTERACTIVE_ZENITY"] = executable
			env[tc.key] = tc.value
			client, host := net.Pipe()
			defer client.Close()
			defer host.Close()
			if code := Run(Interactive, []string{"interactive-host", testExtension}, func(key string) string { return env[key] }, host); code != 2 {
				t.Fatalf("invalid interactive setup accepted: %d", code)
			}
		})
	}
}

func TestInteractiveHostNeverUsesAutomaticAllowFlags(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	env := environment(t)
	// The test executable rejects Zenity arguments. Failure to show a dialog
	// must deny even when every automatic fixture approval flag says allow.
	env["PASSSMAN_INTERACTIVE_ZENITY"] = executable
	for _, key := range []string{"UNLOCK", "APPROVAL", "CONFIRM", "EMBEDDING"} {
		env["PASSSMAN_FIXTURE_"+key] = "allow"
	}
	send := framedHost(t, Interactive, env)
	if out := send(broker.Request{Type: "native-associate"}); out.Type != "native-status" || !out.Lock.Locked {
		t.Fatal("interactive host did not start vault-locked")
	}
	if out := send(broker.Request{Type: "native-unlock"}); out.Code != "unsupported-operation" {
		t.Fatal("interactive host accepted standalone unlock")
	}
	c := target()
	p := loginPlan("failed-dialog")
	if out := send(broker.Request{Type: "native-approve", Context: &c, Plan: &p, ItemID: "fixture-account"}); out.Type == "native-approved" || out.GrantID != "" || len(out.Values) != 0 {
		t.Fatal("dialog failure released an approval or values")
	}
	if out := send(broker.Request{Type: "native-status"}); out.Type != "native-status" || !out.Lock.Locked {
		t.Fatal("dialog failure unlocked the vault")
	}
}
