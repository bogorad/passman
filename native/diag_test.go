package broker

import (
	"context"
	"encoding/json"
	fmt "fmt"
	"strings"
	"testing"
	"time"
)

func str(s string) *string { return &s }
func num(n int) *int       { return &n }
func flag(b bool) *bool    { return &b }

func detectEvent() DiagEvent {
	return DiagEvent{Kind: "detect", Origin: fixtureOrigin, Top: fixtureOrigin, Flow: str("login"), Groups: num(2), Fields: []DiagField{
		{Index: 1, Type: "text", Role: str("username"), Features: []string{"identifier-compound-username", "row-label"}},
		{Index: 2, Type: "password", Role: nil, Features: []string{}},
	}, AllGroups: []DiagGroup{
		{Flow: "login", Candidates: []DiagCandidate{{Flow: "login", Score: 100}}, Blockers: []string{}, Context: []string{"login"}, Fields: []DiagGroupField{
			{Index: 1, Type: "text", Role: str("username"), Features: []string{"identifier-compound-username", "row-label"}, Visible: true, Editable: true},
			{Index: 2, Type: "password", Role: nil, Features: []string{}, Visible: true, Editable: true},
		}},
		{Flow: "non-authentication", Candidates: []DiagCandidate{{Flow: "non-authentication", Score: 80}}, Blockers: []string{}, Context: []string{}, Fields: []DiagGroupField{
			{Index: 1, Type: "search", Role: str("other"), Features: []string{"search-control"}, Visible: true, Editable: true},
		}},
	}}
}
func fillEvent() DiagEvent {
	return DiagEvent{Kind: "fill", Origin: fixtureOrigin, Top: "https://top.example.test", Status: str("partial"), Reason: str("changed-group"), Phase: str("commit"), Roles: []string{"username"}, Targets: num(2)}
}
func invalidateEvent() DiagEvent {
	return DiagEvent{Kind: "invalidate", Origin: fixtureOrigin, Top: fixtureOrigin, Why: str("mutation"), Pending: flag(true),
		Mutation: &DiagMutation{Type: "attributes", Tag: "input", Attribute: str("class"), Added: 0, Removed: 0, Relevant: false}}
}

func diagRig(t *testing.T, on bool) *rig {
	r := setup(t)
	r.b.config.Diagnostics = on
	return r
}
func diagRequest(e DiagEvent) Request {
	q := request("native-diag")
	q.Diag = &e
	return q
}
func diagLines(r *rig) []string {
	var out []string
	for _, l := range r.logs.all() {
		if strings.HasPrefix(l, "diag:") {
			out = append(out, l)
		}
	}
	return out
}

func TestDiagEventsBecomeJournalLines(t *testing.T) {
	r := diagRig(t, true)
	for _, e := range []DiagEvent{detectEvent(), fillEvent(), invalidateEvent()} {
		if out := r.s.Handle(context.Background(), diagRequest(e)); out.Type != "native-diagnosed" {
			t.Fatalf("%+v", out)
		}
	}
	want := []string{
		"diag: detect origin=https://login.example.test flow=login groups=2 fields=[1:text:username:identifier-compound-username,row-label 2:password:none:]",
		"diag: detect-group origin=https://login.example.test group=1 flow=login candidates=login:100 blockers= context=login fields=[1:text:username:identifier-compound-username,row-label:true:true 2:password:none::true:true]",
		"diag: detect-group origin=https://login.example.test group=2 flow=non-authentication candidates=non-authentication:80 blockers= context= fields=[1:search:other:search-control:true:true]",
		"diag: fill origin=https://login.example.test top=https://top.example.test status=partial reason=changed-group phase=commit roles=username targets=2",
		"diag: invalidate origin=https://login.example.test why=mutation pending=true mutation=attributes tag=input attribute=class added=0 removed=0 relevant=false",
	}
	got := diagLines(r)
	if len(got) != 5 {
		t.Fatalf("%v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("line %d:\n got %s\nwant %s", i, got[i], want[i])
		}
	}
}

func TestDiagOffLogsNothingAndAnswersWithACode(t *testing.T) {
	r := diagRig(t, false)
	out := r.s.Handle(context.Background(), diagRequest(fillEvent()))
	if out.Type != "native-error" || out.Code != "diagnostics-off" || len(diagLines(r)) != 0 {
		t.Fatalf("%+v %v", out, r.logs.all())
	}
}

