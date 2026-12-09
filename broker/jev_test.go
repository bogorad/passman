package broker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const testJevKey = "tskey-SYNTHETIC-0123456789abcdef"

// jevForm is a synthetic form: a header search box (flagged), an identifier, a
// password, and a captcha box.
func jevForm() JevForm {
	return JevForm{Title: "Sign in", Submit: "Continue", Inputs: []JevInput{
		{Index: 1, Tag: "input", Type: "search", Name: "q", Label: "Search", Flags: []string{"search"}},
		{Index: 2, Tag: "input", Type: "text", Name: "ident", Label: "Phone number or email", InContainer: true, Flags: []string{}},
		{Index: 3, Tag: "input", Type: "password", Name: "secret", Label: "Password", InContainer: true, Flags: []string{}},
		{Index: 4, Tag: "input", Type: "text", Name: "captcha", Label: "Type the text", InContainer: true, Flags: []string{"captcha"}},
	}}
}

type jevServer struct {
	*httptest.Server
	calls   atomic.Int32
	lastKey atomic.Value // Authorization header
	body    atomic.Value // last request body
}

// newJevServer answers every request with the handler's JSON, status and delay.
func newJevServer(t *testing.T, status int, body string, delay time.Duration) *jevServer {
	t.Helper()
	s := &jevServer{}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.calls.Add(1)
		s.lastKey.Store(r.Header.Get("Authorization"))
		data, _ := io.ReadAll(r.Body)
		s.body.Store(string(data))
		if delay > 0 {
			time.Sleep(delay)
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(s.Close)
	return s
}

func choice(pick string, confidence float64, options ...string) string {
	probs := []string{}
	for _, o := range options {
		p := 0.0
		if o == pick {
			p = confidence
		} else {
			p = (1 - confidence) / float64(len(options)-1)
		}
		probs = append(probs, fmt.Sprintf("%q:%g", o, p))
	}
	return fmt.Sprintf(`{"type":"choice","choice":%q,"confidence":%g,"probabilities":{%s}}`, pick, confidence, strings.Join(probs, ","))
}

var jevOptions = []string{"input 1", "input 2", "input 3", "input 4", "none"}

func jevAnswer(user string, userConf float64, pass string, passConf float64, noul float64) string {
	return fmt.Sprintf(`{"model":"jev-1.14.0","answers":{"username":%s,"password":%s,"sign_in":{"type":"noul","noul":%g}},"usage":{"input_tokens":412,"output_tokens":51}}`,
		choice(user, userConf, jevOptions...), choice(pass, passConf, jevOptions...), noul)
}

type jevRig struct {
	client *JevClient
	srv    *jevServer
	logs   *logSink
	key    string
}

func newJevRig(t *testing.T, status int, body string, delay time.Duration) *jevRig {
	t.Helper()
	srv := newJevServer(t, status, body, delay)
	key := filepath.Join(t.TempDir(), "key")
	if err := os.WriteFile(key, []byte(testJevKey+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	logs := &logSink{}
	return &jevRig{srv: srv, logs: logs, key: key, client: &JevClient{KeyFile: key, Model: DefaultJevModel, Endpoint: srv.URL, Logf: logs.logf}}
}

func (r *jevRig) noKeyLeak(t *testing.T, err error) {
	t.Helper()
	if err != nil && strings.Contains(err.Error(), testJevKey) {
		t.Fatal("key in error")
	}
	for _, line := range r.logs.all() {
		if strings.Contains(line, testJevKey) || strings.Contains(line, "Phone number") || strings.Contains(line, "secret") {
			t.Fatalf("log line leaks: %s", line)
		}
	}
}

func TestJevGoodAnswer(t *testing.T) {
	r := newJevRig(t, 200, jevAnswer("input 2", 0.97, "input 3", 0.99, 0.75), 0)
	got, err := r.client.Ask(context.Background(), jevForm())
	if err != nil {
		t.Fatal(err)
	}
	if got.Username != 2 || got.Password != 3 || got.SignIn != 0.75 || got.Model != "jev-1.14.0" || got.InputTokens != 412 || got.OutputTokens != 51 {
		t.Fatalf("%+v", got)
	}
	if r.srv.lastKey.Load() != "Bearer "+testJevKey {
		t.Fatal("authorization header")
	}
	body := r.srv.body.Load().(string)
	var sent map[string]any
	if json.Unmarshal([]byte(body), &sent) != nil || sent["model"] != "jev-1.14.0" {
		t.Fatal(body)
	}
	if len(sent["questions"].(map[string]any)) != 3 {
		t.Fatal("expected two Choice questions and one Noul")
	}
	for _, forbidden := range []string{testJevKey, "http", "value", "url"} {
		if strings.Contains(body, forbidden) {
			t.Fatalf("request body has %q", forbidden)
		}
	}
	if len(r.logs.all()) != 0 || r.srv.calls.Load() != 1 {
		t.Fatalf("logs %v calls %d", r.logs.all(), r.srv.calls.Load())
	}
}

func TestJevKeyFileReadPerRequest(t *testing.T) {
	r := newJevRig(t, 200, jevAnswer("input 2", 0.97, "input 3", 0.99, 0.75), 0)
	if _, err := r.client.Ask(context.Background(), jevForm()); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(r.key, []byte("tskey-ROTATED\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := r.client.Ask(context.Background(), jevForm()); err != nil {
		t.Fatal(err)
	}
	if r.srv.lastKey.Load() != "Bearer tskey-ROTATED" {
		t.Fatal("key was not read again")
	}
}

func TestJevLowConfidenceIsRejected(t *testing.T) {
	r := newJevRig(t, 200, jevAnswer("input 2", 0.79, "input 3", 0.79, 0.9), 0)
	_, err := r.client.Ask(context.Background(), jevForm())
	if !errors.Is(err, ErrJevNoFields) {
		t.Fatalf("%v", err)
	}
	if lines := r.logs.all(); len(lines) != 1 || lines[0] != "jev: no-fields reason=low-confidence" {
		t.Fatalf("%v", lines)
	}
	r.noKeyLeak(t, err)
}

func TestJevThresholdIsConfigurable(t *testing.T) {
	r := newJevRig(t, 200, jevAnswer("input 2", 0.85, "input 3", 0.85, 0.9), 0)
	r.client.MinConfidence = 0.9
	if _, err := r.client.Ask(context.Background(), jevForm()); !errors.Is(err, ErrJevNoFields) {
		t.Fatal("0.85 should fail at 0.9")
	}
	r.client.MinConfidence = 0.8
	if got, err := r.client.Ask(context.Background(), jevForm()); err != nil || got.Username != 2 {
		t.Fatalf("%v %+v", err, got)
	}
}

func TestJevOneWeakChoiceKeepsTheOther(t *testing.T) {
	r := newJevRig(t, 200, jevAnswer("input 2", 0.5, "input 3", 0.95, 0.9), 0)
	got, err := r.client.Ask(context.Background(), jevForm())
	if err != nil || got.Username != 0 || got.Password != 3 {
		t.Fatalf("%v %+v", err, got)
	}
}

func TestJevIndexNotSent(t *testing.T) {
	// "input 9" was not in the options, so the shape check fails.
	body := strings.Replace(jevAnswer("input 2", 0.97, "input 3", 0.99, 0.75), `"choice":"input 2"`, `"choice":"input 9"`, 1)
	r := newJevRig(t, 200, body, 0)
	_, err := r.client.Ask(context.Background(), jevForm())
	if !errors.Is(err, ErrJevUnavailable) {
		t.Fatalf("%v", err)
	}
	// A form that did not send index 4 cannot get index 4.
	form := jevForm()
	form.Inputs = form.Inputs[1:3]
	short := []string{"input 2", "input 3", "none"}
	r2 := newJevRig(t, 200, fmt.Sprintf(`{"model":"jev-1.14.0","answers":{"username":%s,"password":%s,"sign_in":{"type":"noul","noul":0.75}}}`, choice("input 2", 0.97, short...), choice("input 3", 0.99, short...)), 0)
	if got, err := r2.client.Ask(context.Background(), form); err != nil || got.Username != 2 || got.Password != 3 {
		t.Fatalf("%v %+v", err, got)
	}
	// An answer for index 1 on a form that lacks index 1 fails the shape check.
	r3 := newJevRig(t, 200, jevAnswer("input 1", 0.97, "input 3", 0.99, 0.75), 0)
	if _, err := r3.client.Ask(context.Background(), form); !errors.Is(err, ErrJevUnavailable) {
		t.Fatalf("%v", err)
	}
}

func TestJevPasswordChoiceMustBeTypePassword(t *testing.T) {
	r := newJevRig(t, 200, jevAnswer("input 3", 0.97, "input 2", 0.99, 0.9), 0)
	_, err := r.client.Ask(context.Background(), jevForm())
	if !errors.Is(err, ErrJevNoFields) {
		t.Fatalf("a text input as password or a password input as username must fail: %v", err)
	}
}

func TestJevSearchAndCaptchaIndexesAreRejected(t *testing.T) {
	for _, pick := range []string{"input 1", "input 4"} {
		r := newJevRig(t, 200, jevAnswer(pick, 0.99, "none", 0.99, 0.9), 0)
		if _, err := r.client.Ask(context.Background(), jevForm()); !errors.Is(err, ErrJevNoFields) {
			t.Fatalf("%s: %v", pick, err)
		}
	}
	// Hidden and disabled flags block as well, whatever the type.
	for _, flag := range []string{"hidden", "disabled"} {
		form := jevForm()
		form.Inputs[1].Flags = []string{flag}
		r := newJevRig(t, 200, jevAnswer("input 2", 0.99, "none", 0.99, 0.9), 0)
		if _, err := r.client.Ask(context.Background(), form); !errors.Is(err, ErrJevNoFields) {
			t.Fatalf("%s: %v", flag, err)
		}
	}
}

func TestJevNoneAnswers(t *testing.T) {
	r := newJevRig(t, 200, jevAnswer("none", 0.99, "none", 0.99, 0.1), 0)
	if _, err := r.client.Ask(context.Background(), jevForm()); !errors.Is(err, ErrJevNoFields) {
		t.Fatal(err)
	}
	if lines := r.logs.all(); len(lines) != 1 || lines[0] != "jev: no-fields reason=none-chosen" {
		t.Fatalf("%v", lines)
	}
}

func TestJevMalformedAnswers(t *testing.T) {
	good := jevAnswer("input 2", 0.97, "input 3", 0.99, 0.75)
	cases := map[string]string{
		"not json":          `<html>`,
		"empty":             ``,
		"array":             `[]`,
		"no answers":        `{"model":"jev-1.14.0"}`,
		"no model":          strings.Replace(good, `"model":"jev-1.14.0",`, ``, 1),
		"duplicate key":     strings.Replace(good, `"model":"jev-1.14.0",`, `"model":"a","model":"b",`, 1),
		"missing answer":    strings.Replace(good, `"sign_in":{"type":"noul","noul":0.75}`, `"other":{"type":"noul","noul":0.75}`, 1),
		"wrong type":        strings.Replace(good, `"sign_in":{"type":"noul"`, `"sign_in":{"type":"score"`, 1),
		"noul out of range": strings.Replace(good, `"noul":0.75`, `"noul":1.5`, 1),
		"noul text":         strings.Replace(good, `"noul":0.75`, `"noul":"high"`, 1),
		"confidence range":  strings.Replace(good, `"confidence":0.97`, `"confidence":7`, 1),
		"no confidence":     strings.Replace(good, `"confidence":0.97,`, ``, 1),
		"no probabilities":  strings.Replace(good, `"probabilities"`, `"p"`, 1),
		"choice is number":  strings.Replace(good, `"choice":"input 2"`, `"choice":2`, 1),
		"trailing data":     good + `{}`,
	}
	for name, body := range cases {
		r := newJevRig(t, 200, body, 0)
		_, err := r.client.Ask(context.Background(), jevForm())
		if !errors.Is(err, ErrJevUnavailable) {
			t.Errorf("%s: %v", name, err)
		}
		if lines := r.logs.all(); len(lines) != 1 || lines[0] != "jev: failed reason=bad-response" {
			t.Errorf("%s: %v", name, lines)
		}
		r.noKeyLeak(t, err)
	}
}

func TestJevTimeoutAndNoRetry(t *testing.T) {
	r := newJevRig(t, 200, jevAnswer("input 2", 0.97, "input 3", 0.99, 0.75), 400*time.Millisecond)
	r.client.Timeout = 60 * time.Millisecond
	start := time.Now()
	_, err := r.client.Ask(context.Background(), jevForm())
	if !errors.Is(err, ErrJevUnavailable) || time.Since(start) > 300*time.Millisecond {
		t.Fatalf("%v after %v", err, time.Since(start))
	}
	if lines := r.logs.all(); len(lines) != 1 || lines[0] != "jev: failed reason=timeout" {
		t.Fatalf("%v", lines)
	}
	time.Sleep(500 * time.Millisecond)
	if r.srv.calls.Load() != 1 {
		t.Fatalf("retry: %d calls", r.srv.calls.Load())
	}
	r.noKeyLeak(t, err)
}

func TestJevHTTPErrorsAreFixedReasons(t *testing.T) {
	cases := map[int]string{401: "http-auth", 403: "http-auth", 429: "http-rate", 500: "http-server", 503: "http-server", 400: "http-other", 302: "http-other"}
	for status, reason := range cases {
		// The body echoes the key and the labels, as a bad proxy might.
		r := newJevRig(t, status, `{"error":"`+testJevKey+` Phone number secret"}`, 0)
		_, err := r.client.Ask(context.Background(), jevForm())
		if !errors.Is(err, ErrJevUnavailable) {
			t.Fatalf("%d: %v", status, err)
		}
		if lines := r.logs.all(); len(lines) != 1 || lines[0] != "jev: failed reason="+reason {
			t.Fatalf("%d: %v", status, lines)
		}
		r.noKeyLeak(t, err)
		if r.srv.calls.Load() != 1 {
			t.Fatalf("%d: retry", status)
		}
	}
}

func TestJevRedirectIsNotFollowed(t *testing.T) {
	target := newJevServer(t, 200, jevAnswer("input 2", 0.97, "input 3", 0.99, 0.75), 0)
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	t.Cleanup(redirect.Close)
	r := newJevRig(t, 200, "", 0)
	r.client.Endpoint = redirect.URL
	if _, err := r.client.Ask(context.Background(), jevForm()); !errors.Is(err, ErrJevUnavailable) || target.calls.Load() != 0 {
		t.Fatalf("%v calls %d", err, target.calls.Load())
	}
}

func TestJevNetworkErrorAndKeyProblems(t *testing.T) {
	r := newJevRig(t, 200, "", 0)
	r.srv.Close()
	_, err := r.client.Ask(context.Background(), jevForm())
	if !errors.Is(err, ErrJevUnavailable) || r.logs.all()[0] != "jev: failed reason=network" {
		t.Fatalf("%v %v", err, r.logs.all())
	}
	r.noKeyLeak(t, err)
	for name, content := range map[string]string{"empty": "", "spaces": "  \n", "inner space": "a b", "binary": "a\x00b", "long": strings.Repeat("a", 600)} {
		r := newJevRig(t, 200, jevAnswer("input 2", 0.97, "input 3", 0.99, 0.75), 0)
		if err := os.WriteFile(r.key, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := r.client.Ask(context.Background(), jevForm()); !errors.Is(err, ErrJevUnavailable) || r.srv.calls.Load() != 0 {
			t.Errorf("%s: %v", name, err)
		}
		if lines := r.logs.all(); len(lines) != 1 || lines[0] != "jev: failed reason=key-unreadable" {
			t.Errorf("%s: %v", name, lines)
		}
	}
	missing := newJevRig(t, 200, "", 0)
	missing.client.KeyFile = filepath.Join(t.TempDir(), "absent")
	if _, err := missing.client.Ask(context.Background(), jevForm()); !errors.Is(err, ErrJevUnavailable) || missing.srv.calls.Load() != 0 {
		t.Fatal(err)
	}
}

func TestJevFormBounds(t *testing.T) {
	if !jevForm().Valid() {
		t.Fatal("test form")
	}
	many := jevForm()
	for len(many.Inputs) <= MaxJevInputs {
		many.Inputs = append(many.Inputs, JevInput{Index: len(many.Inputs) + 1, Tag: "input", Type: "text", Flags: []string{}})
	}
	bad := map[string]func(*JevForm){
		"33 inputs":       func(f *JevForm) { *f = many },
		"no inputs":       func(f *JevForm) { f.Inputs = nil },
		"duplicate index": func(f *JevForm) { f.Inputs[1].Index = 1 },
		"index zero":      func(f *JevForm) { f.Inputs[1].Index = 0 },
		"bad type":        func(f *JevForm) { f.Inputs[1].Type = "checkbox" },
		"bad flag":        func(f *JevForm) { f.Inputs[1].Flags = []string{"visible"} },
		"nil flags":       func(f *JevForm) { f.Inputs[1].Flags = nil },
		"long label":      func(f *JevForm) { f.Inputs[1].Label = strings.Repeat("a", 201) },
		"newline":         func(f *JevForm) { f.Title = "a\nb" },
		"tag":             func(f *JevForm) { f.Inputs[1].Tag = "textarea" },
	}
	for name, mutate := range bad {
		f := jevForm()
		mutate(&f)
		if f.Valid() {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestCheckJevResult(t *testing.T) {
	f := jevForm()
	good := JevResult{Username: 2, Password: 3, SignIn: 0.7}
	if !CheckJevResult(f, good) {
		t.Fatal("good")
	}
	for name, r := range map[string]JevResult{
		"empty":            {},
		"search":           {Username: 1, Password: 3},
		"captcha":          {Username: 4, Password: 3},
		"not sent":         {Username: 9, Password: 3},
		"text password":    {Username: 2, Password: 2},
		"password as user": {Username: 3, Password: 3},
		"bad noul":         {Username: 2, Password: 3, SignIn: 2},
	} {
		if CheckJevResult(f, r) {
			t.Errorf("%s accepted", name)
		}
	}
}
