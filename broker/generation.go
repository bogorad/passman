package broker

import (
	"context"
	"crypto/rand"
	"errors"
	"math/big"
	"strings"
	"time"
)

// DicewareGenerator is the injected host rbw adapter. It must run only the
// fixed `rbw generate --diceware N` operation and return its lowercase EFF words.
// No dictionary, command path, word count or shell text comes from the page.
type DicewareGenerator interface {
	Words(context.Context, int) ([]string, error)
}

type GenerationConstraints struct {
	MinLength, MaxLength int
	Pattern              string
}

// GeneratePassphrase applies SERVER-026's human-password shape. Generation
// itself needs no vault unlock; PendingService independently gates release.
func GeneratePassphrase(ctx context.Context, generator DicewareGenerator, count int) (string, error) {
	if generator == nil || count < 3 || count > 20 || ctx.Err() != nil {
		return "", ErrPendingUnavailable
	}
	words, err := generator.Words(ctx, count)
	if err != nil || len(words) != count || ctx.Err() != nil {
		return "", ErrPendingUnavailable
	}
	defer clear(words)
	result := make([]string, len(words))
	defer clear(result)
	for index, word := range words {
		if len(word) < 1 || len(word) > 64 {
			return "", ErrPendingUnavailable
		}
		for _, char := range word {
			if char < 'a' || char > 'z' {
				return "", ErrPendingUnavailable
			}
		}
		result[index] = strings.ToUpper(word[:1]) + word[1:]
	}
	digit, err := rand.Int(rand.Reader, big.NewInt(10))
	if err != nil {
		return "", ErrPendingUnavailable
	}
	result[0] += digit.String()
	return strings.Join(result, "-"), nil
}

type PendingWrite struct {
	// The backend must use PendingID as an idempotency key when it supports one.
	// The service never automatically retries an uncertain write.
	PendingID string
	Binding   PendingBinding
	Action    string
	Username  string
	Password  string
}

type PendingService struct {
	Store     *FilePendingStore
	Generator DicewareGenerator
	WordCount int
	Lifetime  time.Duration
	// Authorize checks live host lock/session/item permission and current item
	// revision. Callers must bind it to host-selected metadata, never page claims.
	Authorize func(context.Context, PendingBinding, string) error
	// Confirm invokes host-owned UI for this exact pending/account/origin/action.
	Confirm func(context.Context, PendingMetadata, string) (bool, error)
	// Write must honor cancellation/host lock and recheck ItemRevision at its
	// actual write boundary. A lookup done before the UI prompt is insufficient.
	// It returns nil only when that exact account write is confirmed.
	Write func(context.Context, PendingWrite) error
}

func (s *PendingService) authorize(ctx context.Context, binding PendingBinding, action string) error {
	if s.Store == nil || s.Authorize == nil || ctx.Err() != nil {
		return ErrPendingUnavailable
	}
	if err := s.Authorize(ctx, binding, action); err != nil {
		return errors.New("pending-not-authorized")
	}
	if ctx.Err() != nil {
		return ErrPendingUnavailable
	}
	return nil
}

// Generate persists encrypted recoverable state before returning a value to the
// broker's already reserved direct-delivery operation. A later lock may cancel
// delivery while retaining this host-only pending record for explicit recovery.
func (s *PendingService) Generate(ctx context.Context, binding PendingBinding, flow string, constraints GenerationConstraints) (PendingMetadata, string, error) {
	var empty PendingMetadata
	if flow != "registration" && flow != "password-reset" && flow != "password-change" {
		return empty, "", ErrPendingConflict
	}
	if constraints.MinLength < 0 || constraints.MaxLength < 0 || (constraints.MaxLength > 0 && constraints.MinLength > constraints.MaxLength) || constraints.Pattern != "" {
		// HTML patterns use JavaScript's regexp grammar. Do not reinterpret them as
		// Go regexps or silently weaken the generation policy to satisfy a hint.
		return empty, "", errors.New("unsupported-generation-constraints")
	}
	if err := s.authorize(ctx, binding, "generate"); err != nil {
		return empty, "", err
	}
	value, err := GeneratePassphrase(ctx, s.Generator, s.WordCount)
	if err != nil {
		return empty, "", err
	}
	defer func() { value = "" }()
	if len(value) < constraints.MinLength || (constraints.MaxLength > 0 && len(value) > constraints.MaxLength) {
		return empty, "", errors.New("generated-value-incompatible")
	}
	if err = s.authorize(ctx, binding, "generate"); err != nil {
		return empty, "", err
	}
	metadata, err := s.Store.Create(binding, flow, "generated", "", value, s.Lifetime)
	if err != nil {
		return empty, "", err
	}
	if err = s.authorize(ctx, binding, "release-generated"); err != nil {
		return metadata, "", err
	}
	return metadata, value, nil
}

