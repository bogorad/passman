package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func idN(n int) string { return fmt.Sprintf("018f2e42-aaaa-7bbb-8ccc-%012d", n) }

func listEntry(n int, name string, uris ...string) string {
	u, _ := json.Marshal(uris)
	return fmt.Sprintf(`{"id":%q,"name":%q,"user":"user%d","folder":"Folder","uris":%s,"type":"Login"}`, idN(n), name, n, u)
}

// indexRBW makes a backend whose fake rbw prints the list and whose cache file
// agrees with it. types gives the raw match_type JSON per item and URI.
func indexRBW(t *testing.T, entries []string, types map[string][]string) (*RBWBackend, Command) {
	t.Helper()
	r, _ := rbwBackend(t)
	list := "[" + strings.Join(entries, ",") + "]"
	r.Command.Environment = append(r.Command.Environment, "PASSSMAN_COMMAND_LIST="+list, "PASSSMAN_COMMAND_GET_DIR="+commandDir(r.Command))
	if err := os.WriteFile(r.CachePath, syntheticCache(t, list, types), 0600); err != nil {
		t.Fatal(err)
	}
	setRBWUnlocked(t, r.Command, true)
	return r, r.Command
}

func writeGet(t *testing.T, c Command, id, doc string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(commandDir(c), "get-"+id), []byte(doc), 0600); err != nil {
		t.Fatal(err)
	}
}

// getDoc is a synthetic `rbw get --raw` reply. It holds fake secrets.
func getDoc(fieldName string, uris ...[2]string) string {
	parts := []string{}
	for _, u := range uris {
		parts = append(parts, fmt.Sprintf(`{"uri":%q,"match_type":%s}`, u[0], u[1]))
	}
	return fmt.Sprintf(`{"id":"x","name":"n","folder":null,"data":{"username":"u","password":"SECRET-PW-123","totp":"SECRET-TOTP","uris":[%s]},"fields":[{"name":%q,"value":"SECRET-FIELD-VALUE","type":"Hidden"}],"notes":"SECRET-NOTE","history":[{"password":"SECRET-OLD"}]}`, strings.Join(parts, ","), fieldName)
}

func matchIDs(t *testing.T, r *RBWBackend, frame string) []string {
	t.Helper()
	origin := frame[:strings.Index(frame[8:]+"/", "/")+8]
	items, err := r.Matches(context.Background(), origin, frame)
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, item := range items {
		ids = append(ids, item.ID)
	}
	return ids
}

func countCalls(t *testing.T, c Command, name string) int {
	n := 0
	for _, call := range recordedCalls(t, c) {
		if call[0] == name {
			n++
		}
	}
	return n
}

func TestIndexUsesCacheMatchTypesWithoutGet(t *testing.T) {
	entries := []string{
		listEntry(1, "base", "https://paypal.com/"),
		listEntry(2, "host", "https://paypal.com/"),
		listEntry(3, "starts", "https://www.paypal.com/login"),
		listEntry(4, "exact", "https://www.paypal.com/login"),
		listEntry(5, "regex", `^https://www\.paypal\.com/l.*`),
		listEntry(6, "never", "https://www.paypal.com/login"),
		listEntry(7, "default", "https://paypal.com/"),
		listEntry(8, "app", "androidapp://com.paypal"),
		listEntry(9, "none"),
	}
	types := map[string][]string{idN(1): {"0"}, idN(2): {"1"}, idN(3): {"2"}, idN(4): {"3"}, idN(5): {"4"}, idN(6): {"5"}, idN(7): {"null"}, idN(8): {"0"}}
	r, command := indexRBW(t, entries, types)
	frame := "https://www.paypal.com/login"
	want := []string{idN(1), idN(3), idN(4), idN(5), idN(7)}
	if got := matchIDs(t, r, frame); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
	if n, err := r.Count(context.Background(), "https://www.paypal.com", frame); err != nil || n != len(want) {
		t.Fatal(n, err)
	}
	if countCalls(t, command, "get") != 0 {
		t.Fatal("source B used rbw get")
	}
	if got := countCalls(t, command, "list"); got != 1 {
		t.Fatal("list calls", got)
	}
	// Another frame, same index.
	if got := matchIDs(t, r, "https://paypal.com/"); !reflect.DeepEqual(got, []string{idN(1), idN(2), idN(7)}) {
		t.Fatal(got)
	}
	if got := matchIDs(t, r, "https://www.paypal.com/logout"); !reflect.DeepEqual(got, []string{idN(1), idN(5), idN(7)}) {
		t.Fatal(got)
	}
	if countCalls(t, command, "list") != 1 {
		t.Fatal("index rebuilt")
	}
}