func TestStatusTellsTheExtensionWhetherDiagnosticsAreOn(t *testing.T) {
	for _, on := range []bool{true, false} {
		r := diagRig(t, on)
		for _, kind := range []string{"native-status", "native-associate", "native-lock"} {
			data, _ := json.Marshal(r.s.Handle(context.Background(), request(kind)))
			want := `"diagnostics":false`
			if on {
				want = `"diagnostics":true`
			}
			if !strings.Contains(string(data), want) {
				t.Fatalf("%s: %s", kind, data)
			}
		}
	}
}

func TestDiagRateLimit(t *testing.T) {
	r := diagRig(t, true)
	for i := 0; i < DiagPerMinute; i++ {
		if out := r.s.Handle(context.Background(), diagRequest(fillEvent())); out.Type != "native-diagnosed" {
			t.Fatalf("event %d: %+v", i, out)
		}
	}
	if out := r.s.Handle(context.Background(), diagRequest(fillEvent())); out.Code != "rate-limited" {
		t.Fatalf("%+v", out)
	}
	if len(diagLines(r)) != DiagPerMinute {
		t.Fatalf("%d lines", len(diagLines(r)))
	}
	r.clock.t = r.clock.t.Add(61 * time.Second)
	if out := r.s.Handle(context.Background(), diagRequest(fillEvent())); out.Type != "native-diagnosed" {
		t.Fatalf("window did not slide: %+v", out)
	}
}

