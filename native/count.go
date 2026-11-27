package broker

import "context"

// MaxCount bounds one native-count reply.
const MaxCount = 10_000

// count answers native-count with exactly the rule match uses.
func (s *Session) count(ctx context.Context, c BrowserContext, frameURL string) (int, string) {
	b := s.broker
	if !b.backend.Ready(ctx) {
		return 0, "vault-locked"
	}
	items, err := b.backend.Matches(ctx, c.FrameOrigin, frameURL)
	if err != nil {
		if !b.backend.Ready(ctx) {
			return 0, "vault-locked"
		}
		return 0, "unavailable"
	}
	n := 0
	for _, item := range items {
		if item.NoUsername && item.NoPassword {
			continue
		}
		n++
	}
	if n > MaxCount {
		return 0, "unavailable"
	}
	return n, ""
}