func TestIndexDefaultMatchTypeFromConfiguration(t *testing.T) {
	entries := []string{listEntry(1, "a", "https://paypal.com/"), listEntry(2, "b", "https://paypal.com/")}
	types := map[string][]string{idN(2): {"0"}}
	r, _ := indexRBW(t, entries, types)
	frame := "https://www.paypal.com/"
	if got := matchIDs(t, r, frame); len(got) != 2 {
		t.Fatal("base-domain default", got)
	}
	for _, c := range []struct {
		name string
		want []string
	}{{"host", []string{idN(2)}}, {"never", []string{idN(2)}}, {"exact", []string{idN(2)}}} {
		r, _ := indexRBW(t, entries, types)
		r.DefaultMatch, _ = ParseMatchTypeName(c.name)
		if got := matchIDs(t, r, frame); !reflect.DeepEqual(got, c.want) {
			t.Fatal(c.name, got)
		}
	}
	r, _ = indexRBW(t, []string{listEntry(1, "a", `^https://www\.paypal\.com/$`)}, nil)
	r.DefaultMatch = MatchRegex
	if got := matchIDs(t, r, frame); len(got) != 1 {
		t.Fatal("regex default", got)
	}
}

func TestIndexFallsBackToGetWhenSourcesDisagree(t *testing.T) {
	entries := func() []string {
		return []string{listEntry(1, "a", "https://paypal.com/", "https://paypal.org/"), listEntry(2, "b", "https://other.test/"), listEntry(3, "c")}
	}
	cases := map[string]func(t *testing.T, r *RBWBackend){
		"uri count differs": func(t *testing.T, r *RBWBackend) {
			list := "[" + strings.Join([]string{listEntry(1, "a", "https://paypal.com/"), listEntry(2, "b", "https://other.test/"), listEntry(3, "c")}, ",") + "]"
			os.WriteFile(r.CachePath, syntheticCache(t, list, nil), 0600)
		},
		"item missing from cache": func(t *testing.T, r *RBWBackend) {
			list := "[" + listEntry(1, "a", "https://paypal.com/", "https://paypal.org/") + "]"
			os.WriteFile(r.CachePath, syntheticCache(t, list, nil), 0600)
		},
		"extra item in cache": func(t *testing.T, r *RBWBackend) {
			list := "[" + strings.Join(append(entries(), listEntry(4, "d", "https://x.test/")), ",") + "]"
			os.WriteFile(r.CachePath, syntheticCache(t, list, nil), 0600)
		},
		"not json":              func(t *testing.T, r *RBWBackend) { os.WriteFile(r.CachePath, []byte("synthetic ciphertext"), 0600) },
		"no entries":            func(t *testing.T, r *RBWBackend) { os.WriteFile(r.CachePath, []byte(`{"version":2}`), 0600) },
		"entries is not a list": func(t *testing.T, r *RBWBackend) { os.WriteFile(r.CachePath, []byte(`{"entries":{"a":1}}`), 0600) },
		"type is a string": func(t *testing.T, r *RBWBackend) {
			list := "[" + strings.Join(entries(), ",") + "]"
			os.WriteFile(r.CachePath, syntheticCache(t, list, map[string][]string{idN(1): {`"domain"`, "null"}}), 0600)
		},
		"type out of range": func(t *testing.T, r *RBWBackend) {
			list := "[" + strings.Join(entries(), ",") + "]"
			os.WriteFile(r.CachePath, syntheticCache(t, list, map[string][]string{idN(1): {"9", "null"}}), 0600)
		},
		"cache missing": func(t *testing.T, r *RBWBackend) { os.Remove(r.CachePath); os.WriteFile(r.CachePath, nil, 0600) },
		"duplicate id": func(t *testing.T, r *RBWBackend) {
			list := "[" + strings.Join(append(entries(), listEntry(1, "a", "https://paypal.com/", "https://paypal.org/")), ",") + "]"
			// The cache lists item 1 twice. The list from rbw does not.
			os.WriteFile(r.CachePath, syntheticCache(t, list, nil), 0600)
		},
	}
	for name, corrupt := range cases {
		t.Run(name, func(t *testing.T) {
			r, command := indexRBW(t, entries(), nil)
			corrupt(t, r)
			// Source A says: item 1 has a Host rule for paypal.com and Never for paypal.org.
			writeGet(t, command, idN(1), getDoc("F", [2]string{"https://paypal.com/", "1"}, [2]string{"https://paypal.org/", "5"}))
			writeGet(t, command, idN(2), getDoc("G", [2]string{"https://other.test/", "null"}))
			if got := matchIDs(t, r, "https://paypal.com/"); !reflect.DeepEqual(got, []string{idN(1)}) {
				t.Fatal("paypal.com", got)
			}
			if got := matchIDs(t, r, "https://www.paypal.com/"); len(got) != 0 {
				t.Fatal("source A host rule ignored", got)
			}
			if got := matchIDs(t, r, "https://paypal.org/"); len(got) != 0 {
				t.Fatal("source A never rule ignored", got)
			}
			if got := matchIDs(t, r, "https://www.other.test/"); !reflect.DeepEqual(got, []string{idN(2)}) {
				t.Fatal("other.test", got)
			}
			// Items with no URIs are not read.
			if n := countCalls(t, command, "get"); n != 2 {
				t.Fatal("get calls", n)
			}
		})
	}
}