// Nothing but origins and fixed codes can reach the journal.
func TestDiagRejectsAnythingThatIsNotACode(t *testing.T) {
	bad := map[string]func(*DiagEvent){
		"label in feature":   func(e *DiagEvent) { e.Fields[0].Features = []string{"Phone number or email"} },
		"value in feature":   func(e *DiagEvent) { e.Fields[0].Features = []string{"hunter2 secret"} },
		"newline in feature": func(e *DiagEvent) { e.Fields[0].Features = []string{"ok\ndiag: fill forged"} },
		"url in type":        func(e *DiagEvent) { e.Fields[0].Type = "https://x.test/a" },
		"free role":          func(e *DiagEvent) { e.Fields[0].Role = str("the user name") },
		"unknown flow":       func(e *DiagEvent) { e.Flow = str("Sign in to Example") },
		"origin with path":   func(e *DiagEvent) { e.Origin = fixtureOrigin + "/login?token=abc" },
		"top with path":      func(e *DiagEvent) { e.Top = fixtureOrigin + "/a" },
		"index zero":         func(e *DiagEvent) { e.Fields[0].Index = 0 },
		"duplicate index":    func(e *DiagEvent) { e.Fields[1].Index = 1 },
		"too many features": func(e *DiagEvent) {
			e.Fields[0].Features = make([]string, 17)
			for i := range e.Fields[0].Features {
				e.Fields[0].Features[i] = "a"
			}
		},
		"unknown kind":          func(e *DiagEvent) { e.Kind = "label" },
		"fill field in detect":  func(e *DiagEvent) { e.Phase = str("commit") },
		"missing groups":        func(e *DiagEvent) { e.Groups = nil },
		"nil fields":            func(e *DiagEvent) { e.Fields = nil },
		"nil allGroups":         func(e *DiagEvent) { e.AllGroups = nil },
		"no origin":             func(e *DiagEvent) { e.Origin = "" },
		"label in blocker":      func(e *DiagEvent) { e.AllGroups[0].Blockers = []string{"Phone number"} },
		"label in context":      func(e *DiagEvent) { e.AllGroups[0].Context = []string{"Sign in"} },
		"label in candidate":    func(e *DiagEvent) { e.AllGroups[0].Candidates[0].Flow = "Sign in" },
		"score too big":         func(e *DiagEvent) { e.AllGroups[0].Candidates[0].Score = 99_999 },
		"score negative":        func(e *DiagEvent) { e.AllGroups[0].Candidates[0].Score = -1 },
		"label in group field":  func(e *DiagEvent) { e.AllGroups[0].Fields[0].Features = []string{"Phone number"} },
		"group flow none":       func(e *DiagEvent) { e.AllGroups[0].Flow = "none" },
		"duplicate context":     func(e *DiagEvent) { e.AllGroups[0].Context = []string{"login", "login"} },
		"duplicate group index": func(e *DiagEvent) { e.AllGroups[0].Fields[1].Index = 1 },
		"nil group fields":      func(e *DiagEvent) { e.AllGroups[0].Fields = nil },
		"nil candidates":        func(e *DiagEvent) { e.AllGroups[0].Candidates = nil },
		"nil blockers":          func(e *DiagEvent) { e.AllGroups[0].Blockers = nil },
		"nil context":           func(e *DiagEvent) { e.AllGroups[0].Context = nil },
		"too many groups": func(e *DiagEvent) {
			e.AllGroups = make([]DiagGroup, 9)
			for i := range e.AllGroups {
				e.AllGroups[i] = DiagGroup{Flow: "login", Candidates: []DiagCandidate{}, Blockers: []string{}, Context: []string{}, Fields: []DiagGroupField{}}
			}
		},
		"too many candidates": func(e *DiagEvent) {
			e.AllGroups[0].Candidates = []DiagCandidate{{Flow: "login", Score: 100}, {Flow: "login", Score: 90}, {Flow: "login", Score: 80}, {Flow: "login", Score: 70}}
		},
		"too many blockers": func(e *DiagEvent) {
			e.AllGroups[0].Blockers = make([]string, 9)
			for i := range e.AllGroups[0].Blockers {
				e.AllGroups[0].Blockers[i] = "a"
			}
		},
	}
	for name, mutate := range bad {
		r := diagRig(t, true)
		e := detectEvent()
		mutate(&e)
		if out := r.s.Handle(context.Background(), diagRequest(e)); out.Code != "invalid-request" || len(diagLines(r)) != 0 {
			t.Errorf("%s: %+v %v", name, out, diagLines(r))
		}
	}
	badFill := map[string]func(*DiagEvent){
		"free reason":           func(e *DiagEvent) { e.Reason = str("The form changed") },
		"handle as role":        func(e *DiagEvent) { e.Roles = []string{"field-3f9a"} },
		"bad status":            func(e *DiagEvent) { e.Status = str("ok") },
		"free phase":            func(e *DiagEvent) { e.Phase = str("while filling the password") },
		"value as phase":        func(e *DiagEvent) { e.Phase = str("Fixture-Current-Secret-42") },
		"many targets":          func(e *DiagEvent) { e.Targets = num(99) },
		"detect field":          func(e *DiagEvent) { e.Flow = str("login") },
		"detect groups in fill": func(e *DiagEvent) { e.AllGroups = []DiagGroup{} },
		"nil roles":             func(e *DiagEvent) { e.Roles = nil },
	}
	for name, mutate := range badFill {
		r := diagRig(t, true)
		e := fillEvent()
		mutate(&e)
		if out := r.s.Handle(context.Background(), diagRequest(e)); out.Code != "invalid-request" || len(diagLines(r)) != 0 {
			t.Errorf("%s: %+v %v", name, out, diagLines(r))
		}
	}
	badInvalidate := map[string]func(*DiagEvent){
		"tag with text":               func(e *DiagEvent) { e.Mutation.Tag = "INPUT id=password" },
		"attribute text":              func(e *DiagEvent) { e.Mutation.Attribute = str("value=hunter2") },
		"bad type":                    func(e *DiagEvent) { e.Mutation.Type = "text" },
		"negative count":              func(e *DiagEvent) { e.Mutation.Added = -1 },
		"free why":                    func(e *DiagEvent) { e.Why = str("the page changed") },
		"no pending":                  func(e *DiagEvent) { e.Pending = nil },
		"detect groups in invalidate": func(e *DiagEvent) { e.AllGroups = []DiagGroup{} },
	}
	for name, mutate := range badInvalidate {
		r := diagRig(t, true)
		e := invalidateEvent()
		mutate(&e)
		if out := r.s.Handle(context.Background(), diagRequest(e)); out.Code != "invalid-request" || len(diagLines(r)) != 0 {
			t.Errorf("%s: %+v %v", name, out, diagLines(r))
		}
	}
}

