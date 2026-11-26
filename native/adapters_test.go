package broker

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const syntheticItemID = "018f2e42-aaaa-7bbb-8ccc-0123456789ab"

// The test binary itself provides an actual subprocess. No shell mock, live
// vault, current PIN, service or installed profile is used by these checks.
func TestMain(m *testing.M) {
	if os.Getenv("PASSSMAN_COMMAND_FIXTURE") == "1" {
		os.Exit(commandFixture())
	}
	os.Exit(m.Run())
}
func commandFixture() int {
	args := os.Args[1:]
	dir := os.Getenv("PASSSMAN_COMMAND_DIR")
	f, err := os.OpenFile(filepath.Join(dir, "calls"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return 91
	}
	_ = json.NewEncoder(f).Encode(args)
	_ = f.Close()
	if len(args) == 0 {
		return 92
	}
	if args[0] == "verify" {
		data, _ := io.ReadAll(os.Stdin)
		defer clear(data)
		if string(data) == "123456" {
			return 0
		}
		return 1
	}
	if strings.HasPrefix(args[0], "--") {
		if os.Getenv("PASSSMAN_COMMAND_DENY") == "1" {
			return 1
		}
		if args[0] == "--password" || args[0] == "--entry" {
			fmt.Fprintln(os.Stdout, "123456")
			return 0
		}
		if args[0] == "--list" {
			data, _ := io.ReadAll(os.Stdin)
			rows := strings.Split(string(data), "\n")
			if len(rows) < 2 {
				return 1
			}
			fmt.Fprintln(os.Stdout, rows[0])
			return 0
		}
		if args[0] == "--question" {
			return 0
		}
		return 93
	}
	state := filepath.Join(dir, "unlocked")
	switch args[0] {
	case "unlock":
		if err := os.WriteFile(state, []byte("fixture"), 0600); err != nil {
			return 1
		}
		return 0
	case "lock":
		_ = os.Remove(state)
		return 0
	case "unlocked":
		if _, err := os.Stat(state); err != nil {
			return 1
		}
		return 0
	case "list":
		if len(args) != 2 || args[1] != "--raw" {
			return 94
		}
		if _, err := os.Stat(state); err != nil {
			return 1
		}
		if custom := os.Getenv("PASSSMAN_COMMAND_LIST"); custom != "" {
			fmt.Fprint(os.Stdout, custom)
			return 0
		}
		fmt.Fprintf(os.Stdout, `[{"id":%q,"name":"Synthetic account","user":"synthetic-user","folder":null,"uris":[%q],"type":"Login"}]`, syntheticItemID, fixtureOrigin+"/login")
		return 0
	case "get":
		if len(args) != 4 || args[2] != "--" || args[3] != syntheticItemID {
			return 95
		}
		if _, err := os.Stat(state); err != nil {
			return 1
		}
		switch args[1] {
		case "--field=username":
			fmt.Fprintln(os.Stdout, " synthetic-user ")
		case "--field=password":
			fmt.Fprintln(os.Stdout, "  synthetic\npassword  ")
		default:
			return 96
		}
		return 0
	case "oversize":
		fmt.Fprint(os.Stdout, strings.Repeat("x", 10_000))
		return 0
	case "failure":
		fmt.Fprint(os.Stderr, "synthetic-sensitive-diagnostic")
		return 1
	default:
		return 97
	}
}
func fixtureCommand(t *testing.T) Command {
	t.Helper()
	dir := t.TempDir()
	return Command{Path: os.Args[0], Environment: []string{"PASSSMAN_COMMAND_FIXTURE=1", "PASSSMAN_COMMAND_DIR=" + dir}, Timeout: 5 * time.Second}
}
func TestRBWAdapterUsesMetadataThenExactFields(t *testing.T) {
	command := fixtureCommand(t)
	cache := filepath.Join(t.TempDir(), "encrypted-cache")
	if err := os.WriteFile(cache, []byte("synthetic ciphertext"), 0600); err != nil {
		t.Fatal(err)
	}
	r := &RBWBackend{Command: command, CachePath: cache}
	ctx := context.Background()
	if _, err := r.Matches(ctx, fixtureOrigin); err == nil {
		t.Fatal("locked metadata allowed")
	}
	if err := r.Unlock(ctx); err != nil {
		t.Fatal(err)
	}
	items, err := r.Matches(ctx, fixtureOrigin)
	if err != nil || len(items) != 1 || items[0].ID != syntheticItemID {
		t.Fatalf("metadata: %v %v", items, err)
	}
	values, err := r.Extract(ctx, syntheticItemID, []string{"username", "saved-password"})
	if err != nil {
		t.Fatal(err)
	}
	if values["username"] != " synthetic-user " || values["saved-password"] != "  synthetic\npassword  " {
		t.Fatal("adapter transformed credential")
	}
	clear(values)
	if _, err := r.Extract(ctx, "name-that-might-fuzzily-match", []string{"saved-password"}); err == nil {
		t.Fatal("non-ID selection allowed")
	}
	if _, err := r.Extract(ctx, syntheticItemID, []string{"otp"}); err == nil {
		t.Fatal("implicit TOTP generation")
	}
	if err := r.Lock(ctx); err != nil {
		t.Fatal(err)
	}
	if r.Ready(ctx) {
		t.Fatal("lock not reflected")
	}
	if _, err := r.Extract(ctx, syntheticItemID, []string{"saved-password"}); err == nil {
		t.Fatal("locked extraction")
	}
}
func TestRealAdaptersDoNotExtractOnHostDeny(t *testing.T) {
	command := fixtureCommand(t)
	cache := filepath.Join(t.TempDir(), "cache")
	if err := os.WriteFile(cache, []byte("synthetic encrypted db"), 0600); err != nil {
		t.Fatal(err)
	}
	backend := &RBWBackend{Command: command, CachePath: cache}
	uiCommand := command
	uiCommand.Environment = append(append([]string{}, command.Environment...), "PASSSMAN_COMMAND_DENY=1")
	ui := &HostUI{Command: uiCommand}
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Attempts: &MemoryAttempts{}, FixtureStandaloneUnlock: true, FixtureItemIDs: true}, backend, &testPIN{version: "v1", allow: true}, ui)
	if err != nil {
		t.Fatal(err)
	}
	s, err := b.NewSession(Principal{Room: "internet", ExtensionOrigin: extension, Profile: "p"})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Handle(context.Background(), request("native-associate"))
	out := s.Handle(context.Background(), request("native-unlock"))
	if out.Type != "native-status" {
		t.Fatal("unlock")
	}
	c := target()
	p := plan(c)
	q := request("native-approve")
	q.Context = &c
	q.Plan = &p
	q.ItemID = syntheticItemID
	if out = s.Handle(context.Background(), q); out.Code != "denied" {
		t.Fatalf("host deny: %+v", out)
	}
	dir := strings.TrimPrefix(command.Environment[1], "PASSSMAN_COMMAND_DIR=")
	data, err := os.ReadFile(filepath.Join(dir, "calls"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), `"get"`) {
		t.Fatal("backend get happened before approval")
	}
}
func TestHostDialogAndExistingPINHelperAdapters(t *testing.T) {
	command := fixtureCommand(t)
	ui := &HostUI{Command: command}
	pin := HelperPIN{Executable: command.Path, Prompt: ui.PromptPIN}
	// HelperPIN normally inherits only the host process environment. Set the
	// test sentinel for this synthetic child; no PIN bytes enter that environment.
	t.Setenv("PASSSMAN_COMMAND_FIXTURE", "1")
	t.Setenv("PASSSMAN_COMMAND_DIR", strings.TrimPrefix(command.Environment[1], "PASSSMAN_COMMAND_DIR="))
	ok, err := pin.PromptAndVerify(context.Background())
	if err != nil || !ok {
		t.Fatal("PIN helper adapter")
	}
	c := target()
	c.TopOrigin = "https://parent.example.test"
	p := plan(c)
	a, err := ui.Approve(context.Background(), Principal{Room: "developer"}, c, p, Item{ID: syntheticItemID, Label: "Account <not markup>", Origin: fixtureOrigin, Revision: "one"})
	if err != nil || !a.AllowOnce || !a.AllowEmbedding || a.ItemID != syntheticItemID {
		t.Fatal("host selection")
	}
}
func TestCommandBoundsAndRedactsFailures(t *testing.T) {
	command := fixtureCommand(t)
	if _, err := command.Run(context.Background(), []string{"oversize"}, nil, 20); err == nil {
		t.Fatal("unbounded output")
	}
	if _, err := command.Run(context.Background(), []string{"failure"}, nil, 20); err == nil || strings.Contains(err.Error(), "sensitive") {
		t.Fatal("stderr was exposed")
	}
	command.Path = "relative-command"
	if _, err := command.Run(context.Background(), []string{}, nil, 20); err == nil {
		t.Fatal("relative command allowed")
	}
}
func TestAmbientSecretEnvironmentExcluded(t *testing.T) {
	env := NonSecretEnvironment([]string{"HOME=/host", "WAYLAND_DISPLAY=wayland-0", "XAUTHORITY=/host/xauthority", "SECRET_TOKEN=secret", "RBW_AGENT=/tmp/forged", "LD_PRELOAD=/tmp/forged", "PIN=123456"})
	if len(env) != 3 {
		t.Fatal("ambient secret/control environment retained")
	}
}