// Capture receives only the explicitly selected role values. It never accepts
// OTP/PIN/recovery/CVC data as an account password. New confirmation is checked
// independently on the host when present in the selected capture contract.
func (s *PendingService) Capture(ctx context.Context, binding PendingBinding, flow string, roles map[string]string, confirmationRequired bool) (PendingMetadata, error) {
	var empty PendingMetadata
	if err := s.authorize(ctx, binding, "capture"); err != nil {
		return empty, err
	}
	username, password, err := captureCandidate(flow, roles, confirmationRequired)
	if err != nil {
		return empty, err
	}
	return s.Store.Create(binding, flow, "captured", username, password, s.Lifetime)
}

func captureCandidate(flow string, roles map[string]string, confirmationRequired bool) (string, string, error) {
	if len(roles) == 0 || len(roles) > 4 {
		return "", "", ErrPendingConflict
	}
	for role, value := range roles {
		if !validPendingValue(value) {
			return "", "", ErrPendingConflict
		}
		switch role {
		case "username", "email-identifier", "current-password", "new-password", "confirm-new-password":
		default:
			return "", "", ErrPendingConflict
		}
	}
	username := roles["username"]
	if email := roles["email-identifier"]; email != "" {
		if username != "" {
			return "", "", ErrPendingConflict
		}
		username = email
	}
	switch flow {
	case "login", "reauthentication":
		if roles["current-password"] == "" || roles["new-password"] != "" || roles["confirm-new-password"] != "" || confirmationRequired {
			return "", "", ErrPendingConflict
		}
		return username, roles["current-password"], nil
	case "registration", "password-reset", "password-change":
		if roles["new-password"] == "" || (flow == "password-change" && roles["current-password"] == "") || (flow != "password-change" && roles["current-password"] != "") {
			return "", "", ErrPendingConflict
		}
		confirmation, exists := roles["confirm-new-password"]
		if (confirmationRequired && !exists) || (exists && confirmation != roles["new-password"]) {
			return "", "", ErrPendingConflict
		}
		return username, roles["new-password"], nil
	default:
		return "", "", ErrPendingConflict
	}
}

// CaptureGenerated validates the current selected controls against the durable
// generated candidate. It cannot quietly replace the recoverable generated
// password with a different user-entered value under the same approval.
func (s *PendingService) CaptureGenerated(ctx context.Context, id string, binding PendingBinding, roles map[string]string, confirmationRequired bool) (PendingMetadata, error) {
	var result PendingMetadata
	if err := s.authorize(ctx, binding, "capture"); err != nil {
		return result, err
	}
	err := s.Store.change(id, func(record *PendingRecord) error {
		if !samePendingBinding(record.Binding, binding) || record.Kind != "generated" || record.State != "pending" {
			return ErrPendingConflict
		}
		username, password, err := captureCandidate(record.Flow, roles, confirmationRequired)
		if err != nil {
			return err
		}
		if password != record.Password {
			return ErrPendingConflict
		}
		record.Username = username
		record.Validated = true
		result = record.PendingMetadata
		return nil
	})
	return result, err
}

