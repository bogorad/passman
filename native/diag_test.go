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

func TestDiagEventsBecomeOneJournalLine(t *testing.T) {
	r := diagRig(t, true)
	for _, e := range []DiagEvent{detectEvent(), fillEvent(), invalidateEvent()} {
		if out := r.s.Handle(context.Background(), diagRequest(e)); out.Type != "native-diagnosed" {
			t.Fatalf("%+v", out)
		}
	}
	want := []string{
		"diag: detect origin=https://login.example.test flow=login groups=2 fields=[1:text:username:identifier-compound-username,row-label 2:password:none:]",
		"diag: fill origin=https://login.example.test top=https://top.example.test status=partial reason=changed-group phase=commit roles=username targets=2",
		"diag: invalidate origin=https://login.example.test why=mutation pending=true mutation=attributes tag=input attribute=class added=0 removed=0 relevant=false",
	}
	got := diagLines(r)
	if len(got) != 3 {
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
		"unknown kind":         func(e *DiagEvent) { e.Kind = "label" },
		"fill field in detect": func(e *DiagEvent) { e.Phase = str("commit") },
		"missing groups":       func(e *DiagEvent) { e.Groups = nil },
		"nil fields":           func(e *DiagEvent) { e.Fields = nil },
		"no origin":            func(e *DiagEvent) { e.Origin = "" },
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
		"free reason":    func(e *DiagEvent) { e.Reason = str("The form changed") },
		"handle as role": func(e *DiagEvent) { e.Roles = []string{"field-3f9a"} },
		"bad status":     func(e *DiagEvent) { e.Status = str("ok") },
		"free phase":     func(e *DiagEvent) { e.Phase = str("while filling the password") },
		"value as phase": func(e *DiagEvent) { e.Phase = str("Fixture-Current-Secret-42") },
		"many targets":   func(e *DiagEvent) { e.Targets = num(99) },
		"detect field":   func(e *DiagEvent) { e.Flow = str("login") },
		"nil roles":      func(e *DiagEvent) { e.Roles = nil },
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
		"tag with text":  func(e *DiagEvent) { e.Mutation.Tag = "INPUT id=password" },
		"attribute text": func(e *DiagEvent) { e.Mutation.Attribute = str("value=hunter2") },
		"bad type":       func(e *DiagEvent) { e.Mutation.Type = "text" },
		"negative count": func(e *DiagEvent) { e.Mutation.Added = -1 },
		"free why":       func(e *DiagEvent) { e.Why = str("the page changed") },
		"no pending":     func(e *DiagEvent) { e.Pending = nil },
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

func TestDiagRequestIsStrictOnTheWire(t *testing.T) {
	good := `{"version":"passsman/5","type":"native-diag","requestId":"r","diag":{"kind":"fill","origin":"https://login.example.test","top":"https://login.example.test","status":"filled","phase":"commit","roles":["username","current-password"],"targets":2}}`
	if _, err := decodeRequest([]byte(good), true); err != nil {
		t.Fatal(err)
	}
	for name, raw := range map[string]string{
		"unknown event field": strings.Replace(good, `"targets":2`, `"targets":2,"value":"hunter2"`, 1),
		"url field":           strings.Replace(good, `"targets":2`, `"targets":2,"url":"https://login.example.test/x"`, 1),
		"label field":         strings.Replace(good, `"targets":2`, `"targets":2,"label":"Password"`, 1),
		"no diag":             `{"version":"passsman/5","type":"native-diag","requestId":"r"}`,
		"duplicate key":       strings.Replace(good, `"phase":"commit"`, `"phase":"commit","phase":"x"`, 1),
		"diag on match":       strings.Replace(good, `native-diag`, `native-status`, 1),
		"extra top field":     strings.Replace(good, `"requestId":"r"`, `"requestId":"r","frameUrl":"https://login.example.test/x"`, 1),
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
