package broker

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

// loginGet is a `rbw get --raw` reply for one Login item. user and password are
// raw JSON values.
func loginGet(user, password string) string {
	return `{"id":"x","name":"n","folder":null,"data":{"username":` + user + `,"password":` + password + `,"totp":null,"uris":[]},"fields":[],"notes":"SECRET-NOTE","history":[{"password":"SECRET-OLD"}]}`
}

func rawBackend(t *testing.T, get string) (*RBWBackend, Command) {
	t.Helper()
	r, command := rbwBackend(t)
	setRBWUnlocked(t, command, true)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_GET="+get)
	return r, command
}

// onlyGetRaw fails when any rbw call that reads item data is not
// `get --raw -- <id>`.
func onlyGetRaw(t *testing.T, c Command) {
	t.Helper()
	for _, call := range recordedCalls(t, c) {
		switch call[0] {
		case "get":
			if len(call) != 4 || call[1] != "--raw" || call[2] != "--" || !rbwID.MatchString(call[3]) {
				t.Fatalf("forbidden rbw get form: %q", call)
			}
		case "unlocked", "list":
		default:
			t.Fatalf("unexpected rbw call: %q", call)
		}
	}
}

func TestExtractAndPasswordReadGetRawOnly(t *testing.T) {
	r, command := rawBackend(t, loginGet(`" u "`, `"  p\nw  "`))
	ctx := context.Background()
	values, err := r.Extract(ctx, syntheticItemID, []string{"username", "saved-password"})
	if err != nil || values["username"] != " u " || values["saved-password"] != "  p\nw  " {
		t.Fatalf("extract: %v", err)
	}
	// One read serves both sources.
	if n := countCalls(t, command, "get"); n != 1 {
		t.Fatal("get calls", n)
	}
	pw, err := r.Password(ctx, syntheticItemID)
	if err != nil || string(pw) != "  p\nw  " {
		t.Fatalf("password: %v", err)
	}
	only, err := r.Extract(ctx, syntheticItemID, []string{"username"})
	if err != nil || !reflect.DeepEqual(only, map[string]string{"username": " u "}) {
		t.Fatalf("username only: %v", err)
	}
	onlyGetRaw(t, command)
	for _, call := range recordedCalls(t, command) {
		if call[0] == "get" && !reflect.DeepEqual(call, []string{"get", "--raw", "--", syntheticItemID}) {
			t.Fatal(call)
		}
	}
}

func TestExtractAndPasswordResults(t *testing.T) {
	long := `"` + strings.Repeat("a", 4097) + `"`
	cases := []struct {
		name, get string
		wantUser  error // Extract username
		wantPass  error // Extract saved-password and Password
	}{
		{"normal", loginGet(`"u"`, `"p"`), nil, nil},
		{"null username", loginGet(`null`, `"p"`), errNoUsername, nil},
		{"empty username", loginGet(`""`, `"p"`), errNoUsername, nil},
		{"null password", loginGet(`"u"`, `null`), nil, errNoPassword},
		{"empty password", loginGet(`"u"`, `""`), nil, errNoPassword},
		{"missing fields", `{"data":{}}`, errNoUsername, errNoPassword},
		{"missing data", `{"id":"x"}`, errNoUsername, errNoPassword},
		{"null data", `{"data":null}`, errNoUsername, errNoPassword},
		{"invalid json", `SECRET-PW not json`, errInvalid, errInvalid},
		{"data is a string", `{"data":"SecureNote"}`, errInvalid, errInvalid},
		{"value is a number", loginGet(`"u"`, `12`), nil, errInvalid},
		{"NUL in value", loginGet(`"u"`, `"a\u0000b"`), nil, errInvalid},
		{"too long", loginGet(`"u"`, long), nil, errInvalid},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r, command := rawBackend(t, c.get)
			ctx := context.Background()
			_, err := r.Extract(ctx, syntheticItemID, []string{"username"})
			if !errors.Is(err, c.wantUser) || (c.wantUser == nil && err != nil) {
				t.Fatalf("username: %v want %v", err, c.wantUser)
			}
			_, err = r.Extract(ctx, syntheticItemID, []string{"saved-password"})
			if !errors.Is(err, c.wantPass) || (c.wantPass == nil && err != nil) {
				t.Fatalf("saved-password: %v want %v", err, c.wantPass)
			}
			pw, err := r.Password(ctx, syntheticItemID)
			if !errors.Is(err, c.wantPass) || (c.wantPass == nil && err != nil) {
				t.Fatalf("Password: %v want %v", err, c.wantPass)
			}
			if err != nil && (pw != nil || strings.Contains(err.Error(), "SECRET")) {
				t.Fatal("failure kept or showed a value")
			}
			// Both sources: the first missing value decides, and no value leaks.
			values, err := r.Extract(ctx, syntheticItemID, []string{"username", "saved-password"})
			if err != nil && len(values) != 0 {
				t.Fatal("values with an error")
			}
			onlyGetRaw(t, command)
		})
	}
}