func TestDiagDetectGroupsShowWhyWithCodesOnly(t *testing.T) {
	e := DiagEvent{Kind: "detect", Origin: fixtureOrigin, Top: fixtureOrigin, Flow: str("login"), Groups: num(2),
		Fields: []DiagField{
			{Index: 1, Type: "text", Role: str("email-identifier"), Features: []string{"label-email-identifier"}},
			{Index: 2, Type: "password", Role: str("current-password"), Features: []string{}},
		},
		AllGroups: []DiagGroup{
			{Flow: "login", Candidates: []DiagCandidate{{Flow: "login", Score: 100}}, Blockers: []string{}, Context: []string{"login"}, Fields: []DiagGroupField{
				{Index: 1, Type: "text", Role: str("email-identifier"), Features: []string{"label-email-identifier"}, Visible: true, Editable: true},
				{Index: 2, Type: "password", Role: str("current-password"), Features: []string{}, Visible: true, Editable: true},
			}},
			{Flow: "ambiguous", Candidates: []DiagCandidate{{Flow: "reauthentication", Score: 100}}, Blockers: []string{"contradictory-flow"}, Context: []string{"login", "register"}, Fields: []DiagGroupField{
				{Index: 1, Type: "text", Role: str("username"), Features: []string{"label-username"}, Visible: false, Editable: false},
				{Index: 2, Type: "password", Role: str("current-password"), Features: []string{"masked-control"}, Visible: true, Editable: true},
			}},
		}}
	if !e.Valid() {
		t.Fatal("valid two-group body rejected")
	}
	r := diagRig(t, true)
	if out := r.s.Handle(context.Background(), diagRequest(e)); out.Type != "native-diagnosed" {
		t.Fatalf("%+v", out)
	}
	lines := diagLines(r)
	if len(lines) != 3 {
		t.Fatalf("%v", lines)
	}
	if lines[0] != "diag: detect origin=https://login.example.test flow=login groups=2 fields=[1:text:email-identifier:label-email-identifier 2:password:current-password:]" {
		t.Errorf("summary: %s", lines[0])
	}
	wantGroup := "diag: detect-group origin=https://login.example.test group=2 flow=ambiguous candidates=reauthentication:100 blockers=contradictory-flow context=login,register fields=[1:text:username:label-username:false:false 2:password:current-password:masked-control:true:true]"
	if lines[2] != wantGroup {
		t.Errorf("group 2:\n got %s\nwant %s", lines[2], wantGroup)
	}
	for _, line := range lines {
		for _, leak := range []string{"Phone number", "user_login", "XyZ9981", "Sign in", "Create account", "?token=", "token=abc", "hunter2"} {
			if strings.Contains(line, leak) {
				t.Errorf("%q in %q", leak, line)
			}
		}
	}
}

func TestDiagDetectNoneListsBothGroups(t *testing.T) {
	e := DiagEvent{Kind: "detect", Origin: fixtureOrigin, Top: fixtureOrigin, Flow: str("none"), Groups: num(2), Fields: []DiagField{},
		AllGroups: []DiagGroup{
			{Flow: "non-authentication", Candidates: []DiagCandidate{{Flow: "non-authentication", Score: 80}}, Blockers: []string{}, Context: []string{"login", "register"}, Fields: []DiagGroupField{
				{Index: 1, Type: "text", Role: str("email-identifier"), Features: []string{"label-email-identifier"}, Visible: true, Editable: true},
			}},
			{Flow: "non-authentication", Candidates: []DiagCandidate{{Flow: "non-authentication", Score: 80}}, Blockers: []string{}, Context: []string{"negative"}, Fields: []DiagGroupField{
				{Index: 1, Type: "search", Role: str("other"), Features: []string{"search-control"}, Visible: true, Editable: true},
			}},
		}}
	if !e.Valid() {
		t.Fatal("valid flow=none body rejected")
	}
	r := diagRig(t, true)
	if out := r.s.Handle(context.Background(), diagRequest(e)); out.Type != "native-diagnosed" {
		t.Fatalf("%+v", out)
	}
	lines := diagLines(r)
	if len(lines) != 3 || !strings.Contains(lines[0], "flow=none groups=2 fields=[]") {
		t.Fatalf("%v", lines)
	}
	if !strings.Contains(lines[1], "flow=non-authentication") || !strings.Contains(lines[2], "flow=non-authentication") {
		t.Fatalf("%v", lines)
	}
}

