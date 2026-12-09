package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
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
	// The broker must run every rbw command without a terminal and with one
	// JSON error object on failure. Only the rbw verbs are checked here; the
	// PIN helper ("verify") is a different program.
	switch args[0] {
	case "unlocked", "list", "get", "code", "sync", "item", "folder", "generate":
		if os.Getenv("RBW_NONINTERACTIVE") != "1" || os.Getenv("RBW_ERROR_FORMAT") != "json" {
			_ = os.WriteFile(filepath.Join(dir, "violation"), []byte("missing RBW_NONINTERACTIVE/RBW_ERROR_FORMAT for "+args[0]), 0600)
			return 90
		}
	}
	// A test can make one rbw command fail with a stable rbw-ng error code.
	if code := os.Getenv("PASSSMAN_COMMAND_STDERR_CODE"); code != "" {
		fmt.Fprintf(os.Stderr, `{"code":%q,"message":"synthetic"}`, code)
		return 1
	}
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
		if os.Getenv("PASSSMAN_COMMAND_LIST_SLOW") != "" {
			time.Sleep(300 * time.Millisecond)
		}
		if custom := os.Getenv("PASSSMAN_COMMAND_LIST"); custom != "" {
			fmt.Fprint(os.Stdout, custom)
			return 0
		}
		fmt.Fprintf(os.Stdout, `[{"id":%q,"name":"Synthetic account","user":"synthetic-user","folder":null,"uris":[%q],"type":"Login"}]`, syntheticItemID, fixtureOrigin+"/login")
		return 0
	case "get":
		// The broker may read item data only with `rbw get --raw -- <id>`. Any
		// other form (`--field=...`, plain `get`) fails the test: the cleanup in
		// fixtureCommand reports the violation file.
		if len(args) != 4 || args[1] != "--raw" || args[2] != "--" || !rbwID.MatchString(args[3]) {
			_ = os.WriteFile(filepath.Join(dir, "violation"), []byte(strings.Join(args, " ")), 0600)
			return 95
		}
		if _, err := os.Stat(state); err != nil {
			return 1
		}
		if id := os.Getenv("PASSSMAN_COMMAND_REPROMPT_ID"); id != "" && args[3] == id {
			// This item asks for the master password again; the non-interactive
			// run fails at once with the stable code instead of opening pinentry.
			fmt.Fprint(os.Stderr, `{"code":"reprompt_required","message":"synthetic"}`)
			return 1
		}
		if slow := os.Getenv("PASSSMAN_COMMAND_GET_SLOW"); slow != "" {
			// Record how many slow gets run at the same time.
			pause, _ := time.ParseDuration(slow)
			mark := filepath.Join(dir, fmt.Sprintf("active-%d", os.Getpid()))
			_ = os.WriteFile(mark, nil, 0600)
			active, _ := filepath.Glob(filepath.Join(dir, "active-*"))
			if f, err := os.OpenFile(filepath.Join(dir, "conc"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600); err == nil {
				fmt.Fprintln(f, len(active))
				_ = f.Close()
			}
			time.Sleep(pause)
			_ = os.Remove(mark)
		}
		if custom := os.Getenv("PASSSMAN_COMMAND_GET"); custom != "" {
			fmt.Fprint(os.Stdout, custom)
			return 0
		}
		if gets := os.Getenv("PASSSMAN_COMMAND_GET_DIR"); gets != "" {
			doc, err := os.ReadFile(filepath.Join(gets, "get-"+args[3]))
			if err != nil {
				return 98
			}
			os.Stdout.Write(doc)
			return 0
		}
		list := syntheticList()
		if custom := os.Getenv("PASSSMAN_COMMAND_LIST"); custom != "" {
			list = custom
		}
		doc, ok := derivedGetDoc(list, args[3])
		if !ok {
			return 98
		}
		fmt.Fprint(os.Stdout, doc)
		return 0
	case "code":
		// The broker must run `rbw code -- <id>` and nothing else.
		if len(args) != 3 || args[1] != "--" || !rbwID.MatchString(args[2]) {
			_ = os.WriteFile(filepath.Join(dir, "violation"), []byte(strings.Join(args, " ")), 0600)
			return 99
		}
		if _, err := os.Stat(state); err != nil {
			return 1
		}
		if os.Getenv("PASSSMAN_COMMAND_CODE_FAIL") != "" {
			return 1
		}
		fmt.Fprint(os.Stdout, os.Getenv("PASSSMAN_COMMAND_CODE"))
		return 0
	case "sync":
		if len(args) != 1 {
			return 96
		}
		if _, err := os.Stat(state); err != nil {
			return 1
		}
		return 0
	case "item":

		return commandItem(dir, state, args)
	case "folder":
		if len(args) != 2 || args[1] != "list" {
			_ = os.WriteFile(filepath.Join(dir, "violation"), []byte(strings.Join(args, " ")), 0600)
			return 88
		}
		if _, err := os.Stat(state); err != nil {
			return 1
		}
		if custom := os.Getenv("PASSSMAN_COMMAND_FOLDERS"); custom != "" {
			fmt.Fprint(os.Stdout, custom)
			return 0
		}
		fmt.Fprint(os.Stdout, "[]")
		return 0
	case "generate":
		if len(args) != 2 {
			return 87
		}
		n, err := strconv.Atoi(args[1])
		if err != nil || n < 1 || n > 1024 {
			return 86
		}
		if custom := os.Getenv("PASSSMAN_COMMAND_GENERATE"); custom != "" {
			fmt.Fprint(os.Stdout, custom)
			return 0
		}
		fmt.Fprint(os.Stdout, strings.Repeat("P", n))
		return 0
	case "block":
		time.Sleep(30 * time.Second)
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
	t.Cleanup(func() {
		if data, err := os.ReadFile(filepath.Join(dir, "violation")); err == nil {
			t.Errorf("rbw was called in a forbidden form: %q", data)
		}
	})
	return Command{
		Path: os.Args[0],
		Environment: []string{
			"PASSSMAN_COMMAND_FIXTURE=1",
			"PASSSMAN_COMMAND_DIR=" + dir,
			// Each child handles one command synchronously. The race runtime's
			// default one-second exit sleep would delay every fixture call.
			"GORACE=atexit_sleep_ms=0",
		},
		Timeout: 5 * time.Second,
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

// derivedGetDoc builds the fake `rbw get --raw` reply for one Login item of the
// list: the saved URIs with no match type, and a username and password. The
// synthetic item keeps blanks around its values. It has no TOTP.
func derivedGetDoc(list, id string) (string, bool) {
	var entries []rbwEntry
	if json.Unmarshal([]byte(list), &entries) != nil {
		return "", false
	}
	for _, e := range entries {
		if e.ID != id || e.Type == nil || *e.Type != "Login" {
			continue
		}
		user, password := "u", "pw"
		if id == syntheticItemID {
			user, password = " synthetic-user ", "  synthetic\npassword  "
		}
		uris := []string{}
		for _, u := range e.URIs {
			uris = append(uris, fmt.Sprintf(`{"uri":%q,"match_type":null}`, u))
		}
		u, _ := json.Marshal(user)
		p, _ := json.Marshal(password)
		return fmt.Sprintf(`{"id":%q,"name":"n","folder":null,"data":{"username":%s,"password":%s,"totp":null,"uris":[%s]},"fields":[],"notes":null,"history":[]}`, id, u, p, strings.Join(uris, ",")), true
	}
	return "", false
}

// commandItem serves the `rbw item` verbs used by the edit path. Item state is
// kept in a per-fixture file so a later `item get` sees an earlier
// `item edit`, the way a real vault would. Only the non-secret fields cross
// stdout on edit; the full item stays on disk.
func commandItem(dir, state string, args []string) int {
	if len(args) < 2 {
		return 85
	}
	if _, err := os.Stat(state); err != nil {
		return 1
	}
	switch args[1] {
	case "get":
		if len(args) != 4 || args[2] != "--" || !rbwID.MatchString(args[3]) {
			_ = os.WriteFile(filepath.Join(dir, "violation"), []byte(strings.Join(args, " ")), 0600)
			return 84
		}
		if id := os.Getenv("PASSSMAN_COMMAND_ITEM_REPROMPT_ID"); id != "" && args[3] == id {
			fmt.Fprint(os.Stderr, `{"code":"reprompt_required","message":"synthetic"}`)
			return 1
		}
		if _, err := os.Stat(filepath.Join(dir, "deleted-"+args[3]+".json")); err == nil {
			fmt.Fprint(os.Stderr, `{"code":"not_found","message":"synthetic"}`)
			return 1
		}
		doc, err := os.ReadFile(fixtureItemPath(dir, args[3]))
		if err != nil {
			if custom := os.Getenv("PASSSMAN_COMMAND_ITEM_JSON"); custom != "" {
				doc = []byte(custom)
			} else {
				doc = []byte(syntheticItemJSON(args[3]))
			}
			_ = os.WriteFile(fixtureItemPath(dir, args[3]), doc, 0600)
		}
		os.Stdout.Write(doc)
		return 0
	case "edit":
		if len(args) != 4 || args[2] != "--" || !rbwID.MatchString(args[3]) {
			_ = os.WriteFile(filepath.Join(dir, "violation"), []byte(strings.Join(args, " ")), 0600)
			return 83
		}
		in, _ := io.ReadAll(os.Stdin)
		defer clear(in)
		if code := os.Getenv("PASSSMAN_COMMAND_ITEM_EDIT_CODE"); code != "" {
			fmt.Fprintf(os.Stderr, `{"code":%q,"message":"synthetic"}`, code)
			return 1
		}
		cur, err := os.ReadFile(fixtureItemPath(dir, args[3]))
		if err == nil {
			if a, b := revisionOf(in), revisionOf(cur); a != "" && a != b {
				fmt.Fprint(os.Stderr, `{"code":"conflict","message":"synthetic"}`)
				return 1
			}
		}
		saved := bumpRevision(in, dir, args[3])
		_ = os.WriteFile(fixtureItemPath(dir, args[3]), saved, 0600)
		os.Stdout.Write(stripSecrets(saved))
		return 0
	case "create":
		if len(args) != 2 {
			_ = os.WriteFile(filepath.Join(dir, "violation"), []byte(strings.Join(args, " ")), 0600)
			return 80
		}
		in, _ := io.ReadAll(os.Stdin)
		defer clear(in)
		if code := os.Getenv("PASSSMAN_COMMAND_ITEM_CREATE_CODE"); code != "" {
			fmt.Fprintf(os.Stderr, `{"code":%q,"message":"synthetic"}`, code)
			return 1
		}
		n := 0
		counterPath := filepath.Join(dir, "create-counter")
		if data, err := os.ReadFile(counterPath); err == nil {
			if v, err := strconv.Atoi(strings.TrimSpace(string(data))); err == nil {
				n = v
			}
		}
		n++
		_ = os.WriteFile(counterPath, []byte(strconv.Itoa(n)), 0600)
		id := fmt.Sprintf("00000000-0000-4000-8000-%012d", n)
		var top map[string]json.RawMessage
		if json.Unmarshal(in, &top) == nil {
			raw, _ := json.Marshal(id)
			top["id"] = raw
			out, _ := json.Marshal(top)
			in = out
		}
		saved := bumpRevision(in, dir, id)
		_ = os.WriteFile(fixtureItemPath(dir, id), saved, 0600)
		os.Stdout.Write(stripSecrets(saved))
		return 0
	case "delete":
		if len(args) != 4 || args[2] != "--" || !rbwID.MatchString(args[3]) {
			_ = os.WriteFile(filepath.Join(dir, "violation"), []byte(strings.Join(args, " ")), 0600)
			return 79
		}
		if code := os.Getenv("PASSSMAN_COMMAND_ITEM_DELETE_CODE"); code != "" {
			fmt.Fprintf(os.Stderr, `{"code":%q,"message":"synthetic"}`, code)
			return 1
		}
		cur, err := os.ReadFile(fixtureItemPath(dir, args[3]))
		if err != nil {
			fmt.Fprint(os.Stderr, `{"code":"not_found","message":"synthetic"}`)
			return 1
		}
		_ = os.WriteFile(filepath.Join(dir, "deleted-"+args[3]+".json"), cur, 0600)
		_ = os.Remove(fixtureItemPath(dir, args[3]))
		os.Stdout.Write(stripSecrets(cur))
		return 0
	case "list":
		if len(args) != 2 && len(args) != 3 {
			return 82
		}
		fmt.Fprint(os.Stdout, "[]")
		return 0
	}
	return 81
}

func fixtureItemPath(dir, id string) string { return filepath.Join(dir, "item-"+id+".json") }

func revisionOf(doc []byte) string {
	var top struct {
		RevisionDate *string `json:"revisionDate"`
	}
	if json.Unmarshal(doc, &top) != nil || top.RevisionDate == nil {
		return ""
	}
	return *top.RevisionDate
}

// bumpRevision returns doc with a new revisionDate drawn from a per-item counter
// so every successful edit differs from the base.
func bumpRevision(doc []byte, dir, id string) []byte {
	counterPath := filepath.Join(dir, "rev-"+id)
	n := 1
	if data, err := os.ReadFile(counterPath); err == nil {
		if v, err := strconv.Atoi(strings.TrimSpace(string(data))); err == nil {
			n = v + 1
		}
	}
	_ = os.WriteFile(counterPath, []byte(strconv.Itoa(n)), 0600)
	rev := fmt.Sprintf("2024-01-01T00:00:%02d.000Z", n)
	var top map[string]json.RawMessage
	if json.Unmarshal(doc, &top) != nil {
		return doc
	}
	raw, _ := json.Marshal(rev)
	top["revisionDate"] = raw
	out, err := json.Marshal(top)
	if err != nil {
		return doc
	}
	return out
}

// stripSecrets removes the values `rbw item edit` does not print.
func stripSecrets(doc []byte) []byte {
	var top map[string]json.RawMessage
	if json.Unmarshal(doc, &top) != nil {
		return doc
	}
	if raw, ok := top["notes"]; ok && !bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		top["notes"] = json.RawMessage("null")
	}
	delete(top, "passwordHistory")
	if raw, ok := top["fields"]; ok {
		top["fields"] = json.RawMessage("[]")
		_ = raw
	}
	if raw, ok := top["login"]; ok {
		var login map[string]json.RawMessage
		if json.Unmarshal(raw, &login) == nil {
			delete(login, "password")
			delete(login, "totp")
			out, _ := json.Marshal(login)
			top["login"] = out
		}
	}
	out, err := json.Marshal(top)
	if err != nil {
		return doc
	}
	return out
}

// syntheticItemJSON is a login in Bitwarden's item format, as `rbw item get`
// prints it. It keeps a hidden field and two URIs so the edit tests have real
// shapes to change.
func syntheticItemJSON(id string) string {
	item := map[string]any{
		"object":       "item",
		"id":           id,
		"folderId":     nil,
		"type":         1,
		"reprompt":     0,
		"name":         "Synthetic account",
		"notes":        "synthetic notes",
		"favorite":     false,
		"edit":         true,
		"revisionDate": "2024-01-01T00:00:00.000Z",
		"fields": []any{
			map[string]any{"name": "PIN", "value": "1234", "type": 1},
			map[string]any{"name": "Rank", "value": "7", "type": 0},
		},
		"login": map[string]any{
			"username": "synthetic-user",
			"password": "synthetic-password",
			"totp":     nil,
			"hasTotp":  false,
			"uris": []any{
				map[string]any{"uri": fixtureOrigin + "/login", "match": nil},
				map[string]any{"uri": fixtureOrigin + "/two", "match": 3},
			},
		},
	}
	out, _ := json.Marshal(item)
	return string(out)
}