func TestExtractRejectsBadInput(t *testing.T) {
	r, command := rawBackend(t, loginGet(`"u"`, `"p"`))
	ctx := context.Background()
	for _, id := range []string{"name-that-might-fuzzily-match", ""} {
		if _, err := r.Extract(ctx, id, []string{"saved-password"}); err == nil {
			t.Fatal("non-ID selection allowed")
		}
		if _, err := r.Password(ctx, id); err == nil {
			t.Fatal("non-ID password allowed")
		}
	}
	for _, sources := range [][]string{{"otp"}, {}, {"username", "saved-password", "otp"}} {
		if _, err := r.Extract(ctx, syntheticItemID, sources); err == nil {
			t.Fatal("bad sources allowed", sources)
		}
	}
	setRBWUnlocked(t, command, false)
	if _, err := r.Extract(ctx, syntheticItemID, []string{"saved-password"}); err == nil {
		t.Fatal("locked extraction")
	}
	if _, err := r.Password(ctx, syntheticItemID); err == nil {
		t.Fatal("locked password")
	}
	if n := countCalls(t, command, "get"); n != 0 {
		t.Fatal("get while locked or invalid:", n)
	}
}

func TestLoginValueAndDocClearBuffers(t *testing.T) {
	raw := []byte(`"secret-value"`)
	v, err := loginValue(raw, errNoPassword)
	if err != nil || v != "secret-value" {
		t.Fatal(v, err)
	}
	if strings.Trim(string(raw), "\x00") != "" {
		t.Fatalf("raw value not cleared: %q", raw)
	}
	bad := []byte(`"a\u0000b"`)
	if _, err := loginValue(bad, errNoPassword); !errors.Is(err, errInvalid) || strings.Trim(string(bad), "\x00") != "" {
		t.Fatal("NUL value", err)
	}
	var doc rbwLoginDoc
	if err := doc.UnmarshalJSON([]byte(loginGet(`"user-secret"`, `"pass-secret"`))); err != nil {
		t.Fatal(err)
	}
	u, p := doc.username, doc.password
	doc.clear()
	if strings.Trim(string(u), "\x00") != "" || strings.Trim(string(p), "\x00") != "" {
		t.Fatalf("doc not cleared: %q %q", u, p)
	}
	// The doc has no field for the notes or the history.
	if strings.Contains(fmt.Sprintf("%+v", doc), "SECRET") {
		t.Fatal("doc holds a secret")
	}
}

func TestExtractCodeMapping(t *testing.T) {
	for err, want := range map[error]string{errNoUsername: "no-username", errNoPassword: "no-password", errInvalid: "unavailable", context.Canceled: "unavailable"} {
		if got := extractCode(fmt.Errorf("wrapped: %w", err)); got != want {
			t.Fatalf("%v: %s", err, got)
		}
	}
}

func TestFakeRBWRejectsForbiddenForms(t *testing.T) {
	for _, args := range [][]string{
		{"get", "--field=password", "--", syntheticItemID},
		{"get", syntheticItemID},
		{"get", "--", syntheticItemID},
		{"code", syntheticItemID},
		{"code", "--", "not-a-uuid"},
	} {
		command := fixtureCommand(t)
		setRBWUnlocked(t, command, true)
		if _, err := command.Run(context.Background(), args, nil, 4096); err == nil {
			t.Fatal("fake accepted", args)
		}
		violation := filepath.Join(commandDir(command), "violation")
		if _, err := os.Stat(violation); err != nil {
			t.Fatal("no violation recorded for", args)
		}
		os.Remove(violation) // this test expects the violation
	}
}

func TestExplorerPasswordNoPasswordCode(t *testing.T) {
	for get, want := range map[string]string{
		dtRaw("null", "[]"): "",
		strings.Replace(dtRaw("null", "[]"), `"PWSECRET"`, `null`, 1):      "no-password",
		strings.Replace(dtRaw("null", "[]"), `"PWSECRET"`, `""`, 1):        "no-password",
		strings.Replace(dtRaw("null", "[]"), `,"data":{`, `,"dataX":{`, 1): "no-password",
		"not json": "unavailable",
	} {
		b := exBroker(t, dtBackend(t, get))
		a := &explorerAdapter{b: b}
		if _, _, oc := a.Open(context.Background()); oc != "" {
			t.Fatalf("open %q", oc)
		}
		pw, code := a.Password(context.Background(), dtLogin)
		if code != want || (want != "" && pw != nil) || (want == "" && string(pw) != "PWSECRET") {
			t.Fatalf("code %q want %q", code, want)
		}
	}
}

