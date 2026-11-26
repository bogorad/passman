package broker

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type vaultPINFixture struct {
	version string
	allow   bool
	calls   atomic.Int32
}

func (p *vaultPINFixture) Version(context.Context) (string, error) { return p.version, nil }
func (p *vaultPINFixture) Verify(ctx context.Context, pin []byte) (bool, error) {
	p.calls.Add(1)
	return p.allow && string(pin) == "654321" && ctx.Err() == nil, nil
}

type combinedApprovalFixture struct {
	first, regular atomic.Int32
	allow          bool
	pin            string
	before         func()
	mu             sync.Mutex
	unlockItem     Item
	regularItem    Item
}

func (u *combinedApprovalFixture) ApproveUnlock(ctx context.Context, _ Principal, _ BrowserContext, _ FillPlan, _, _ string, item Item) (Approval, []byte, error) {
	u.first.Add(1)
	u.mu.Lock()
	u.unlockItem = item
	u.mu.Unlock()
	if u.before != nil {
		u.before()
	}
	return Approval{AllowOnce: u.allow}, []byte(u.pin), ctx.Err()
}
func (u *combinedApprovalFixture) Approve(_ context.Context, _ Principal, _ BrowserContext, _ FillPlan, item Item) (Approval, error) {
	u.regular.Add(1)
	u.mu.Lock()
	u.regularItem = item
	u.mu.Unlock()
	return Approval{AllowOnce: u.allow, ItemID: item.ID}, nil
}
func combinedRig(t *testing.T) (*rig, *vaultPINFixture, *combinedApprovalFixture) {
	t.Helper()
	r := setup(t)
	pin := &vaultPINFixture{version: "vault-only-v1", allow: true}
	ui := &combinedApprovalFixture{allow: true, pin: "654321"}
	r.b.config.FixtureStandaloneUnlock = false
	r.b.config.FirstRequestUI = ui
	r.b.pin = pin
	r.b.approver = ui
	if err := r.b.DesktopLocked(context.Background()); err != nil {
		t.Fatal(err)
	}
	return r, pin, ui
}
func approveNamed(r *rig, id string) Response { return approveNamedItem(r, id, "fixture-account") }
func approveNamedItem(r *rig, id, item string) Response {
	c := target()
	p := plan(c)
	p.OperationID = id
	q := request("native-approve")
	q.Context = &c
	q.Plan = &p
	q.ItemID = item
	return r.s.Handle(context.Background(), q)
}
func TestVaultPINOncePerDesktopPeriodAndApprovalEveryRequest(t *testing.T) {
	r, pin, ui := combinedRig(t)
	if out := approveNamed(r, "desktop-locked"); out.Code != "locked" {
		t.Fatal("desktop lock allowed prompt")
	}
	if out := r.s.Handle(context.Background(), request("native-unlock")); out.Code != "unsupported-operation" {
		t.Fatal("browser unlocked desktop/vault")
	}
	if ui.first.Load() != 0 || pin.calls.Load() != 0 {
		t.Fatal("state-only path prompted")
	}
	if err := r.b.DesktopUnlocked(context.Background()); err != nil {
		t.Fatal(err)
	}
	for i := range 2 {
		a := approveNamed(r, fmt.Sprintf("fill-%d", i))
		if a.Type != "native-approved" {
			t.Fatal(a.Code)
		}
		if out := r.s.Handle(context.Background(), releaseRequest(a)); out.Type != "native-released" {
			t.Fatal(out.Code)
		}
	}
	if ui.first.Load() != 1 || ui.regular.Load() != 1 || pin.calls.Load() != 1 {
		t.Fatal("PIN not reused or request approval skipped")
	}
	r.clock.add(24 * time.Hour)
	out := r.s.Handle(context.Background(), request("native-status"))
	if out.Lock.Locked || out.Lock.ExpiresAt != nil {
		t.Fatal("clock expired vault PIN session")
	}
	if a := approveNamed(r, "after-day"); a.Type != "native-approved" {
		t.Fatal(a.Code)
	}
	if ui.first.Load() != 1 || ui.regular.Load() != 2 || pin.calls.Load() != 1 {
		t.Fatal("timer asked for PIN again")
	}
	if err := r.b.DesktopLocked(context.Background()); err != nil {
		t.Fatal(err)
	}
	if a := approveNamed(r, "locked-again"); a.Code != "locked" {
		t.Fatal("desktop lock did not block prompt")
	}
	if err := r.b.DesktopUnlocked(context.Background()); err != nil {
		t.Fatal(err)
	}
	if a := approveNamed(r, "new-desktop-period"); a.Type != "native-approved" {
		t.Fatal(a.Code)
	}
	if ui.first.Load() != 2 || pin.calls.Load() != 2 {
		t.Fatal("new desktop period skipped PIN")
	}
}
func TestFirstDenyWrongVaultPINAndLockDuringPromptDoNotExtract(t *testing.T) {
	for _, cause := range []string{"deny", "wrong-vault-pin", "desktop-lock"} {
		t.Run(cause, func(t *testing.T) {
			r, pin, ui := combinedRig(t)
			if err := r.b.DesktopUnlocked(context.Background()); err != nil {
				t.Fatal(err)
			}
			switch cause {
			case "deny":
				ui.allow = false
			case "wrong-vault-pin":
				ui.pin = "123456"
			case "desktop-lock":
				ui.before = func() { _ = r.b.DesktopLocked(context.Background()) }
			}
			if out := approveNamed(r, "first"); out.Type != "native-error" {
				t.Fatal("initial gate accepted")
			}
			if r.backend.Reads != 0 || !r.b.state().Locked {
				t.Fatal("denial exposed vault")
			}
			if cause == "deny" && pin.calls.Load() != 0 {
				t.Fatal("deny verified PIN")
			}
		})
	}
}
func TestLaterDenyDoesNotRepeatPINOrExtract(t *testing.T) {
	r, pin, ui := combinedRig(t)
	_ = r.b.DesktopUnlocked(context.Background())
	if a := approveNamed(r, "first"); a.Type != "native-approved" {
		t.Fatal(a.Code)
	}
	ui.allow = false
	if out := approveNamed(r, "second"); out.Code != "denied" {
		t.Fatal("later denial ignored")
	}
	if ui.first.Load() != 1 || ui.regular.Load() != 1 || pin.calls.Load() != 1 || r.backend.Reads != 0 || r.b.state().Locked {
		t.Fatal("later denial changed PIN session or extracted")
	}
}
func TestRepeatedFirstDenyDoesNotConsumePINAttempts(t *testing.T) {
	r, pin, ui := combinedRig(t)
	if err := r.b.DesktopUnlocked(context.Background()); err != nil {
		t.Fatal(err)
	}
	ui.allow = false
	initialNext := r.b.nextAttempt
	for i := range 12 {
		if out := approveNamed(r, fmt.Sprintf("denial-%d", i)); out.Code != "denied" {
			t.Fatal("denial triggered throttle", out.Code)
		}
	}
	state, err := r.b.config.Attempts.Load()
	if err != nil || state != (AttemptState{}) || r.b.failures != 0 || !r.b.nextAttempt.Equal(initialNext) || pin.calls.Load() != 0 || r.backend.Reads != 0 {
		t.Fatal("denial consumed a PIN attempt")
	}
	ui.allow = true
	if out := approveNamed(r, "allow-after-denials"); out.Type != "native-approved" {
		t.Fatal("denials prevented later ALLOW", out.Code)
	}
	if pin.calls.Load() != 1 {
		t.Fatal("ALLOW did not verify exactly once")
	}
}
func TestCombinedApprovalPersistsBeforePINVerification(t *testing.T) {
	r, pin, ui := combinedRig(t)
	_ = r.b.DesktopUnlocked(context.Background())
	r.b.config.Attempts = failedAttemptStore{}
	if out := approveNamed(r, "counter-unavailable"); out.Code != "unavailable" {
		t.Fatal("counter failure ignored", out.Code)
	}
	if ui.first.Load() != 1 || pin.calls.Load() != 0 || r.backend.Reads != 0 {
		t.Fatal("verification ran before attempt persistence")
	}
}

