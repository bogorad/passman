package broker

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func matchRequest(c BrowserContext) Request {
	q := request("native-match")
	q.Context = &c
	return q
}

type manyItemsBackend struct {
	Backend
	count int
}

func (b manyItemsBackend) Matches(ctx context.Context, origin string) ([]Item, error) {
	items := make([]Item, 0, b.count)
	for i := range b.count {
		items = append(items, Item{ID: fmt.Sprintf("018f2e42-aaaa-7bbb-8ccc-%012d", i), Label: fmt.Sprintf("name %d", i), Origin: origin, Revision: "r"})
	}
	return items, nil
}

func TestNativeMatchReturnsNamesOnly(t *testing.T) {
	r := setup(t)
	r.s.Handle(context.Background(), request("native-associate"))
	r.unlock(t)
	out := r.s.Handle(context.Background(), matchRequest(target()))
	if out.Type != "native-matches" || len(out.Items) != 1 || out.Items[0] != (MatchItem{ID: "fixture-account", Name: "Synthetic account"}) {
		t.Fatalf("%+v", out)
	}
	data, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"version":"passsman/1","type":"native-matches","requestId":"request","items":[{"id":"fixture-account","name":"Synthetic account"}]}`
	if string(data) != want {
		t.Fatal(string(data))
	}
	if r.backend.Reads != 0 || r.approval.calls.Load() != 0 {
		t.Fatal("match read secrets or prompted")
	}
}

func TestNativeMatchEmptyListIsPresentAndOtherResponsesHaveNoItems(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	c := target()
	c.FrameOrigin = "https://other.example.test"
	c.TopOrigin = c.FrameOrigin
	out := r.s.Handle(context.Background(), matchRequest(c))
	data, _ := json.Marshal(out)
	if out.Type != "native-matches" || !strings.Contains(string(data), `"items":[]`) {
		t.Fatal(string(data))
	}
	status, _ := json.Marshal(r.s.Handle(context.Background(), request("native-status")))
	if strings.Contains(string(status), "items") {
		t.Fatal(string(status))
	}
}

func TestNativeMatchLockedNotAssociatedAndLimits(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	if err := r.b.Lock(context.Background()); err != nil {
		t.Fatal(err)
	}
	if out := r.s.Handle(context.Background(), matchRequest(target())); out.Code != "vault-locked" {
		t.Fatal("locked backend listed names", out.Code)
	}
	r.unlock(t)
	r.b.desktopLocked = true
	if out := r.s.Handle(context.Background(), matchRequest(target())); out.Code != "vault-locked" {
		t.Fatal("desktop lock listed names", out.Code)
	}
	r.b.desktopLocked = false
	r.b.backend = manyItemsBackend{Backend: r.backend, count: 64}
	if out := r.s.Handle(context.Background(), matchRequest(target())); len(out.Items) != 64 {
		t.Fatal("64 items refused", out.Code)
	}
	r.b.backend = manyItemsBackend{Backend: r.backend, count: 65}
	if out := r.s.Handle(context.Background(), matchRequest(target())); out.Code != "unavailable" {
		t.Fatal("65 items allowed", out.Code)
	}
	b2 := setup(t)
	b2.s.associated = false
	if out := b2.s.Handle(context.Background(), matchRequest(target())); out.Code != "not-associated" {
		t.Fatal("unassociated match", out.Code)
	}
}

func TestNativeMatchAndItemIDStrictFields(t *testing.T) {
	c := target()
	ctx, _ := json.Marshal(c)
	ok := fmt.Sprintf(`{"version":"passsman/1","type":"native-match","requestId":"r","context":%s}`, ctx)
	if _, err := decodeRequest([]byte(ok), true); err != nil {
		t.Fatal("valid match rejected")
	}
	p, _ := json.Marshal(plan(c))
	bad := []string{
		`{"version":"passsman/1","type":"native-match","requestId":"r"}`,
		strings.Replace(ok, `"requestId":"r"`, `"requestId":"r","grantId":"g"`, 1),
		strings.Replace(ok, `"requestId":"r"`, `"requestId":"r","itemId":"fixture-account"`, 1),
		strings.Replace(ok, `"requestId":"r"`, fmt.Sprintf(`"requestId":"r","plan":%s`, p), 1),
		strings.Replace(ok, `"requestId":"r"`, `"requestId":"r","extra":1`, 1),
		fmt.Sprintf(`{"version":"passsman/1","type":"native-approve","requestId":"r","context":%s,"plan":%s}`, ctx, p),
		fmt.Sprintf(`{"version":"passsman/1","type":"native-approve","requestId":"r","itemId":"Not An ID","context":%s,"plan":%s}`, ctx, p),
		fmt.Sprintf(`{"version":"passsman/1","type":"native-release","requestId":"r","itemId":"fixture-account","context":%s,"operation":{"operationId":"o","planDigest":"d"},"grantId":"g"}`, ctx),
		`{"version":"passsman/1","type":"native-status","requestId":"r","itemId":"fixture-account"}`,
		`{"version":"passsman/1","type":"native-cancel","requestId":"r","grantId":"g","itemId":"fixture-account"}`,
	}
	for i, text := range bad {
		if _, err := decodeRequest([]byte(text), true); err == nil {
			t.Fatal("accepted invalid request", i)
		}
	}
	good := fmt.Sprintf(`{"version":"passsman/1","type":"native-approve","requestId":"r","itemId":"018f2e42-aaaa-7bbb-8ccc-0123456789ab","context":%s,"plan":%s}`, ctx, p)
	if q, err := decodeRequest([]byte(good), true); err != nil || q.ItemID != "018f2e42-aaaa-7bbb-8ccc-0123456789ab" {
		t.Fatal("valid approve rejected")
	}
	// Handle also validates, for callers that skip DecodeRequest.
	r := setup(t)
	r.unlock(t)
	q := request("native-approve")
	q.Context, q.Plan = &c, new(FillPlan)
	*q.Plan = plan(c)
	if out := r.s.Handle(context.Background(), q); out.Code != "invalid-request" {
		t.Fatal("approve without itemId", out.Code)
	}
	q = request("native-status")
	q.ItemID = "fixture-account"
	if out := r.s.Handle(context.Background(), q); out.Code != "invalid-request" {
		t.Fatal("itemId on status", out.Code)
	}
}

func TestApproveItemMustBeAMatchForTheFrameOrigin(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	if out := approveNamedItem(r, "unknown", "fixture-account-2"); out.Code != "item-not-found" || r.approval.calls.Load() != 0 {
		t.Fatal("unknown item", out.Code)
	}
	c := target()
	c.TopOrigin, c.FrameOrigin = "https://other.example.test", "https://other.example.test"
	p := plan(c)
	q := request("native-approve")
	q.Context, q.Plan, q.ItemID = &c, &p, "fixture-account"
	if out := r.s.Handle(context.Background(), q); out.Code != "item-not-found" || r.approval.calls.Load() != 0 {
		t.Fatal("item from another origin", out.Code)
	}
	if out := approveNamedItem(r, "known", "fixture-account"); out.Type != "native-approved" || out.Grant.ItemID != "fixture-account" {
		t.Fatal("matching item refused", out.Code)
	}
}

type wrongItemApprover struct{}

func (wrongItemApprover) Approve(context.Context, Principal, BrowserContext, FillPlan, Item) (Approval, error) {
	return Approval{ItemID: "fixture-account-2", AllowOnce: true}, nil
}

func TestApproverReturningAnotherItemIsDenied(t *testing.T) {
	r := setup(t)
	r.unlock(t)
	r.b.approver = wrongItemApprover{}
	if out := approveNamed(r, "wrong"); out.Code != "denied" {
		t.Fatal("different item accepted", out.Code)
	}
}

func TestRBWItemNameIsExactNameAndBadNamesAreSkipped(t *testing.T) {
	command := fixtureCommand(t)
	other := "018f2e42-aaaa-7bbb-8ccc-0123456789ac"
	third := "018f2e42-aaaa-7bbb-8ccc-0123456789ad"
	list := fmt.Sprintf(`[{"id":%q,"name":" Mail  Name ","user":"someone","folder":null,"uris":[%q],"type":"Login"},{"id":%q,"name":"bad\nname","user":null,"folder":null,"uris":[%q],"type":"Login"},{"id":%q,"name":"","user":null,"folder":null,"uris":[%q],"type":"Login"}]`,
		syntheticItemID, fixtureOrigin+"/a", other, fixtureOrigin+"/b", third, fixtureOrigin+"/c")
	command.Environment = append(command.Environment, "PASSSMAN_COMMAND_LIST="+list)
	cache := filepath.Join(t.TempDir(), "cache")
	if err := os.WriteFile(cache, []byte("synthetic"), 0600); err != nil {
		t.Fatal(err)
	}
	r := &RBWBackend{Command: command, CachePath: cache}
	if err := r.Unlock(context.Background()); err != nil {
		t.Fatal(err)
	}
	items, err := r.Matches(context.Background(), fixtureOrigin)
	if err != nil || len(items) != 1 || items[0].ID != syntheticItemID || items[0].Label != " Mail  Name " {
		t.Fatalf("%+v %v", items, err)
	}
}