func TestMissingValueGate(t *testing.T) {
	p := FillPlan{Assignments: []Assignment{{Source: "username"}, {Source: "saved-password"}}}
	user := FillPlan{Assignments: []Assignment{{Source: "username"}}}
	cases := []struct {
		item Item
		plan FillPlan
		want string
	}{
		{Item{}, p, ""},
		{Item{NoPassword: true}, p, "no-password"},
		{Item{NoPassword: true}, user, ""},
		{Item{NoUsername: true}, p, "no-username"},
		{Item{NoUsername: true}, user, "no-username"},
		{Item{NoUsername: true, NoPassword: true}, p, "no-username"},
	}
	for i, c := range cases {
		if got := missingValue(c.item, c.plan); got != c.want {
			t.Fatalf("case %d: %q want %q", i, got, c.want)
		}
	}
}

// The index reads the flags from `get --raw` and keeps no value.
func TestIndexFlagsFromGet(t *testing.T) {
	entries := []string{listEntry(1, "full", "https://paypal.com/"), listEntry(2, "nopw", "https://paypal.com/"), listEntry(3, "nouser", "https://paypal.com/"), listEntry(4, "none", "https://paypal.com/")}
	r, command := indexRBW(t, entries, nil)
	doc := func(user, pw string) string {
		return strings.Replace(strings.Replace(loginGet(user, pw), `"uris":[]`, `"uris":[{"uri":"https://paypal.com/","match_type":null}]`, 1), `"password":"SECRET-OLD"`, `"password":"SECRET-OLD"`, 1)
	}
	writeGet(t, command, idN(1), doc(`"u"`, `"SECRET-PW"`))
	writeGet(t, command, idN(2), doc(`"u"`, `null`))
	writeGet(t, command, idN(3), doc(`""`, `"SECRET-PW"`))
	writeGet(t, command, idN(4), doc(`null`, `""`))
	items, err := r.Matches(context.Background(), "https://paypal.com", "https://paypal.com/")
	if err != nil || len(items) != 3 {
		t.Fatal(items, err)
	}
	if count, err := r.Count(context.Background(), "https://paypal.com", "https://paypal.com/"); err != nil || count != 3 {
		t.Fatalf("count = %d, %v", count, err)
	}
	got := map[string][2]bool{}
	for _, item := range items {
		got[item.ID] = [2]bool{item.NoUsername, item.NoPassword}
	}
	want := map[string][2]bool{idN(1): {false, false}, idN(2): {false, true}, idN(3): {true, false}}
	if !reflect.DeepEqual(got, want) {
		t.Fatal(got)
	}
	r.imu.Lock()
	var empty indexItem
	for _, item := range r.index.items {
		if item.ID == idN(4) {
			empty = item
			break
		}
	}
	r.imu.Unlock()
	if !empty.NoUsername || !empty.NoPassword {
		t.Fatalf("empty item flags lost: %+v", empty)
	}
	r.imu.Lock()
	dump := fmt.Sprintf("%+v", r.index.items)
	r.imu.Unlock()
	if strings.Contains(dump, "SECRET") {
		t.Fatal("index holds a secret")
	}
	onlyGetRaw(t, command)
}

// A fill that needs a password the item lacks fails before the approval prompt.
func TestApproveNoPasswordBeforePrompt(t *testing.T) {
	d := &fakeDux{allow: true, pin: "123456"}
	b, s, command := rbwBroker(t, d)
	setRBWUnlocked(t, command, true)
	doc := `{"id":"x","name":"n","folder":null,"data":{"username":"u","password":null,"totp":null,"uris":[{"uri":"` + fixtureOrigin + `/login","match_type":null}]},"fields":[]}`
	rb := b.backend.(*RBWBackend)
	rb.Command.Environment = append(rb.Command.Environment, "PASSSMAN_COMMAND_GET="+doc)
	c := target()
	q := fillRequest(c, plan(c))
	q.ItemID = syntheticItemID
	out := s.Handle(context.Background(), q)
	if out.Type != "native-error" || out.Code != "no-password" {
		t.Fatalf("approve: %+v", out)
	}
	if d.calls.Load() != 0 {
		t.Fatal("prompt shown for an item without a password")
	}
}