type cancellationAwarePIN struct {
	PINAuthority
	cancel context.CancelFunc
	once   sync.Once
}

func (p *cancellationAwarePIN) Version(ctx context.Context) (string, error) {
	if p.cancel != nil {
		p.once.Do(p.cancel)
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	return p.PINAuthority.Version(ctx)
}

type cancellationAwareBackend struct {
	Backend
	cancel context.CancelFunc
	once   sync.Once
}

func (b *cancellationAwareBackend) Ready(ctx context.Context) bool {
	if b.cancel != nil {
		b.once.Do(b.cancel)
	}
	return ctx.Err() == nil && b.Backend.Ready(ctx)
}
func TestCancelledRefreshKeepsOtherApprovedOperationsAndVaultPINSession(t *testing.T) {
	for _, stage := range []string{"before-refresh", "pin-version", "backend-ready"} {
		t.Run(stage, func(t *testing.T) {
			r, pin, _ := combinedRig(t)
			if err := r.b.DesktopUnlocked(context.Background()); err != nil {
				t.Fatal(err)
			}
			first := approveNamed(r, "cancelled")
			other := approveNamed(r, "other")
			if first.Type != "native-approved" || other.Type != "native-approved" {
				t.Fatal("approval setup")
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			version := &cancellationAwarePIN{PINAuthority: r.b.pin}
			backend := &cancellationAwareBackend{Backend: r.b.backend}
			switch stage {
			case "before-refresh":
				cancel()
			case "pin-version":
				version.cancel = cancel
			case "backend-ready":
				backend.cancel = cancel
			}
			r.b.pin = version
			r.b.backend = backend
			if out := r.s.Handle(ctx, releaseRequest(first)); out.Type != "native-error" || out.Values != nil {
				t.Fatal("cancelled request released values")
			}
			if r.b.state().Locked || r.backend.Reads != 0 || pin.calls.Load() != 1 {
				t.Fatal("request cancellation revoked shared PIN session")
			}
			if out := r.s.Handle(context.Background(), releaseRequest(other)); out.Type != "native-released" {
				t.Fatal("cancellation revoked another operation", out.Code)
			}
			if pin.calls.Load() != 1 {
				t.Fatal("cancellation repeated PIN")
			}
		})
	}
}

type multiAccountFixture struct{ Backend }

func (b multiAccountFixture) Matches(ctx context.Context, origin string) ([]Item, error) {
	items, err := b.Backend.Matches(ctx, origin)
	if err == nil && len(items) == 1 {
		second := items[0]
		second.ID = "fixture-account-2"
		items = append(items, second)
	}
	return items, err
}
func TestFirstApprovalUsesSelectedItemWithoutAccountChoice(t *testing.T) {
	for _, selection := range []string{"fixture-account", "fixture-account-2", "018f2e42-ffff-7bbb-8ccc-0123456789ab"} {
		t.Run(selection, func(t *testing.T) {
			r, pin, ui := combinedRig(t)
			r.b.backend = multiAccountFixture{r.backend}
			_ = r.b.DesktopUnlocked(context.Background())
			a := approveNamedItem(r, "multi", selection)
			if selection == "018f2e42-ffff-7bbb-8ccc-0123456789ab" {
				if a.Code != "item-not-found" {
					t.Fatal("forged item accepted", a.Code)
				}
			} else if a.Type != "native-approved" || a.Grant.ItemID != selection {
				t.Fatal("selected item ignored", a.Code)
			}
			if ui.first.Load() != 1 || ui.regular.Load() != 0 || pin.calls.Load() != 1 || r.backend.Reads != 0 {
				t.Fatal("selection repeated gate or extracted early")
			}
			if ui.unlockItem.ID != selection {
				t.Fatal("PIN dialog did not get the selected item")
			}
		})
	}
}
func TestLaterApprovalPassesSelectedItemToApprover(t *testing.T) {
	r, _, ui := combinedRig(t)
	r.b.backend = multiAccountFixture{r.backend}
	_ = r.b.DesktopUnlocked(context.Background())
	if a := approveNamedItem(r, "one", "fixture-account"); a.Type != "native-approved" {
		t.Fatal(a.Code)
	}
	if a := approveNamedItem(r, "two", "fixture-account-2"); a.Type != "native-approved" || a.Grant.ItemID != "fixture-account-2" {
		t.Fatal("second item not bound", a.Code)
	}
	if ui.regular.Load() != 1 || ui.regularItem.ID != "fixture-account-2" || ui.regularItem.Label != "Synthetic account" || ui.regularItem.Revision == "" {
		t.Fatal("approver did not get the whole selected item")
	}
	if a := approveNamedItem(r, "three", "018f2e42-ffff-7bbb-8ccc-0123456789ab"); a.Code != "item-not-found" || ui.regular.Load() != 1 {
		t.Fatal("unknown item prompted the user", a.Code)
	}
}
