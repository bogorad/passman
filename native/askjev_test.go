package broker

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
)

// fakeJev answers native-ask-jev in tests.
type fakeJev struct {
	mu     sync.Mutex
	result JevResult
	err    error
	calls  int
	forms  []JevForm
	block  chan struct{}
}

func (f *fakeJev) Ask(ctx context.Context, form JevForm) (JevResult, error) {
	f.mu.Lock()
	f.calls++
	f.forms = append(f.forms, form)
	result, err, block := f.result, f.err, f.block
	f.mu.Unlock()
	if block != nil {
		<-block
	}
	return result, err
}

func askRequest(form JevForm) Request {
	c := target()
	q := request("native-ask-jev")
	q.Context = &c
	q.Form = &form
	return q
}

func TestNativeAskJevWire(t *testing.T) {
	r := setup(t)
	fake := &fakeJev{result: JevResult{Username: 2, Password: 3, SignIn: 0.754}}
	r.b.config.Jev = fake
	out := r.s.Handle(context.Background(), askRequest(jevForm()))
	data, _ := json.Marshal(out)
	if string(data) != `{"version":"passsman/6","type":"native-jev","requestId":"request","jev":{"username":2,"password":3,"signIn":0.75}}` {
		t.Fatal(string(data))
	}
	// A null role stays on the wire as null.
	fake.result = JevResult{Password: 3, SignIn: 0.5}
	data, _ = json.Marshal(r.s.Handle(context.Background(), askRequest(jevForm())))
	if !strings.Contains(string(data), `"username":null,"password":3`) {
		t.Fatal(string(data))
	}
	// The vault can be locked: Jev needs no vault.
	r.backend.SetLocked(true)
	if out := r.s.Handle(context.Background(), askRequest(jevForm())); out.Type != "native-jev" {
		t.Fatalf("%+v", out)
	}
	if r.dux.calls.Load() != 0 || r.backend.Reads != 0 {
		t.Fatal("ask-jev prompted or read the vault")
	}
}

func TestNativeAskJevErrorsAreFixedCodes(t *testing.T) {
	r := setup(t)
	fake := &fakeJev{}
	r.b.config.Jev = fake
	for _, tc := range []struct {
		err  error
		code string
	}{{ErrJevNoFields, "jev-no-fields"}, {ErrJevUnavailable, "jev-unavailable"}, {errors.New("tskey-LEAK"), "jev-unavailable"}} {
		fake.err = tc.err
		out := r.s.Handle(context.Background(), askRequest(jevForm()))
		data, _ := json.Marshal(out)
		if out.Type != "native-error" || out.Code != tc.code || strings.Contains(string(data), "LEAK") {
			t.Fatalf("%s", data)
		}
	}
	// A result that fails the checks again is refused: the extension never sees it.
	fake.err = nil
	fake.result = JevResult{Username: 1, Password: 3}
	if out := r.s.Handle(context.Background(), askRequest(jevForm())); out.Code != "jev-no-fields" {
		t.Fatalf("%+v", out)
	}
	fake.result = JevResult{Username: 2, Password: 2}
	if out := r.s.Handle(context.Background(), askRequest(jevForm())); out.Code != "jev-no-fields" {
		t.Fatalf("%+v", out)
	}
	r.b.config.Jev = nil
	if out := r.s.Handle(context.Background(), askRequest(jevForm())); out.Code != "unsupported-operation" {
		t.Fatalf("%+v", out)
	}
	r.s.associated = false
	if out := r.s.Handle(context.Background(), askRequest(jevForm())); out.Code != "not-associated" {
		t.Fatalf("%+v", out)
	}
}

