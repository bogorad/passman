package broker

import (
	"context"
	"sync"
)

// FixtureBackend is deliberately synthetic and memory-only. It cannot connect
// to a vault. Production packages must not select it as a fallback backend.
type FixtureBackend struct {
	mu     sync.Mutex
	Origin string
	locked bool
	Reads  int
}

func (f *FixtureBackend) Matches(_ context.Context, origin string) ([]Item, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if origin != f.Origin || f.locked {
		return nil, nil
	}
	return []Item{{ID: "fixture-account", Label: "Synthetic account", Origin: f.Origin, Revision: "fixture-1"}}, nil
}
func (f *FixtureBackend) Extract(_ context.Context, id string, sources []string) (map[string]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.locked || id != "fixture-account" {
		return nil, errInvalid
	}
	f.Reads++
	values := map[string]string{}
	for _, source := range sources {
		switch source {
		case "username":
			values[source] = "synthetic-user"
		case "saved-password":
			values[source] = "synthetic-password-no-account"
		case "otp":
			values[source] = "012345"
		default:
			return nil, errInvalid
		}
	}
	return values, nil
}
func (f *FixtureBackend) Unlock(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.locked = false
	return nil
}
func (f *FixtureBackend) Lock(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.locked = true
	return nil
}
func (f *FixtureBackend) Ready(context.Context) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return !f.locked
}

type FixturePIN struct{ Allow bool }

func (p FixturePIN) PromptAndVerify(context.Context) (bool, error) { return p.Allow, nil }
func (p FixturePIN) Version(context.Context) (string, error)       { return "synthetic-pin-version", nil }
func (p FixturePIN) Verify(ctx context.Context, pin []byte) (bool, error) {
	return ctx.Err() == nil && p.Allow && string(pin) == "123456", nil
}

type FixtureApprover struct {
	Allow          bool
	AllowEmbedding bool
}

func (a FixtureApprover) Approve(_ context.Context, _ Principal, _ BrowserContext, _ FillPlan, items []Item) (Approval, error) {
	if !a.Allow || len(items) != 1 {
		return Approval{}, nil
	}
	return Approval{ItemID: items[0].ID, AllowOnce: true, AllowEmbedding: a.AllowEmbedding}, nil
}