func TestSourceADecodesNoSecrets(t *testing.T) {
	banned := []string{"password", "notes", "totp", "value", "history", "passkey", "fido", "secret", "key", "card", "ssn"}
	var walk func(reflect.Type, string)
	walk = func(rt reflect.Type, path string) {
		for rt.Kind() == reflect.Pointer || rt.Kind() == reflect.Slice {
			rt = rt.Elem()
		}
		if rt.Kind() != reflect.Struct {
			return
		}
		for i := range rt.NumField() {
			f := rt.Field(i)
			name := strings.ToLower(strings.Split(f.Tag.Get("json"), ",")[0])
			for _, b := range banned {
				// A TOTP field is allowed only as a bool: a presence flag that
				// keeps no part of the secret.
				if b == "totp" && f.Type.Kind() == reflect.Bool {
					continue
				}
				if strings.Contains(name, b) {
					t.Errorf("%s.%s may hold a secret", path, f.Name)
				}
			}
			walk(f.Type, path+"."+f.Name)
		}
	}
	walk(reflect.TypeOf(rbwGetDoc{}), "rbwGetDoc")
	walk(reflect.TypeOf(rbwCacheDoc{}), "rbwCacheDoc")
	walk(reflect.TypeOf(indexItem{}), "indexItem")

	r, command := indexRBW(t, []string{listEntry(1, "a", "https://paypal.com/")}, nil)
	os.WriteFile(r.CachePath, []byte("not a cache"), 0600)
	writeGet(t, command, idN(1), getDoc("Recovery code", [2]string{"https://paypal.com/", "0"}))
	if got := matchIDs(t, r, "https://paypal.com/"); len(got) != 1 {
		t.Fatal(got)
	}
	r.imu.Lock()
	dump := fmt.Sprintf("%+v", r.index.items)
	r.imu.Unlock()
	for _, secret := range []string{"SECRET-PW-123", "SECRET-TOTP", "SECRET-FIELD-VALUE", "SECRET-NOTE", "SECRET-OLD"} {
		if strings.Contains(dump, secret) {
			t.Fatal("index holds", secret)
		}
	}
	if !strings.Contains(dump, "Recovery code") || !strings.Contains(dump, "user1") || !strings.Contains(dump, "Folder") {
		t.Fatal("index misses metadata:", dump)
	}
	items, _ := r.Matches(context.Background(), "https://paypal.com", "https://paypal.com/")
	encoded, _ := json.Marshal(items)
	if strings.Contains(string(encoded), "SECRET") {
		t.Fatal("secret in items")
	}
	// A reply that is not JSON fails the build, and the error has no reply text.
	writeGet(t, command, idN(1), "SECRET-PW-123 not json")
	r.dropIndex()
	if _, err := r.Matches(context.Background(), "https://paypal.com", "https://paypal.com/"); err == nil || strings.Contains(err.Error(), "SECRET") {
		t.Fatal("bad reply:", err)
	}
	// An unknown match type fails the build.
	writeGet(t, command, idN(1), getDoc("F", [2]string{"https://paypal.com/", "12"}))
	if _, err := r.Matches(context.Background(), "https://paypal.com", "https://paypal.com/"); err == nil {
		t.Fatal("unknown match type accepted")
	}
}

