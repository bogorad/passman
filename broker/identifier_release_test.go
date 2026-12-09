package broker

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func identifierRequest(c BrowserContext, itemID string) Request {
	q := request("native-release-identifier")
	q.Context = &c
	q.FrameURL = frameURL(c)
	q.ItemID = itemID
	return q
}

// An identifier release returns the username only: no Dux prompt, no PIN, no
// grant and no password.
func TestIdentifierReleaseReturnsUsernameOnly(t *testing.T) {
	r := setup(t)
	c := target()
	out := r.s.Handle(context.Background(), identifierRequest(c, "fixture-account"))
	if out.Type != "native-identifier" || out.Value != "synthetic-user" || out.Code != "" {
		t.Fatalf("unexpected release: %+v", out)
	}
	if out.Grant != nil || out.Values != nil {
		t.Fatalf("identifier release carried a grant or values: %+v", out)
	}
	if r.dux.calls.Load() != 0 {
		t.Fatal("identifier release prompted Dux")
	}
	if r.pinAuthorized() {
		t.Fatal("identifier release authorized the PIN")
	}
	if r.pin.prompts != 0 {
		t.Fatal("identifier release asked for the PIN")
	}
	// The username comes from the list metadata, so the release never reads the
	// vault with `rbw get --raw`.
	if r.backend.Reads != 0 {
		t.Fatalf("identifier release read the vault: %d", r.backend.Reads)
	}
	data, _ := json.Marshal(out)
	if string(data) != `{"version":"passsman/9","type":"native-identifier","requestId":"request","value":"synthetic-user"}` {
		t.Fatal(string(data))
	}
}

func TestIdentifierReleaseItemNotFound(t *testing.T) {
	r := setup(t)
	out := r.s.Handle(context.Background(), identifierRequest(target(), "fixture-account-2"))
	if out.Code != "item-not-found" || out.Value != "" {
		t.Fatalf("unexpected reply: %+v", out)
	}
	if r.backend.Reads != 0 || r.dux.calls.Load() != 0 {
		t.Fatal("item-not-found read a secret or prompted")
	}
}

func TestIdentifierReleaseNoUsername(t *testing.T) {
	r := setup(t)
	c := target()
	r.b.backend = manyItemsBackend{Backend: r.backend, items: []Item{
		{ID: "018f2e42-aaaa-7bbb-8ccc-000000000003", Label: "password only", Origin: c.FrameOrigin, Revision: "r", NoUsername: true},
	}}
	out := r.s.Handle(context.Background(), identifierRequest(c, "018f2e42-aaaa-7bbb-8ccc-000000000003"))
	if out.Code != "no-username" || out.Value != "" {
		t.Fatalf("unexpected reply: %+v", out)
	}
}

func TestIdentifierReleaseVaultLocked(t *testing.T) {
	r := setup(t)
	r.backend.SetLocked(true)
	out := r.s.Handle(context.Background(), identifierRequest(target(), "fixture-account"))
	if out.Code != "vault-locked" || out.Value != "" {
		t.Fatalf("unexpected reply: %+v", out)
	}
}

func TestIdentifierReleaseRateLimited(t *testing.T) {
	r := setup(t)
	c := target()
	for i := 0; i < identifierReleasePerMinute; i++ {
		if out := r.s.Handle(context.Background(), identifierRequest(c, "fixture-account")); out.Type != "native-identifier" {
			t.Fatalf("release %d: %+v", i, out)
		}
	}
	out := r.s.Handle(context.Background(), identifierRequest(c, "fixture-account"))
	if out.Code != "rate-limited" || out.Value != "" {
		t.Fatalf("over-limit reply: %+v", out)
	}
	// The window slides: after a minute the session may release again.
	r.clock.add(61 * time.Second)
	if out := r.s.Handle(context.Background(), identifierRequest(c, "fixture-account")); out.Type != "native-identifier" {
		t.Fatalf("after window: %+v", out)
	}
}

func TestIdentifierReleaseRequestIsStrict(t *testing.T) {
	c, _ := json.Marshal(target())
	ok := `{"version":"passsman/9","type":"native-release-identifier","requestId":"r","itemId":"fixture-account","frameUrl":"https://login.example.test/login","context":` + string(c) + `}`
	if _, err := decodeRequest([]byte(ok), true); err != nil {
		t.Fatal(err)
	}
	bad := map[string]string{
		"no context":  `{"version":"passsman/9","type":"native-release-identifier","requestId":"r","itemId":"fixture-account","frameUrl":"https://login.example.test/login"}`,
		"no item":     strings.Replace(ok, `"itemId":"fixture-account",`, ``, 1),
		"no frame":    strings.Replace(ok, `"frameUrl":"https://login.example.test/login",`, ``, 1),
		"plan":        strings.Replace(ok, `"itemId":"fixture-account"`, `"itemId":"fixture-account","plan":{}`, 1),
		"operation":   strings.Replace(ok, `"itemId":"fixture-account"`, `"itemId":"fixture-account","operation":{"operationId":"o","planDigest":"d"}`, 1),
		"grant id":    strings.Replace(ok, `"itemId":"fixture-account"`, `"itemId":"fixture-account","grantId":"g"`, 1),
		"unknown":     strings.Replace(ok, `"requestId":"r"`, `"requestId":"r","site":"Example"`, 1),
		"bad item":    strings.Replace(ok, `"itemId":"fixture-account"`, `"itemId":"not-an-id"`, 1),
		"bad version": strings.Replace(ok, `"version":"passsman/9"`, `"version":"passsman/8"`, 1),
	}
	for name, raw := range bad {
		if _, err := decodeRequest([]byte(raw), true); err == nil {
			t.Fatalf("%s: accepted the invalid request", name)
		}
	}
}