// Decide never treats DOM disappearance or a failed login as success. Unknown
// outcomes may prompt the person; failure outcomes permit discard only.
func (s *PendingService) Decide(ctx context.Context, id string, binding PendingBinding, action, outcome string) error {
	if action != "save" && action != "update" && action != "discard" {
		return ErrPendingConflict
	}
	if action != "discard" && outcome != "success-likely" && outcome != "outcome-unknown" {
		return ErrPendingConflict
	}
	if err := s.authorize(ctx, binding, action); err != nil {
		return err
	}
	if s.Confirm == nil || (action != "discard" && s.Write == nil) {
		return ErrPendingUnavailable
	}
	var selected PendingRecord
	err := s.Store.change(id, func(record *PendingRecord) error {
		if !samePendingBinding(record.Binding, binding) || record.State != "pending" {
			return ErrPendingConflict
		}
		if action != "discard" && !record.Validated {
			return ErrPendingConflict
		}
		if (action == "save" && record.Flow != "registration") || (action == "update" && record.Flow == "registration") {
			return ErrPendingConflict
		}
		record.State = "confirming"
		selected = *record
		return nil
	})
	if err != nil {
		return err
	}
	defer func() { selected.Password = ""; selected.Username = "" }()
	approved, err := s.Confirm(ctx, selected.PendingMetadata, action)
	if err != nil || ctx.Err() != nil {
		_ = s.Store.change(id, func(record *PendingRecord) error {
			if record.State != "confirming" {
				return ErrPendingConflict
			}
			record.State = "pending"
			return nil
		})
		return ErrPendingUnavailable
	}
	if !approved || action == "discard" {
		return s.Store.change(id, func(record *PendingRecord) error {
			if record.State != "confirming" {
				return ErrPendingConflict
			}
			record.State = "discarded"
			record.Password = ""
			record.Username = ""
			return nil
		})
	}
	if err = s.authorize(ctx, binding, action); err != nil {
		_ = s.Store.change(id, func(record *PendingRecord) error {
			if record.State != "confirming" {
				return ErrPendingConflict
			}
			record.State = "pending"
			return nil
		})
		return err
	}
	// Reserve durably before the write. A crash or a partial backend failure
	// leaves recoverable state, never an automatic retry against another account.
	if err = s.Store.change(id, func(record *PendingRecord) error {
		if record.State != "confirming" {
			return ErrPendingConflict
		}
		record.State = "committing"
		return nil
	}); err != nil {
		return err
	}
	err = s.Write(ctx, PendingWrite{PendingID: id, Binding: binding, Action: action, Username: selected.Username, Password: selected.Password})
	if err != nil {
		_ = s.Store.change(id, func(record *PendingRecord) error {
			if record.State != "committing" {
				return ErrPendingConflict
			}
			record.State = "commit-unknown"
			return nil
		})
		return errors.New("pending-write-unknown")
	}
	return s.Store.change(id, func(record *PendingRecord) error {
		if record.State != "committing" {
			return ErrPendingConflict
		}
		record.State = "committed"
		record.Password = ""
		record.Username = ""
		return nil
	})
}

// Recover is host-UI-only: it accepts the fresh authenticated principal, item,
// exact origin and private-context choice, not the old browser document. It
// returns a value only after explicit host confirmation and current permission.
// It never reactivates a fill grant or automatically retries a vault write.
func (s *PendingService) Recover(ctx context.Context, id string, principal Principal, itemID, origin string, private bool) (string, error) {
	if s.Store == nil || s.Confirm == nil {
		return "", ErrPendingUnavailable
	}
	record, err := s.Store.Get(id)
	if err != nil {
		return "", err
	}
	defer func() { record.Password = ""; record.Username = "" }()
	if record.Binding.Principal != principal || record.Binding.ItemID != itemID || record.Binding.Context.FrameOrigin != origin || record.Binding.Context.PrivateContext != private || record.State == "committed" || record.State == "discarded" {
		return "", ErrPendingConflict
	}
	if err = s.authorize(ctx, record.Binding, "recover"); err != nil {
		return "", err
	}
	approved, err := s.Confirm(ctx, record.PendingMetadata, "recover")
	if err != nil || !approved {
		return "", errors.New("pending-recovery-denied")
	}
	if err = s.authorize(ctx, record.Binding, "recover"); err != nil {
		return "", err
	}
	current, err := s.Store.Get(id)
	if err != nil || current.State == "committed" || current.State == "discarded" {
		return "", ErrPendingUnavailable
	}
	current.Password = ""
	current.Username = ""
	return record.Password, nil
}
