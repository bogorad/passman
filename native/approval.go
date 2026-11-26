package broker

import "context"

// approveRequest shows exactly one ALLOW/DENY decision. Before the first use of
// this desktop-unlock period, the same dialog carries the separate vault PIN.
// Metadata is unavailable until rbw unlock, so a selected item is checked
// against the matches only after the PIN step.
//
// selectedID is the item the user chose in the browser (fill requests). With
// it, the host UI sees only that item and no account choice happens. Flow
// requests pass "" and keep the old multi-item behaviour: after the first-request
// PIN dialog, one match is taken, and several matches go to the regular approver.
func (b *Broker) approveRequest(ctx context.Context, p Principal, c BrowserContext, plan FillPlan, authFlow, purpose, selectedID string, regular func(context.Context, []Item) (Approval, error)) (Approval, []Item, string) {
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
			// The name is not readable yet; the host UI gets the ID only.
			var selected Item
			if selectedID != "" {
				selected = Item{ID: selectedID, Origin: c.FrameOrigin}
			}
			approval, pin, err = b.config.FirstRequestUI.ApproveUnlock(ctx, p, c, plan, authFlow, purpose, selected)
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
	if selectedID != "" {
		var chosen []Item
		for _, item := range allowed {
			if item.ID == selectedID {
				chosen = []Item{item}
				break
			}
		}
		if chosen == nil {
			return Approval{}, nil, "item-not-found"
		}
		allowed = chosen
	}
	if len(allowed) == 0 {
		return Approval{}, nil, "denied"
	}
	if first && (selectedID != "" || len(allowed) == 1) {
		approval.ItemID = allowed[0].ID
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
