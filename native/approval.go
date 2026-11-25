package broker

import "context"

// approveRequest shows exactly one ALLOW/DENY decision. Before the first use of
// this desktop-unlock period, the same dialog carries the separate vault PIN.
// Metadata is unavailable until rbw unlock; multiple matches therefore require
// one subsequent account-only chooser, without a second PIN or approval prompt.
func (b *Broker) approveRequest(ctx context.Context, p Principal, c BrowserContext, plan FillPlan, authFlow, purpose string, regular func(context.Context, []Item) (Approval, error)) (Approval, []Item, string) {
	b.refresh(ctx)
	b.mu.Lock()
	locked, desktopLocked := b.locked, b.desktopLocked
	b.mu.Unlock()
	if desktopLocked {
		return Approval{}, nil, "locked"
	}
	first := false
	var approval Approval
	if locked {
		if b.config.FirstRequestUI == nil {
			return Approval{}, nil, "locked"
		}
		code := b.unlockWith(ctx, func() (bool, error) {
			first = true
			var pin []byte
			var err error
			approval, pin, err = b.config.FirstRequestUI.ApproveUnlock(ctx, p, c, plan, authFlow, purpose)
			defer clear(pin)
			if err != nil {
				return false, err
			}
			if !approval.AllowOnce || (c.FrameOrigin != c.TopOrigin && !approval.AllowEmbedding) {
				return false, nil
			}
			if ctx.Err() != nil {
				return false, ctx.Err()
			}
			return b.verifyAttempt(func() (bool, error) { return b.pin.(PINVerifier).Verify(ctx, pin) })
		})
		if code != "" {
			return Approval{}, nil, code
		}
	}
	if ctx.Err() != nil {
		return Approval{}, nil, "cancelled"
	}
	items, err := b.backend.Matches(ctx, c.FrameOrigin)
	if err != nil {
		return Approval{}, nil, "unavailable"
	}
	allowed := make([]Item, 0, len(items))
	for _, item := range items {
		if item.Origin == c.FrameOrigin && validText(item.ID, 512) && validText(item.Revision, 512) {
			allowed = append(allowed, item)
		}
	}
	if len(allowed) == 0 {
		return Approval{}, nil, "denied"
	}
	if first {
		if len(allowed) == 1 {
			approval.ItemID = allowed[0].ID
		} else {
			approval.ItemID, err = b.config.FirstRequestUI.SelectAccount(ctx, p, c, plan, append([]Item(nil), allowed...))
		}
	} else {
		approval, err = regular(ctx, append([]Item(nil), allowed...))
	}
	if err != nil {
		return Approval{}, nil, "unavailable"
	}
	if !approval.AllowOnce || approval.ItemID == "" || (c.FrameOrigin != c.TopOrigin && !approval.AllowEmbedding) {
		return Approval{}, nil, "denied"
	}
	return approval, allowed, ""
}