func TestHostFlowAndPendingDialogsRequireApproval(t *testing.T) {
	for _, deny := range []bool{false, true} {
		command := fixtureCommand(t)
		if deny {
			command.Environment = append(command.Environment, "PASSSMAN_COMMAND_DENY=1")
		}
		ui := &HostUI{Command: command}
		c := target()
		p := plan(c)
		items := []Item{{ID: syntheticItemID, Label: "Synthetic account", Origin: fixtureOrigin, Revision: "one"}}
		a, err := ui.ApproveFlow(context.Background(), Principal{Room: "internet"}, c, p, "login", "capture", items)
		if err != nil || a.AllowOnce == deny {
			t.Fatal("flow decision", err)
		}
		pending := PendingMetadata{Flow: "login", Binding: PendingBinding{Principal: Principal{Room: "internet"}, Context: c}}
		for _, action := range []string{"save", "update", "discard"} {
			allow, err := ui.ConfirmPending(context.Background(), pending, action)
			if err != nil || allow == deny {
				t.Fatal("pending decision", action, err)
			}
		}
		if allow, err := ui.ConfirmPending(context.Background(), pending, "unknown"); err == nil || allow {
			t.Fatal("invalid pending action accepted")
		}
		dir := strings.TrimPrefix(command.Environment[1], "PASSSMAN_COMMAND_DIR=")
		data, err := os.ReadFile(filepath.Join(dir, "calls"))
		if err != nil {
			t.Fatal(err)
		}
		var calls [][]string
		for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
			var args []string
			if err := json.Unmarshal([]byte(line), &args); err != nil {
				t.Fatal(err)
			}
			calls = append(calls, args)
		}
		if len(calls) != 4 || !strings.Contains(strings.Join(calls[0], "\n"), "Purpose: capture\nAccount flow: login") {
			t.Fatal("flow purpose or prompt count")
		}
		for _, call := range calls[1:] {
			text := strings.Join(call, "\n")
			for _, want := range []string{"--question", "--ok-label=_ALLOW", "--cancel-label=_DENY", "Workspace: internet", "Recipient: " + c.FrameOrigin, "website outcome has not been verified"} {
				if !strings.Contains(text, want) {
					t.Fatal("confirmation missing context", want)
				}
			}
			if strings.Contains(text, "--entry") || strings.Contains(text, "--password") {
				t.Fatal("confirmation repeated PIN")
			}
		}
	}
}

