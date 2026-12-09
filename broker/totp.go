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
// is accepted once for a consumed grant. It sends the Dux fill notice. When the
// item has TOTP and the password was written, it saves a one-time code
// continuation and the broker copies the current code to the clipboard in the
// background. The reply never depends on either and never holds the code.
func (s *Session) filled(grantID, status string, completed []string) string {
	b := s.broker
	b.mu.Lock()
	op := s.grants[grantID]
	if s.closed || op == nil || op.reported {
		b.mu.Unlock()
		return "replayed"
	}
	known := map[string]bool{}
	for _, a := range op.plan.Assignments {
		known[a.Handle] = true
	}
	for _, h := range completed {
		if !known[h] {
			b.mu.Unlock()
			return "invalid-request"
		}
	}
	op.reported = true
	item := op.item.Label
	viaContinuation := op.viaContinuation
	epoch := op.epoch
	written := passwordWritten(op.plan, status, completed) && op.item.HasTOTP
	var valid bool
	var itemID string
	if written {
		itemID = op.item.ID
		// The grant must be consumed and the PIN approval must still stand.
		valid = op.state == "consumed" && b.pinAuthorized && b.epoch == op.epoch
		if valid {
			s.continuations[op.context.TabID] = &continuation{itemID: itemID, created: b.config.Now(), epoch: op.epoch}
		}
	}
	b.mu.Unlock()
	switch status {
	case "filled", "partial":
		// A continued one-time code fill had no Dux prompt, so its one
		// notice says why. Other fills get the plain fill result.
		if viaContinuation {
			_ = b.dux.Notice(DuxNotice{Code: "otp-continued", Item: item})
		} else {
			_ = b.dux.Notice(DuxNotice{Code: "fill-done", Item: item, Status: status})
		}
	case "cancelled", "abstained":
		_ = b.dux.Notice(DuxNotice{Code: "fill-failed", Item: item})
	}
	if written {
		b.totpWG.Add(1)
		go func() {
			defer b.totpWG.Done()
			if !valid {
				b.totpFailed("approval-ended")
				return
			}
			b.deliverTOTP(itemID, epoch)
		}()
	}
	return ""
}

// totpFailed logs one line and tells Dux. The line has no code, no item name
// and no item ID (the broker logs no IDs elsewhere). The reason is a fixed word.
// It never retries.
func (b *Broker) totpFailed(reason string) {
	b.config.Logf("one-time code not copied: %s", reason)
	_ = b.dux.Notice(DuxNotice{Code: "totp-failed"})
}

// deliverTOTP reads the current code with `rbw code` and puts it on the
// clipboard through the broker clipboard, then tells Dux the code was copied.
func (b *Broker) deliverTOTP(itemID string, epoch uint64) {
	backend, ok := b.backend.(totpBackend)
	if !ok {
		b.totpFailed("unsupported")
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
	// The PIN may have expired (sleep) while rbw read the code. Drop the code
	// without a copy when the epoch changed.
	b.mu.Lock()
	stillAuthorized := b.pinAuthorized && b.epoch == epoch
	b.mu.Unlock()
	if !stillAuthorized {
		b.totpFailed("approval-ended")
		return
	}
	clearAfter := b.dux.ClipboardClear()
	if b.clipboard == nil {
		b.totpFailed("unsupported")
		return
	}
	if err := b.clipboard.Copy(code, clearAfter); err != nil {
		b.totpFailed("clipboard-unavailable")
		return
	}
	var after *int
	if clearAfter > 0 {
		after = &clearAfter
	}
	_ = b.dux.Notice(DuxNotice{Code: "totp-copied", ClearAfter: after})
}