func TestSourceAAcceptsMatchTypeNames(t *testing.T) {
	r, command := indexRBW(t, []string{listEntry(1, "a", "https://paypal.com/")}, nil)
	os.WriteFile(r.CachePath, []byte("x"), 0600)
	writeGet(t, command, idN(1), getDoc("F", [2]string{"https://paypal.com/", `"host"`}))
	writeGet(t, command, idN(1), getDoc("F", [2]string{"https://paypal.com/", `"bogus"`}))
	if _, err := r.Matches(context.Background(), "https://paypal.com", "https://paypal.com/"); err == nil {
		t.Fatal("unknown type name accepted")
	}
	writeGet(t, command, idN(1), getDoc("F", [2]string{"https://paypal.com/", `"never"`}))
	if got := matchIDs(t, r, "https://paypal.com/"); len(got) != 0 {
		t.Fatal(got)
	}
	writeGet(t, command, idN(1), getDoc("F", [2]string{"https://paypal.com/", `"domain"`}))
	r.dropIndex()
	if got := matchIDs(t, r, "https://www.paypal.com/"); len(got) != 1 {
		t.Fatal(got)
	}
}

func TestLockDropsIndexAndUnlockBuildsAgain(t *testing.T) {
	r, command := indexRBW(t, []string{listEntry(1, "a", "https://paypal.com/")}, nil)
	ctx := context.Background()
	matchIDs(t, r, "https://paypal.com/")
	if r.index == nil {
		t.Fatal("no index")
	}
	setRBWUnlocked(t, command, false)
	if _, err := r.Matches(ctx, "https://paypal.com", "https://paypal.com/"); err == nil {
		t.Fatal("locked lookup")
	}
	if r.index != nil {
		t.Fatal("index kept while locked")
	}
	setRBWUnlocked(t, command, true)
	matchIDs(t, r, "https://paypal.com/")
	if got := countCalls(t, command, "list"); got != 2 {
		t.Fatal("list calls", got)
	}
	// Ready reports the lock, and drops the index too.
	setRBWUnlocked(t, command, false)
	if r.Ready(ctx) || r.index != nil {
		t.Fatal("Ready kept the index")
	}
}

func TestSuspendDropsIndex(t *testing.T) {
	d := &fakeDux{allow: true, pin: "123456"}
	b, _, command := rbwBroker(t, d)
	r := b.backend.(*RBWBackend)
	setRBWUnlocked(t, command, true)
	matchIDs(t, r, fixtureOrigin+"/login")
	if r.index == nil {
		t.Fatal("no index")
	}
	slept := make(chan struct{})
	watch := func(ctx context.Context, onSleep, _, ready func()) error {
		ready()
		onSleep() // PrepareForSleep(true)
		close(slept)
		<-ctx.Done()
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); b.RunSleepWatch(ctx, watch) }()
	<-slept
	cancel()
	<-done
	if r.index != nil {
		t.Fatal("index kept over suspend")
	}
	// The next lookup builds it lazily.
	matchIDs(t, r, fixtureOrigin+"/login")
	if r.index == nil {
		t.Fatal("no lazy build")
	}
}