func TestDiagRequestIsStrictOnTheWire(t *testing.T) {
	good := `{"version":"passsman/6","type":"native-diag","requestId":"r","diag":{"kind":"fill","origin":"https://login.example.test","top":"https://login.example.test","status":"filled","phase":"commit","roles":["username","current-password"],"targets":2}}`
	if _, err := decodeRequest([]byte(good), true); err != nil {
		t.Fatal(err)
	}
	goodDetect := `{"version":"passsman/6","type":"native-diag","requestId":"r","diag":{"kind":"detect","origin":"https://login.example.test","top":"https://login.example.test","flow":"login","groups":1,"fields":[],"allGroups":[{"flow":"login","candidates":[{"flow":"login","score":100}],"blockers":[],"context":["login"],"fields":[{"index":1,"type":"text","role":"username","features":[],"visible":true,"editable":true}]}]}}`
	if _, err := decodeRequest([]byte(goodDetect), true); err != nil {
		t.Fatal(err)
	}
	for name, raw := range map[string]string{
		"unknown event field":     strings.Replace(good, `"targets":2`, `"targets":2,"value":"hunter2"`, 1),
		"url field":               strings.Replace(good, `"targets":2`, `"targets":2,"url":"https://login.example.test/x"`, 1),
		"label field":             strings.Replace(good, `"targets":2`, `"targets":2,"label":"Password"`, 1),
		"no diag":                 `{"version":"passsman/6","type":"native-diag","requestId":"r"}`,
		"duplicate key":           strings.Replace(good, `"phase":"commit"`, `"phase":"commit","phase":"x"`, 1),
		"diag on match":           strings.Replace(good, `native-diag`, `native-status`, 1),
		"extra top field":         strings.Replace(good, `"requestId":"r"`, `"requestId":"r","frameUrl":"https://login.example.test/x"`, 1),
		"unknown group field":     strings.Replace(goodDetect, `"editable":true`, `"editable":true,"label":"Phone"`, 1),
		"unknown candidate field": strings.Replace(goodDetect, `"score":100`, `"score":100,"label":"x"`, 1),
	} {
		if _, err := decodeRequest([]byte(raw), true); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestJevDiagLineHasConfidencesAndNoPayload(t *testing.T) {
	r := newJevRig(t, 200, jevAnswer("input 2", 0.97, "input 3", 0.99, 0.75), 0)
	var lines []string
	r.client.Diag = func(format string, args ...any) { lines = append(lines, strings.TrimSpace(sprintf(format, args...))) }
	ctx := withDiagOrigin(context.Background(), fixtureOrigin)
	if _, err := r.client.Ask(ctx, jevForm()); err != nil {
		t.Fatal(err)
	}
	if len(lines) != 1 || lines[0] != "diag: jev origin=https://login.example.test result=ok username=input 2@0.97 password=input 3@0.99 sign-in=0.75 model=jev-1.14.0 tokens=412/51" {
		t.Fatalf("%v", lines)
	}
	lines = nil
	low := newJevRig(t, 200, jevAnswer("input 2", 0.5, "input 3", 0.5, 0.75), 0)
	low.client.Diag = func(format string, args ...any) { lines = append(lines, sprintf(format, args...)) }
	_, _ = low.client.Ask(ctx, jevForm())
	timeout := newJevRig(t, 200, jevAnswer("input 2", 0.97, "input 3", 0.99, 0.75), 300*time.Millisecond)
	timeout.client.Timeout = 30 * time.Millisecond
	timeout.client.Diag = func(format string, args ...any) { lines = append(lines, sprintf(format, args...)) }
	_, _ = timeout.client.Ask(ctx, jevForm())
	http := newJevRig(t, 500, `{}`, 0)
	http.client.Diag = func(format string, args ...any) { lines = append(lines, sprintf(format, args...)) }
	_, _ = http.client.Ask(ctx, jevForm())
	want := []string{
		"diag: jev origin=https://login.example.test result=low-confidence username=input 2@0.50 password=input 3@0.50",
		"diag: jev origin=https://login.example.test result=timeout",
		"diag: jev origin=https://login.example.test result=http-server",
	}
	if strings.Join(lines, "|") != strings.Join(want, "|") {
		t.Fatalf("%v", lines)
	}
	for _, l := range lines {
		for _, leak := range []string{testJevKey, "Phone number", "ident", "secret", "Continue", "Sign in"} {
			if strings.Contains(l, leak) {
				t.Fatalf("%q in %q", leak, l)
			}
		}
	}
}

func sprintf(format string, args ...any) string { return fmt.Sprintf(format, args...) }
