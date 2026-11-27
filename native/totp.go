package broker

import (
	"context"
	"time"
)

// totpBackend is implemented by a backend that can read the current one-time
// code of an item. *RBWBackend does. The code buffer belongs to the caller.
type totpBackend interface {
	Code(ctx context.Context, id string) ([]byte, error)
}

// totpTimeout bounds one `rbw code` run and the send to Dux.
const totpTimeout = 20 * time.Second

// passwordHandle is the handle of the saved-password assignment of a plan, or
// "" when the plan has none.
func passwordHandle(p FillPlan) string {
	for _, a := range p.Assignments {
		if a.Source == "saved-password" {
			return a.Handle
		}
	}
	return ""
}

// wantsTOTP is true when the approval prompt tells the user that the one-time
// code goes to the clipboard: the item has TOTP and the plan fills the password.
func wantsTOTP(item Item, p FillPlan) bool {
	return item.HasTOTP && passwordHandle(p) != ""
}

// passwordWritten is true only when the extension reports that the saved
// password was written to the page: the status is filled or partial and the
// completed handles hold the password handle of the plan.
func passwordWritten(p FillPlan, status string, completed []string) bool {
	if status != "filled" && status != "partial" {
		return false
	}
	handle := passwordHandle(p)
	if handle == "" {
		return false
	}
	for _, h := range completed {
		if h == handle {
			return true
		}
	}
	return false
}

// filled handles native-filled: the final fill result from the extension. It
// is accepted once for a consumed grant. When the item has TOTP and the
// password was written, the one-time code goes to Dux in the background. The
// reply to the extension never depends on it and never holds the code.
func (s *Session) filled(grantID, status string, completed []string) string {
	b := s.broker
	b.mu.Lock()
	defer b.mu.Unlock()
	op := s.grants[grantID]
	if s.closed || op == nil || op.reported {
		return "replayed"
	}
	known := map[string]bool{}
	for _, a := range op.plan.Assignments {
		known[a.Handle] = true
	}
	for _, h := range completed {
		if !known[h] {
			return "invalid-request"
		}
	}
	op.reported = true
	if !passwordWritten(op.plan, status, completed) || !op.item.HasTOTP {
		return ""
	}
	itemID := op.item.ID
	// The grant must be consumed and the PIN approval must still stand.
	valid := op.state == "consumed" && b.pinAuthorized && b.epoch == op.epoch
	b.totpWG.Add(1)
	go func() {
		defer b.totpWG.Done()
		if !valid {
			b.totpFailed("approval-ended")
			return
		}
		b.deliverTOTP(itemID)
	}()
	return ""
}

// totpFailed logs one line and tells Dux. The line has no code, no item name
// and no item ID (the broker logs no IDs elsewhere). The reason is a fixed word.
// It never retries.
func (b *Broker) totpFailed(reason string) {
	b.config.Logf("one-time code not copied: %s", reason)
	_ = b.dux.NotifyTOTPFailed()
}

// deliverTOTP reads the current code with `rbw code` and sends it to Dux.
func (b *Broker) deliverTOTP(itemID string) {
	backend, ok := b.backend.(totpBackend)
	if !ok {
		b.totpFailed("unsupported")
		return
	}
	if !b.dux.Connected() {
		b.config.Logf("one-time code not copied: dux-unavailable")
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), totpTimeout)
	defer cancel()
	code, err := backend.Code(ctx, itemID)
	defer clear(code)
	if err != nil {
		b.totpFailed("rbw-code-failed")
		return
	}
	if err := b.dux.SendTOTP(code); err != nil {
		b.config.Logf("one-time code not copied: dux-unavailable")
	}
}
