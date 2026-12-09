package broker

import (
	"context"
	"errors"
	"time"
)

// matchedItems returns the items for the frame origin that pass metadata checks.
func (b *Broker) matchedItems(ctx context.Context, origin, frameURL string) ([]Item, string) {
	if !b.backend.Ready(ctx) {
		return nil, "locked"
	}
	items, err := b.backend.Matches(ctx, origin, frameURL)
	if err != nil {
		if errors.Is(err, errIndexBuilding) {
			return nil, "index-building"
		}
		return nil, "unavailable"
	}
	allowed := make([]Item, 0, len(items))
	for _, item := range items {
		if item.Origin == origin && validText(item.ID, 512) && validText(item.Label, 512) && validText(item.Revision, 512) {
			allowed = append(allowed, item)
		}
	}
	return allowed, ""
}

func (b *Broker) duxPromptFor(label string, c BrowserContext, overwrite, totp, jev bool) DuxPrompt {
	b.mu.Lock()
	required := !b.pinAuthorized
	b.mu.Unlock()
	prompt := DuxPrompt{Item: label, Site: c.FrameOrigin, PINRequired: required, Overwrite: overwrite, TOTP: totp, Jev: jev}
	if c.TopOrigin != c.FrameOrigin {
		// The prompt shows both origins; the answer approves the embedding.
		prompt.EmbeddedIn = c.TopOrigin
	}
	return prompt
}

// continuationLifetime bounds a one-time code continuation after a login fill.
const continuationLifetime = 120 * time.Second

// useContinuation consumes the one-time code continuation of (session, tabID)
// when it matches the item and the PIN epoch and it is unused and not expired.
func (b *Broker) useContinuation(s *Session, tabID int64, itemID string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	c := s.continuations[tabID]
	if c == nil || c.used || c.itemID != itemID || c.epoch != b.epoch {
		return false
	}
	if b.config.Now().Sub(c.created) >= continuationLifetime {
		return false
	}
	c.used = true
	return true
}

// approveFill shows one Dux prompt for the item the user chose in the browser.
// When the PIN is not yet authorized the same prompt asks for it. Without a
// connected Dux it fails before any item metadata or credential is read.
func (b *Broker) approveFill(ctx context.Context, s *Session, c BrowserContext, plan FillPlan, itemID, frameURL string, jevRoles bool) (*Item, bool, string) {
	if !b.dux.Connected() {
		return nil, false, "dux-unavailable"
	}
	b.refresh(ctx)
	items, code := b.matchedItems(ctx, c.FrameOrigin, frameURL)
	if code != "" {
		return nil, false, code
	}
	var selected *Item
	for _, item := range items {
		if item.ID == itemID {
			x := item
			selected = &x
			break
		}
	}
	if selected == nil {
		return nil, false, "item-not-found"
	}
	if code = missingValue(*selected, plan); code != "" {
		return nil, false, code
	}
	if plan.Operation == "otp" {
		if !selected.HasTOTP {
			return nil, false, "no-totp"
		}
		if b.useContinuation(s, c.TabID, selected.ID) {
			// The notice is sent after the fill reports success, not now.
			return selected, true, ""
		}
		prompt := b.duxPromptFor(selected.Label, c, plan.Overwrite == "explicitly-approved", false, jevRoles)
		prompt.OTP = true
		if code = b.duxApprove(ctx, prompt); code != "" {
			return nil, false, code
		}
		if ctx.Err() != nil {
			return nil, false, "cancelled"
		}
		return selected, false, ""
	}
	if code = b.duxApprove(ctx, b.duxPromptFor(selected.Label, c, plan.Overwrite == "explicitly-approved", wantsTOTP(*selected, plan), jevRoles)); code != "" {
		return nil, false, code
	}
	if ctx.Err() != nil {
		return nil, false, "cancelled"
	}
	return selected, false, ""
}

// approveFlow serves the generation/capture flows, which stay disabled in the
// real host. When the PIN is not authorized, one Dux prompt asks for it together
// with the approval; a single match then needs no second prompt. Otherwise the
// flow approver chooses among the matches.
func (b *Broker) approveFlow(ctx context.Context, p Principal, c BrowserContext, plan FillPlan, authFlow, purpose string) (Approval, []Item, string) {
	b.refresh(ctx)
	allowed, code := b.matchedItems(ctx, c.FrameOrigin, c.FrameOrigin+"/")
	if code != "" {
		return Approval{}, nil, code
	}
	if len(allowed) == 0 {
		return Approval{}, nil, "denied"
	}
	b.mu.Lock()
	needPIN := !b.pinAuthorized
	b.mu.Unlock()
	first := false
	if needPIN {
		label := "Several accounts"
		if len(allowed) == 1 {
			label = allowed[0].Label
		}
		if code = b.duxApprove(ctx, b.duxPromptFor(label, c, false, false, false)); code != "" {
			return Approval{}, nil, code
		}
		first = true
	}
	if ctx.Err() != nil {
		return Approval{}, nil, "cancelled"
	}
	var approval Approval
	if first && len(allowed) == 1 {
		approval = Approval{ItemID: allowed[0].ID, AllowOnce: true, AllowEmbedding: true}
	} else {
		var err error
		approval, err = b.config.Flows.Approver.ApproveFlow(ctx, p, c, plan, authFlow, purpose, append([]Item(nil), allowed...))
		if err != nil {
			return Approval{}, nil, "unavailable"
		}
	}
	if !approval.AllowOnce || approval.ItemID == "" || (c.FrameOrigin != c.TopOrigin && !approval.AllowEmbedding) {
		return Approval{}, nil, "denied"
	}
	return approval, allowed, ""
}

// missingValue says, before the approval prompt, that the plan needs a saved
// value that the item does not have. The index flags come from `rbw get --raw`.
func missingValue(item Item, p FillPlan) string {
	for _, a := range p.Assignments {
		switch {
		case a.Source == "saved-password" && item.NoPassword:
			return "no-password"
		case a.Source == "username" && item.NoUsername:
			return "no-username"
		}
	}
	return ""
}