func TestCacheChangeRebuildsIndex(t *testing.T) {
	entries := []string{listEntry(1, "a", "https://paypal.com/")}
	r, command := indexRBW(t, entries, map[string][]string{idN(1): {"0"}})
	ctx := context.Background()
	frame := "https://www.paypal.com/"
	first, _ := r.Matches(ctx, "https://www.paypal.com", frame)
	if len(first) != 1 || countCalls(t, command, "list") != 1 {
		t.Fatal("first build", first)
	}
	matchIDs(t, r, frame)
	if countCalls(t, command, "list") != 1 {
		t.Fatal("rebuilt without change")
	}
	// Same size, new mtime: the match type changes from 0 to 1.
	list := "[" + strings.Join(entries, ",") + "]"
	if err := os.WriteFile(r.CachePath, syntheticCache(t, list, map[string][]string{idN(1): {"1"}}), 0600); err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(r.CachePath, later, later); err != nil {
		t.Fatal(err)
	}
	if got := matchIDs(t, r, frame); len(got) != 0 {
		t.Fatal("old index used after cache change", got)
	}
	if countCalls(t, command, "list") != 2 {
		t.Fatal("no rebuild after mtime change")
	}
	// New size.
	if err := os.WriteFile(r.CachePath, append(syntheticCache(t, list, map[string][]string{idN(1): {"0"}}), ' '), 0600); err != nil {
		t.Fatal(err)
	}
	os.Chtimes(r.CachePath, later, later)
	second, _ := r.Matches(ctx, "https://www.paypal.com", frame)
	if len(second) != 1 || countCalls(t, command, "list") != 3 {
		t.Fatal("no rebuild after size change", second)
	}
	if second[0].Revision == first[0].Revision {
		t.Fatal("item revision did not change with the cache")
	}
}

func TestFrameURLNeverLoggedStoredOrReturned(t *testing.T) {
	const secret = "SECRET-TOKEN-8f3a"
	var logs bytes.Buffer
	log.SetOutput(&logs)
	defer log.SetOutput(os.Stderr)

	d := &fakeDux{allow: true, pin: "123456"}
	b, s, command := rbwBroker(t, d)
	r := b.backend.(*RBWBackend)
	setRBWUnlocked(t, command, true)
	frameURL := fixtureOrigin + "/reset/" + secret + "?t=" + secret
	var outputs []string
	send := func(q Request) Response {
		out := s.Handle(context.Background(), q)
		data, _ := json.Marshal(out)
		outputs = append(outputs, string(data))
		return out
	}
	c := target()
	q := request("native-match")
	q.Context, q.FrameURL = &c, frameURL
	if out := send(q); out.Type != "native-matches" || len(out.Items) != 1 {
		t.Fatalf("%+v", out)
	}
	q = request("native-count")
	q.Context, q.FrameURL = &c, frameURL
	send(q)
	p := plan(c)
	q = request("native-approve")
	q.Context, q.Plan, q.ItemID, q.FrameURL = &c, &p, syntheticItemID, frameURL
	out := send(q)
	if out.Type != "native-approved" {
		t.Fatalf("%+v", out)
	}
	rel := releaseRequest(out)
	rel.FrameURL = frameURL
	send(rel)
	// Errors: a URL for another origin, a fragment, and a locked vault.
	q = request("native-match")
	q.Context, q.FrameURL = &c, "https://other.example.test/"+secret
	send(q)
	q.FrameURL = frameURL + "#" + secret
	send(q)
	if _, err := r.Matches(context.Background(), fixtureOrigin, "https://other.example.test/"+secret); err == nil || strings.Contains(err.Error(), secret) {
		t.Fatal("error names the URL")
	}
	if _, err := decodeRequest([]byte(`{"version":"passsman/3","type":"native-match","requestId":"r","frameUrl":"`+frameURL+`#`+secret+`","context":{}}`), true); err == nil || strings.Contains(err.Error(), secret) {
		t.Fatal("decode error names the URL")
	}
	setRBWUnlocked(t, command, false)
	send(q)
	q.FrameURL = frameURL
	send(q)
	for _, o := range outputs {
		if strings.Contains(o, secret) {
			t.Fatal("URL in a reply:", o)
		}
	}
	for _, call := range recordedCalls(t, command) {
		if strings.Contains(strings.Join(call, " "), secret) {
			t.Fatal("URL passed to rbw:", call)
		}
	}
	if strings.Contains(logs.String(), secret) {
		t.Fatal("URL logged")
	}
	r.imu.Lock()
	dump := fmt.Sprintf("%+v", r.index)
	r.imu.Unlock()
	b.mu.Lock()
	for _, session := range []*Session{s} {
		for _, op := range session.operations {
			dump += fmt.Sprintf("%+v", op)
		}
	}
	b.mu.Unlock()
	if strings.Contains(dump, secret) {
		t.Fatal("URL stored")
	}
}