func TestNativeAskJevOneAtATime(t *testing.T) {
	r := setup(t)
	fake := &fakeJev{result: JevResult{Username: 2, Password: 3}, block: make(chan struct{})}
	r.b.config.Jev = fake
	done := make(chan Response)
	go func() { done <- r.s.Handle(context.Background(), askRequest(jevForm())) }()
	for {
		fake.mu.Lock()
		n := fake.calls
		fake.mu.Unlock()
		if n == 1 {
			break
		}
	}
	if out := r.s.Handle(context.Background(), askRequest(jevForm())); out.Code != "jev-unavailable" {
		t.Fatalf("%+v", out)
	}
	close(fake.block)
	if out := <-done; out.Type != "native-jev" {
		t.Fatalf("%+v", out)
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if fake.calls != 1 {
		t.Fatalf("calls %d", fake.calls)
	}
}

func TestAskJevRequestIsStrict(t *testing.T) {
	c, _ := json.Marshal(target())
	form, _ := json.Marshal(jevForm())
	ok := `{"version":"passsman/6","type":"native-ask-jev","requestId":"r","context":` + string(c) + `,"form":` + string(form) + `}`
	if _, err := decodeRequest([]byte(ok), true); err != nil {
		t.Fatal(err)
	}
	bad := map[string]string{
		"no form":      `{"version":"passsman/6","type":"native-ask-jev","requestId":"r","context":` + string(c) + `}`,
		"no context":   `{"version":"passsman/6","type":"native-ask-jev","requestId":"r","form":` + string(form) + `}`,
		"frame url":    strings.Replace(ok, `"requestId":"r"`, `"requestId":"r","frameUrl":"https://login.example.test/"`, 1),
		"site name":    strings.Replace(ok, `"requestId":"r"`, `"requestId":"r","site":"Example"`, 1),
		"input value":  strings.Replace(ok, `"flags":[]`, `"flags":[],"value":"hunter2"`, 1),
		"form url":     strings.Replace(ok, `"title":"Sign in"`, `"title":"Sign in","url":"https://x.test"`, 1),
		"missing key":  strings.Replace(ok, `"ariaLabel":"",`, ``, 1),
		"null label":   strings.Replace(ok, `"label":"Search"`, `"label":null`, 1),
		"null flags":   strings.Replace(ok, `"flags":["search"]`, `"flags":null`, 1),
		"dup key":      strings.Replace(ok, `"title":"Sign in"`, `"title":"a","title":"b"`, 1),
		"bad type":     strings.Replace(ok, `"type":"password"`, `"type":"checkbox"`, 1),
		"form on type": strings.Replace(ok, `native-ask-jev`, `native-match`, 1),
	}
	for name, raw := range bad {
		if _, err := decodeRequest([]byte(raw), true); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestMappingRequestsAreStrict(t *testing.T) {
	d, _ := json.Marshal(mapping("jev-a", mapOrigin))
	cases := map[string]bool{
		`{"version":"passsman/6","type":"native-mappings-list","requestId":"r"}`:                                            true,
		`{"version":"passsman/6","type":"native-mappings-list","requestId":"r","origin":"https://login.example.test"}`:      true,
		`{"version":"passsman/6","type":"native-mappings-list","requestId":"r","origin":"https://x.test/a"}`:                false,
		`{"version":"passsman/6","type":"native-mappings-list","requestId":"r","after":"jev-a"}`:                            true,
		`{"version":"passsman/6","type":"native-mappings-list","requestId":"r","mappingId":"a"}`:                            false,
		`{"version":"passsman/6","type":"native-mapping-put","requestId":"r","mapping":` + string(d) + `}`:                  true,
		`{"version":"passsman/6","type":"native-mapping-put","requestId":"r"}`:                                              false,
		`{"version":"passsman/6","type":"native-mapping-put","requestId":"r","mapping":{"id":"a"}}`:                         false,
		`{"version":"passsman/6","type":"native-mapping-delete","requestId":"r","mappingId":"jev-a"}`:                       true,
		`{"version":"passsman/6","type":"native-mapping-delete","requestId":"r"}`:                                           false,
		`{"version":"passsman/6","type":"native-mapping-delete","requestId":"r","mappingId":"a","origin":"https://x.test"}`: false,
		`{"version":"passsman/3","type":"native-mappings-list","requestId":"r"}`:                                            false,
	}
	for raw, want := range cases {
		_, err := decodeRequest([]byte(raw), true)
		if (err == nil) != want {
			t.Errorf("%.90s: accepted=%v want %v", raw, err == nil, want)
		}
	}
}

func TestApproveJevRolesReachesDux(t *testing.T) {
	for _, flag := range []bool{true, false} {
		r := setup(t)
		r.green(t)
		c := target()
		p := plan(c)
		q := request("native-approve")
		q.Context, q.FrameURL, q.Plan, q.ItemID, q.JevRoles = &c, frameURL(c), &p, "fixture-account", flag
		if out := r.s.Handle(context.Background(), q); out.Type != "native-approved" {
			t.Fatalf("%+v", out)
		}
		if r.dux.lastPrompt().Jev != flag {
			t.Fatalf("flag %v", flag)
		}
	}
	// jevRoles belongs to native-approve only.
	c, _ := json.Marshal(target())
	raw := `{"version":"passsman/6","type":"native-match","requestId":"r","jevRoles":true,"frameUrl":"https://login.example.test/","context":` + string(c) + `}`
	if _, err := decodeRequest([]byte(raw), true); err == nil {
		t.Fatal("jevRoles on native-match accepted")
	}
}

func TestDuxPromptCarriesJevFlag(t *testing.T) {
	for _, flag := range []bool{true, false} {
		h := newDuxHarness(t)
		c := h.connect()
		p := testPrompt
		p.Jev = flag
		ch := h.prompt(context.Background(), p)
		m := c.read()
		if m["type"] != "prompt" || m["jev"] != flag || m["version"] != "passman-dux/4" {
			t.Fatalf("got %v", m)
		}
		c.answer(m["id"].(string), false, "")
		getResult(t, ch)
	}
}

func TestHostConfigJevKeys(t *testing.T) {
	base := `{"extensionOrigin":"chrome-extension://abcdefghijklmnopabcdefghijklmnop/","account":"a","vaultPinHelper":"/bin/pin","vaultPinStore":"/home/u/.local/state/passman/pin","rbw":"/bin/rbw","rbwCache":"/home/u/.cache/rbw/x.json","attemptsPath":"/home/u/.local/state/passman/attempts","relayExecutable":"/bin/bridge"`
	cfg, err := ParseHostConfig([]byte(base + `}`))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.JevKeyFile != "/run/secrets/api_keys/typesafe_ai" || cfg.JevModel != "jev-1.14.0" || cfg.JevMinConfidence != 0.8 || cfg.MappingsPath != "/home/u/.local/state/passman/mappings.json" {
		t.Fatalf("%+v", cfg)
	}
	cfg, err = ParseHostConfig([]byte(base + `,"jevKeyFile":"/k/key","jevModel":"jev-x","jevMinConfidence":0.9,"mappingsPath":"/m/maps.json"}`))
	if err != nil || cfg.JevKeyFile != "/k/key" || cfg.JevModel != "jev-x" || cfg.JevMinConfidence != 0.9 || cfg.MappingsPath != "/m/maps.json" {
		t.Fatalf("%v %+v", err, cfg)
	}
	if cfg.Diagnostics {
		t.Fatal("diagnostics must default to off")
	}
	cfg, err = ParseHostConfig([]byte(base + `,"diagnostics":true}`))
	if err != nil || !cfg.Diagnostics {
		t.Fatalf("%v %+v", err, cfg)
	}
	for _, extra := range []string{`,"jevKeyFile":"key"`, `,"jevKeyFile":"/k/../key"`, `,"mappingsPath":"rel"`, `,"jevMinConfidence":0.2`, `,"jevMinConfidence":1.5`, `,"jevModel":"a\nb"`, `,"jevKey":"x"`} {
		if _, err := ParseHostConfig([]byte(base + extra + `}`)); err == nil {
			t.Errorf("accepted %s", extra)
		}
	}
}
