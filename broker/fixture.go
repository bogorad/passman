package broker

import (
	"context"
	"sync"
)

// FixtureBackend is deliberately synthetic and memory-only. It cannot connect
// to a vault. Production packages must not select it as a fallback backend.
// The zero value is unlocked; SetLocked simulates rbw being locked or unlocked
// from outside, as rbw's agent does.
type FixtureBackend struct {
	mu     sync.Mutex
	Origin string
	locked bool
	Reads  int
	// HasTOTP makes the synthetic login report a TOTP secret.
	HasTOTP bool
}

// SetLocked changes the synthetic rbw state. It is not part of Backend: the
// broker never locks or unlocks the vault.
func (f *FixtureBackend) SetLocked(locked bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.locked = locked
}

func (f *FixtureBackend) Matches(_ context.Context, origin, _ string) ([]Item, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if origin != f.Origin || f.locked {
		return nil, nil
	}
	return []Item{{ID: "fixture-account", Label: "Synthetic account", Origin: f.Origin, Revision: "fixture-1", HasTOTP: f.HasTOTP, User: "synthetic-user"}}, nil
}

// Count matches Matches: one synthetic login for the fixture origin.
func (f *FixtureBackend) Count(_ context.Context, origin, _ string) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if origin != f.Origin || f.locked {
		return 0, nil
	}
	return 1, nil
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
func (f *FixtureBackend) Ready(context.Context) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return !f.locked
}

type FixturePIN struct{ Allow bool }

func (p FixturePIN) Version(context.Context) (string, error) { return "synthetic-pin-version", nil }
func (p FixturePIN) Verify(ctx context.Context, pin []byte) (bool, error) {
	return ctx.Err() == nil && p.Allow && string(pin) == "123456", nil
}