func TestFirstHostDialogCombinesMaskedVaultPINAndApproval(t *testing.T) {
	command := fixtureCommand(t)
	ui := &HostUI{Command: command}
	c := target()
	p := plan(c)
	item := Item{ID: syntheticItemID, Label: "Synthetic account", Origin: fixtureOrigin, Revision: "one"}
	a, pin, err := ui.ApproveUnlock(context.Background(), Principal{Room: "internet"}, c, p, "password-reset", "generate", item)
	if err != nil || !a.AllowOnce || string(pin) != "123456" {
		t.Fatal("combined dialog", err)
	}
	clear(pin)
	if a, err := ui.Approve(context.Background(), Principal{Room: "internet"}, c, p, item); err != nil || !a.AllowOnce || a.ItemID != syntheticItemID {
		t.Fatal("later dialog", err)
	}
	dir := strings.TrimPrefix(command.Environment[1], "PASSSMAN_COMMAND_DIR=")
	data, err := os.ReadFile(filepath.Join(dir, "calls"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 2 {
		t.Fatal("unexpected dialog count")
	}
	var calls [2][]string
	for i := range calls {
		if err = json.Unmarshal([]byte(lines[i]), &calls[i]); err != nil {
			t.Fatal(err)
		}
	}
	first := strings.Join(calls[0], "\n")
	later := strings.Join(calls[1], "\n")
	for _, want := range []string{"--entry", "--hide-text", "--ok-label=_ALLOW", "--cancel-label=_DENY", "separate six-digit vault PIN", "Purpose: generate", "Account flow: password-reset", "Account: Synthetic account"} {
		if !strings.Contains(first, want) {
			t.Fatal("combined dialog missing", want)
		}
	}
	if strings.Contains(first, "123456") || strings.Contains(later, "--entry") || strings.Contains(later, "--hide-text") || !strings.Contains(later, "--ok-label=_ALLOW ONCE") {
		t.Fatal("PIN leaked or requested again")
	}
	if !strings.Contains(later, "Account: Synthetic account") || strings.Contains(later, "--list") || strings.Contains(first, "choose the account") {
		t.Fatal("approval did not show the selected item or showed a chooser")
	}
}
func TestSeparateVaultPINUsesConfiguredVerifierAndRejectsDesktopAuthority(t *testing.T) {
	command := fixtureCommand(t)
	pin := VaultPIN{Command: command, StorePath: "/protected/vault-pin"}
	if ok, err := pin.Verify(context.Background(), []byte("123456")); err != nil || !ok {
		t.Fatal("separate verifier", err)
	}
	if ok, err := pin.Verify(context.Background(), []byte("654321")); err != nil || ok {
		t.Fatal("wrong vault PIN accepted", err)
	}
	for _, value := range []string{"12345", "1234567", "abcdef"} {
		if ok, err := pin.Verify(context.Background(), []byte(value)); err != nil || ok {
			t.Fatal("non-six-digit vault PIN accepted")
		}
	}
	desktop := pin
	desktop.Command.Path = "/protected/desktop-pin"
	if _, err := desktop.Verify(context.Background(), []byte("123456")); err == nil {
		t.Fatal("desktop helper reused")
	}
	desktop = pin
	desktop.StorePath = "/protected/screen-unlock-pin"
	if _, err := desktop.Verify(context.Background(), []byte("123456")); err == nil {
		t.Fatal("desktop store reused")
	}
	dir := strings.TrimPrefix(command.Environment[1], "PASSSMAN_COMMAND_DIR=")
	data, err := os.ReadFile(filepath.Join(dir, "calls"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "123456") || strings.Contains(string(data), "654321") {
		t.Fatal("vault PIN in arguments")
	}
}
