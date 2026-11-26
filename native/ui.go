package broker

import (
	"context"
	_ "embed"
	"errors"
	"html"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
)

// HostUI runs the configured host-side Zenity binary. It owns account selection,
// ALLOW ONCE and the PIN prompt. Browser/page data is escaped as plain text.
type HostUI struct {
	Command Command
	mu      sync.Mutex
}

//go:embed approval.css
var approvalCSS []byte

func (u *HostUI) runDialog(ctx context.Context, args []string, input []byte, limit int) ([]byte, error) {
	directory, err := os.MkdirTemp("", "passsman-host-ui-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(directory)
	gtk := filepath.Join(directory, "gtk-4.0")
	if err := os.Mkdir(gtk, 0700); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(gtk, "gtk.css"), approvalCSS, 0600); err != nil {
		return nil, err
	}
	command := u.Command
	command.Environment = append([]string(nil), command.Environment...)
	for i := 0; i < len(command.Environment); {
		if strings.HasPrefix(command.Environment[i], "XDG_CONFIG_HOME=") {
			command.Environment = append(command.Environment[:i], command.Environment[i+1:]...)
		} else {
			i++
		}
	}
	command.Environment = append(command.Environment, "XDG_CONFIG_HOME="+directory)
	return command.Run(ctx, args, input, limit)
}

func cancelledDialog(err error) bool {
	var exit *exec.ExitError
	return errors.As(err, &exit) && exit.ExitCode() == 1
}
func (u *HostUI) PromptPIN(ctx context.Context) ([]byte, error) {
	if !u.mu.TryLock() {
		return nil, errors.New("host-dialog-active")
	}
	defer u.mu.Unlock()
	data, err := u.Command.Run(ctx, []string{"--password", "--title=Unlock password vault", "--ok-label=UNLOCK", "--cancel-label=CANCEL"}, nil, 32)
	if err != nil {
		return nil, err
	}
	if len(data) == 0 || data[len(data)-1] != '\n' {
		clear(data)
		return nil, errInvalid
	}
	return data[:len(data)-1], nil
}

// Approve asks for ALLOW or DENY for the one item the user chose in the browser.
func (u *HostUI) Approve(ctx context.Context, p Principal, c BrowserContext, plan FillPlan, item Item) (Approval, error) {
	if !u.mu.TryLock() {
		return Approval{}, errors.New("host-dialog-active")
	}
	defer u.mu.Unlock()
	if !validText(item.ID, 512) || !validText(item.Label, 512) {
		return Approval{}, errInvalid
	}
	text := approvalWarning + approvalText(p, c, plan) + itemText(item)
	data, err := u.runDialog(ctx, []string{"--question", "--title=⚠ DANGER — PASSWORD VAULT APPROVAL", "--text=" + html.EscapeString(text), "--ok-label=_ALLOW ONCE", "--cancel-label=_DENY", "--width=640"}, nil, 32)
	defer clear(data)
	if cancelledDialog(err) {
		return Approval{}, nil
	}
	if err != nil {
		return Approval{}, err
	}
	if len(data) != 0 {
		return Approval{}, errInvalid
	}
	return Approval{ItemID: item.ID, AllowOnce: true, AllowEmbedding: c.TopOrigin != c.FrameOrigin}, nil
}

// itemText names the selected account. The label is empty before vault unlock.
func itemText(item Item) string {
	switch {
	case item.Label != "":
		return "\nAccount: " + item.Label
	case item.ID != "":
		return "\nAccount ID: " + item.ID
	}
	return ""
}
func approvalText(p Principal, c BrowserContext, plan FillPlan) string {
	text := "Workspace: " + p.Room + "\nPage: " + c.TopOrigin + "\nRecipient: " + c.FrameOrigin + "\nOperation: " + plan.Operation
	if c.TopOrigin != c.FrameOrigin {
		text += "\nThis page embeds a different recipient origin. ALLOW approves this embedding for this operation."
	}
	if plan.Overwrite == "explicitly-approved" {
		text += "\nThis operation replaces existing field values."
	}
	return text
}

const approvalWarning = "⚠ DANGER: THIS REQUEST CAN RELEASE A PASSWORD TO THE PAGE. VERIFY THE PAGE AND ACCOUNT BEFORE ALLOWING. ⚠\n\n"
const captureWarning = "⚠ DANGER: THIS REQUEST CAN READ CREDENTIALS FROM THE PAGE. VERIFY THE PAGE AND ACCOUNT BEFORE ALLOWING. ⚠\n\n"
const pendingWarning = "⚠ DANGER: THIS DECISION CHANGES PASSWORD-VAULT DATA. VERIFY THE PAGE, ACCOUNT, AND ACTION BEFORE ALLOWING. ⚠\n\n"