func TestApproveOnlyAcceptsIDThatMatchesTheURL(t *testing.T) {
	entries := []string{
		listEntry(1, "any page", "https://paypal.com/"),
		listEntry(2, "login page only", "https://www.paypal.com/login"),
		listEntry(3, "other site", "https://other.test/"),
	}
	types := map[string][]string{idN(1): {"0"}, idN(2): {"3"}, idN(3): {"0"}}
	backend, command := indexRBW(t, entries, types)
	d := &fakeDux{allow: true, pin: "123456"}
	b, err := New(Config{AllowedExtensions: map[string]bool{extension: true}, Attempts: &MemoryAttempts{}}, backend, &testPIN{version: "v1", allow: true}, d)
	if err != nil {
		t.Fatal(err)
	}
	s, _ := b.NewSession(Principal{ExtensionOrigin: extension})
	t.Cleanup(s.Close)
	s.Handle(context.Background(), request("native-associate"))
	_ = command
	try := func(op, id, page string) Response {
		c := target()
		c.TopOrigin, c.FrameOrigin = "https://www.paypal.com", "https://www.paypal.com"
		p := plan(c)
		p.OperationID = op
		q := request("native-approve")
		q.Context, q.Plan, q.ItemID, q.FrameURL = &c, &p, id, page
		return s.Handle(context.Background(), q)
	}
	if out := try("a", idN(2), "https://www.paypal.com/login"); out.Type != "native-approved" {
		t.Fatalf("exact match refused: %+v", out)
	}
	if out := try("b", idN(2), "https://www.paypal.com/signup"); out.Code != "item-not-found" {
		t.Fatalf("exact item for another page: %+v", out)
	}
	if out := try("c", idN(3), "https://www.paypal.com/login"); out.Code != "item-not-found" {
		t.Fatalf("item of another site: %+v", out)
	}
	if out := try("d", idN(1), "https://www.paypal.com/signup"); out.Type != "native-approved" {
		t.Fatalf("base domain item refused: %+v", out)
	}
	if d.calls.Load() != 2 {
		t.Fatal("prompts", d.calls.Load())
	}
}

// The real cache has `data` as an object for Login, Card and Identity, and as a
// plain string for a secure note. That must not send the broker to source A.
func TestCacheWithNoteCardAndIdentityEntriesUsesSourceB(t *testing.T) {
	note := `{"id":"` + idN(90) + `","name":"2.enc","data":"SecureNote","notes":"2.enc"}`
	card := `{"id":"` + idN(91) + `","name":"2.enc","data":{"Card":{"cardholder_name":"2.enc","number":"2.enc"}}}`
	identity := `{"id":"` + idN(92) + `","name":"2.enc","data":{"Identity":{"title":"2.enc","email":"2.enc"}}}`
	entries := []string{listEntry(1, "a", "https://paypal.com/"), listEntry(2, "b", "https://paypal.com/")}
	r, command := indexRBW(t, entries, map[string][]string{idN(2): {"1"}})
	cache := string(syntheticCache(t, "["+strings.Join(entries, ",")+"]", map[string][]string{idN(2): {"1"}}))
	cache = strings.Replace(cache, `{"entries":[`, `{"entries":[`+note+","+card+","+identity+",", 1)
	if err := os.WriteFile(r.CachePath, []byte(cache), 0600); err != nil {
		t.Fatal(err)
	}
	if got := matchIDs(t, r, "https://www.paypal.com/"); !reflect.DeepEqual(got, []string{idN(1)}) {
		t.Fatal(got)
	}
	if n := countCalls(t, command, "get"); n != 0 {
		t.Fatal("fell back to rbw get:", n)
	}
	// A note entry with a Login-shaped object that is broken still fails closed to source A.
	bad := strings.Replace(cache, note, `{"id":"`+idN(90)+`","data":{"Login":{"uris":"x"}}}`, 1)
	if err := os.WriteFile(r.CachePath, []byte(bad), 0600); err != nil {
		t.Fatal(err)
	}
	r.dropIndex()
	if _, _, ok := r.cacheEntries(map[string]int{idN(1): 1, idN(2): 1}); ok {
		t.Fatal("malformed Login accepted")
	}
}