func TestIndexNeverReadsCacheContent(t *testing.T) {
	// The code has no read of the cache file.
	for _, name := range []string{"rbw.go", "matchindex.go"} {
		data, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		for _, banned := range []string{"os.Open(", "os.ReadFile(", "ReadAll("} {
			if strings.Contains(string(data), banned) {
				t.Errorf("%s contains %s", name, banned)
			}
		}
	}
	// A cache file that nobody can read still gives an index: only Lstat runs.
	r, _ := indexRBW(t, []string{listEntry(1, "a", "https://paypal.com/")}, nil)
	if err := os.WriteFile(r.CachePath, []byte("unreadable"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(r.CachePath, 0200); err != nil {
		t.Fatal(err)
	}
	if got := matchIDs(t, r, "https://paypal.com/"); len(got) != 1 {
		t.Fatal(got)
	}
}

func slowIndexBackend(t *testing.T, n int, pause string) (*RBWBackend, Command) {
	t.Helper()
	entries := []string{}
	for i := 1; i <= n; i++ {
		entries = append(entries, listEntry(i, "a"+strconv.Itoa(i), "https://paypal.com/"))
	}
	r, command := indexRBW(t, entries, nil)
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_GET_SLOW="+pause)
	return r, command
}

func maxConcurrent(t *testing.T, c Command) int {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(commandDir(c), "conc"))
	if err != nil {
		t.Fatal(err)
	}
	peak := 0
	for _, line := range strings.Fields(string(data)) {
		n, _ := strconv.Atoi(line)
		peak = max(peak, n)
	}
	return peak
}

func TestIndexBuildRunsFourGetsAtMost(t *testing.T) {
	r, command := slowIndexBackend(t, 12, "150ms")
	if got := matchIDs(t, r, "https://paypal.com/"); len(got) != 12 {
		t.Fatal(got)
	}
	if m := maxConcurrent(t, command); m < 2 || m > indexParallel {
		t.Fatal("concurrent gets:", m)
	}
	if n := countCalls(t, command, "get"); n != 12 {
		t.Fatal("get calls", n)
	}
}

func TestLookupWaitsBoundedThenIndexBuilding(t *testing.T) {
	r, command := slowIndexBackend(t, 8, "300ms")
	r.IndexWait = 50 * time.Millisecond
	start := time.Now()
	_, err := r.Matches(context.Background(), "https://paypal.com", "https://paypal.com/")
	if !errors.Is(err, errIndexBuilding) {
		t.Fatal("want index-building:", err)
	}
	if time.Since(start) > 2*time.Second {
		t.Fatal("wait was not bounded")
	}
	// The build goes on. A later lookup joins it and gets the result.
	r.IndexWait = 20 * time.Second
	if got := matchIDs(t, r, "https://paypal.com/"); len(got) != 8 {
		t.Fatal(got)
	}
	if n := countCalls(t, command, "list"); n != 1 {
		t.Fatal("two builds ran:", n)
	}
}

func TestLookupDuringBuildJoinsOneBuild(t *testing.T) {
	r, command := slowIndexBackend(t, 6, "100ms")
	done := make(chan []string, 3)
	for range 3 {
		go func() {
			items, _ := r.Matches(context.Background(), "https://paypal.com", "https://paypal.com/")
			ids := []string{}
			for _, i := range items {
				ids = append(ids, i.ID)
			}
			done <- ids
		}()
	}
	for range 3 {
		if got := <-done; len(got) != 6 {
			t.Fatal(got)
		}
	}
	if n := countCalls(t, command, "list"); n != 1 || countCalls(t, command, "get") != 6 {
		t.Fatal("builds:", n)
	}
}

func TestBuildFailureIsNotCachedAndRevokeCancelsBuild(t *testing.T) {
	r, command := slowIndexBackend(t, 6, "300ms")
	errc := make(chan error, 1)
	go func() {
		_, err := r.Matches(context.Background(), "https://paypal.com", "https://paypal.com/")
		errc <- err
	}()
	time.Sleep(150 * time.Millisecond)
	r.Revoke()
	select {
	case err := <-errc:
		if err == nil {
			t.Fatal("revoked build gave an index")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Revoke did not end the lookup")
	}
	if r.index != nil {
		t.Fatal("index kept after Revoke")
	}
	_ = command
}

func TestReadyWarmsIndexInBackground(t *testing.T) {
	r, command := indexRBW(t, []string{listEntry(1, "a", "https://paypal.com/")}, nil)
	r.WarmIndex = true
	if !r.Ready(context.Background()) {
		t.Fatal("not ready")
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		r.imu.Lock()
		built := r.index != nil
		r.imu.Unlock()
		if built {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no background build")
		}
		time.Sleep(10 * time.Millisecond)
	}
	// A later lookup needs no new list.
	matchIDs(t, r, "https://paypal.com/")
	if n := countCalls(t, command, "list"); n != 1 {
		t.Fatal("list calls", n)
	}
	// Without WarmIndex, Ready builds nothing.
	r2, command2 := indexRBW(t, []string{listEntry(1, "a", "https://paypal.com/")}, nil)
	r2.Ready(context.Background())
	time.Sleep(100 * time.Millisecond)
	if n := countCalls(t, command2, "list"); n != 0 {
		t.Fatal("Ready built the index without WarmIndex")
	}
}
