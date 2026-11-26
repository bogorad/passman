package broker

import "context"

// MaxCount bounds one native-count reply.
const MaxCount = 10_000

// countBackend is implemented by backends that can count the saved logins for
// a frame without returning names, IDs or URIs. Fixtures may implement it.
type countBackend interface {
	Count(ctx context.Context, origin, frameURL string) (int, error)
}

// count answers native-count with exactly the rule match uses.
func (s *Session) count(ctx context.Context, c BrowserContext, frameURL string) (int, string) {
	b := s.broker
	if !b.backend.Ready(ctx) {
		return 0, "vault-locked"
	}
	cb, ok := b.backend.(countBackend)
	if !ok {
		return 0, "unavailable"
	}
	n, err := cb.Count(ctx, c.FrameOrigin, frameURL)
	if err != nil {
		if !b.backend.Ready(ctx) {
			return 0, "vault-locked"
		}
		return 0, "unavailable"
	}
	if n < 0 || n > MaxCount {
		return 0, "unavailable"
	}
	return n, ""
}