func approvalWarningForPurpose(purpose string) string {
	if purpose == "capture" {
		return captureWarning
	}
	return approvalWarning
}
func (u *HostUI) ApproveUnlock(ctx context.Context, p Principal, c BrowserContext, plan FillPlan, authFlow, purpose string, item Item) (Approval, []byte, error) {
	if !u.mu.TryLock() {
		return Approval{}, nil, errors.New("host-dialog-active")
	}
	defer u.mu.Unlock()
	text := approvalWarningForPurpose(purpose) + approvalText(p, c, plan) + itemText(item) + "\nPurpose: " + purpose
	if authFlow != "" {
		text += "\nAccount flow: " + authFlow
	}
	text += "\nEnter your separate six-digit vault PIN. It is required once after desktop unlock."
	data, err := u.runDialog(ctx, []string{"--entry", "--hide-text", "--title=⚠ DANGER — PASSWORD VAULT APPROVAL", "--text=" + html.EscapeString(text), "--entry-text=", "--ok-label=_ALLOW", "--cancel-label=_DENY", "--width=640"}, nil, 32)
	if err != nil {
		if cancelledDialog(err) {
			return Approval{}, nil, nil
		}
		return Approval{}, nil, err
	}
	if len(data) == 0 || data[len(data)-1] != '\n' {
		clear(data)
		return Approval{}, nil, errInvalid
	}
	return Approval{AllowOnce: true, AllowEmbedding: c.TopOrigin != c.FrameOrigin}, data[:len(data)-1], nil
}
func (u *HostUI) ApproveFlow(ctx context.Context, p Principal, c BrowserContext, plan FillPlan, authFlow, purpose string, items []Item) (Approval, error) {
	if !validFlowPlan(plan, authFlow, purpose) {
		return Approval{}, errInvalid
	}
	selected, err := u.accountDialog(ctx, p, c, plan, items, approvalWarningForPurpose(purpose), "\nPurpose: "+purpose+"\nAccount flow: "+authFlow)
	if err != nil || selected == "" {
		return Approval{}, err
	}
	return Approval{ItemID: selected, AllowOnce: true, AllowEmbedding: c.TopOrigin != c.FrameOrigin}, nil
}
func (u *HostUI) ConfirmPending(ctx context.Context, pending PendingMetadata, action string) (bool, error) {
	var instruction string
	switch action {
	case "save":
		instruction = "Save these credentials as a new account?"
	case "update":
		instruction = "Update the account selected for this request?"
	case "discard":
		instruction = "Discard these pending credentials? Values already filled into the website will remain there."
	default:
		return false, errInvalid
	}
	if !u.mu.TryLock() {
		return false, errors.New("host-dialog-active")
	}
	defer u.mu.Unlock()
	c := pending.Binding.Context
	warning := pendingWarning
	if action == "discard" {
		warning = "⚠ DANGER: THIS DECISION DISCARDS PENDING CREDENTIALS. VERIFY THE PAGE, ACCOUNT, AND ACTION BEFORE ALLOWING. ⚠\n\n"
	}
	text := warning + "Workspace: " + pending.Binding.Principal.Room + "\nPage: " + c.TopOrigin + "\nRecipient: " + c.FrameOrigin + "\nAccount flow: " + pending.Flow + "\n" + instruction + "\nThe website outcome has not been verified."
	data, err := u.runDialog(ctx, []string{"--question", "--title=⚠ DANGER — PASSWORD VAULT CONFIRMATION", "--text=" + html.EscapeString(text), "--ok-label=_ALLOW", "--cancel-label=_DENY", "--width=640"}, nil, 32)
	defer clear(data)
	if cancelledDialog(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if len(data) != 0 {
		return false, errInvalid
	}
	return true, nil
}
func (u *HostUI) accountDialog(ctx context.Context, p Principal, c BrowserContext, plan FillPlan, items []Item, warning, detail string) (string, error) {
	if !u.mu.TryLock() {
		return "", errors.New("host-dialog-active")
	}
	defer u.mu.Unlock()
	if len(items) == 0 || len(items) > 64 {
		return "", errInvalid
	}
	text := warning + approvalText(p, c, plan) + detail
	var rows strings.Builder
	for _, item := range items {
		if !validText(item.ID, 512) || !validText(item.Label, 512) || strings.ContainsAny(item.ID+item.Label, "\t") {
			return "", errInvalid
		}
		rows.WriteString(item.ID + "\n" + item.Label + "\n")
	}
	args := []string{"--list", "--title=⚠ DANGER — PASSWORD VAULT APPROVAL", "--text=" + html.EscapeString(text), "--column=ID", "--column=Account", "--hide-column=1", "--print-column=1", "--ok-label=_ALLOW ONCE", "--cancel-label=_DENY", "--width=640", "--height=360"}
	data, err := u.runDialog(ctx, args, []byte(rows.String()), 1024)
	if err != nil {
		if cancelledDialog(err) {
			return "", nil
		}
		return "", err
	}
	defer clear(data)
	selected := strings.TrimSuffix(string(data), "\n")
	for _, item := range items {
		if item.ID == selected {
			return selected, nil
		}
	}
	return "", errInvalid
}
