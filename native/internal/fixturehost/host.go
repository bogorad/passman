// Package fixturehost supplies disposable synthetic native messaging hosts.
// It has no real vault, PIN verifier, service installer or production fallback.
package fixturehost

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"os"
	broker "passsman/native"
	"path/filepath"
	"regexp"
	"strconv"
	"sync"
	"time"
)

// Mode is selected by the executable, never by browser input or approval flags.
type Mode int

const (
	Configured Mode = iota
	AlwaysYes
	Interactive
)

type Stdio struct{}

func (Stdio) Read(p []byte) (int, error)  { return os.Stdin.Read(p) }
func (Stdio) Write(p []byte) (int, error) { return os.Stdout.Write(p) }
func (Stdio) Close() error                { _ = os.Stdin.Close(); return os.Stdout.Close() }

// fixtureAccount is a synthetic memory-only account set. It has no path to
// rbw, a PIN verifier, a real vault, or any non-loopback origin.
type fixtureAccount struct {
	mu             sync.Mutex
	origin         string
	locked         bool
	revision       int
	username       string
	password       string
	multiple       bool
	approve        bool
	embedding      bool
	confirm        bool
	confirmDelay   time.Duration
	confirmMarker  string
	eventsPath     string
	pinPrompts     int
	approvals      int
	denyAfterFirst bool
	ui             *broker.HostUI
	desktopLocked  func() bool
}

func (f *fixtureAccount) desktopReady() bool {
	return f.desktopLocked == nil || !f.desktopLocked()
}

func (f *fixtureAccount) recordApproval(pinPrompt bool) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.approvals++
	if pinPrompt {
		f.pinPrompts++
	}
	if err := f.writeEvents(); err != nil {
		return false, err
	}
	return f.approve && !(f.denyAfterFirst && f.approvals > 1), nil
}
func (f *fixtureAccount) writeEvents() error {
	if f.eventsPath == "" {
		return nil
	}
	data, err := json.Marshal(struct {
		PINPrompts int `json:"pinPrompts"`
		Approvals  int `json:"approvals"`
	}{f.pinPrompts, f.approvals})
	if err != nil {
		return err
	}
	temp := f.eventsPath + ".tmp"
	if err = os.WriteFile(temp, data, 0600); err != nil {
		return err
	}
	return os.Rename(temp, f.eventsPath)
}
func (f *fixtureAccount) ApproveUnlock(ctx context.Context, p broker.Principal, c broker.BrowserContext, plan broker.FillPlan, flow, purpose string) (broker.Approval, []byte, error) {
	allow, err := f.recordApproval(true)
	if err != nil {
		return broker.Approval{}, nil, err
	}
	if ctx.Err() != nil || !f.desktopReady() || c.FrameOrigin != f.origin {
		return broker.Approval{}, nil, nil
	}
	if f.ui != nil {
		return f.ui.ApproveUnlock(ctx, p, c, plan, flow, purpose)
	}
	if !allow {
		return broker.Approval{}, nil, nil
	}
	return broker.Approval{AllowOnce: true, AllowEmbedding: f.embedding}, []byte("123456"), nil
}
func (f *fixtureAccount) SelectAccount(ctx context.Context, p broker.Principal, c broker.BrowserContext, plan broker.FillPlan, items []broker.Item) (string, error) {
	if f.ui != nil {
		return f.ui.SelectAccount(ctx, p, c, plan, items)
	}
	return "", errors.New("unexpected fixture account multiplicity")
}

func (f *fixtureAccount) Matches(ctx context.Context, origin string) ([]broker.Item, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if f.locked || !f.desktopReady() || origin != f.origin {
		return nil, nil
	}
	items := []broker.Item{{ID: "fixture-account", Label: "Synthetic account", Origin: f.origin, Revision: "fixture-" + strconv.Itoa(f.revision)}}
	if f.multiple {
		items = append(items, broker.Item{ID: "fixture-account-2", Label: "Synthetic alternate account", Origin: f.origin, Revision: "fixture-" + strconv.Itoa(f.revision)})
	}
	return items, nil
}
func (f *fixtureAccount) Extract(ctx context.Context, id string, sources []string) (map[string]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if ctx.Err() != nil || f.locked || !f.desktopReady() || (id != "fixture-account" && (!f.multiple || id != "fixture-account-2")) {
		return nil, errors.New("fixture denied")
	}
	values := map[string]string{}
	for _, source := range sources {
		switch source {
		case "username":
			values[source] = f.username
			if id == "fixture-account-2" {
				values[source] = "synthetic-alt-user"
			}
		case "saved-password":
			values[source] = f.password
			if id == "fixture-account-2" {
				values[source] = "synthetic-alt-password-no-account"
			}
		case "otp":
			values[source] = "012345"
		default:
			clear(values)
			return nil, errors.New("fixture source rejected")
		}
	}
	return values, nil
}
func (f *fixtureAccount) Unlock(ctx context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if !f.desktopReady() {
		return errors.New("desktop-locked")
	}
	f.locked = false
	return nil
}
func (f *fixtureAccount) Lock(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.locked = true
	return nil
}
func (f *fixtureAccount) Ready(ctx context.Context) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return !f.locked && f.desktopReady() && ctx.Err() == nil
}
func (f *fixtureAccount) Approve(ctx context.Context, p broker.Principal, c broker.BrowserContext, plan broker.FillPlan, items []broker.Item) (broker.Approval, error) {
	allow, err := f.recordApproval(false)
	if err != nil {
		return broker.Approval{}, err
	}
	if ctx.Err() != nil || !f.desktopReady() || c.FrameOrigin != f.origin || len(items) == 0 {
		return broker.Approval{}, nil
	}
	if f.ui != nil {
		return f.ui.Approve(ctx, p, c, plan, items)
	}
	if len(items) != 1 {
		return broker.Approval{}, errors.New("unexpected fixture account multiplicity")
	}
	if !allow {
		return broker.Approval{}, nil
	}
	return broker.Approval{ItemID: items[0].ID, AllowOnce: true, AllowEmbedding: f.embedding}, nil
}
func (f *fixtureAccount) ApproveFlow(ctx context.Context, p broker.Principal, c broker.BrowserContext, plan broker.FillPlan, flow, purpose string, items []broker.Item) (broker.Approval, error) {
	if (flow != "login" && flow != "reauthentication" && flow != "registration" && flow != "password-change" && flow != "password-reset") || (purpose != "generate" && purpose != "capture") {
		return broker.Approval{}, errors.New("fixture flow rejected")
	}
	if f.ui != nil {
		if _, err := f.recordApproval(false); err != nil {
			return broker.Approval{}, err
		}
		if ctx.Err() != nil || !f.desktopReady() || c.FrameOrigin != f.origin || len(items) == 0 {
			return broker.Approval{}, nil
		}
		return f.ui.ApproveFlow(ctx, p, c, plan, flow, purpose, items)
	}
	return f.Approve(ctx, p, c, plan, items)
}
func (f *fixtureAccount) ConfirmPending(ctx context.Context, p broker.PendingMetadata, action string) (bool, error) {
	if f.ui != nil {
		if ctx.Err() != nil || !f.desktopReady() || p.Binding.ItemID != "fixture-account" || p.Binding.Context.FrameOrigin != f.origin || (action != "save" && action != "update" && action != "discard") {
			return false, nil
		}
		return f.ui.ConfirmPending(ctx, p, action)
	}
	if f.confirmDelay > 0 {
		if err := os.WriteFile(f.confirmMarker, []byte("synthetic-confirmation-started\n"), 0600); err != nil {
			return false, err
		}
		timer := time.NewTimer(f.confirmDelay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return false, ctx.Err()
		case <-timer.C:
		}
	}
	return ctx.Err() == nil && f.confirm && p.Binding.ItemID == "fixture-account" && p.Binding.Context.FrameOrigin == f.origin && (action == "save" || action == "update" || action == "discard"), nil
}
func (f *fixtureAccount) WritePending(ctx context.Context, p broker.PendingWrite) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if ctx.Err() != nil || f.locked || !f.desktopReady() || p.Binding.ItemID != "fixture-account" || p.Binding.ItemRevision != "fixture-"+strconv.Itoa(f.revision) || p.Binding.Context.FrameOrigin != f.origin || p.Password == "" || (p.Action != "save" && p.Action != "update") {
		return errors.New("fixture write rejected")
	}
	f.password = p.Password
	if p.Username != "" {
		f.username = p.Username
	}
	f.revision++
	return nil
}

type fixtureWords struct{}

func (fixtureWords) Words(ctx context.Context, count int) ([]string, error) {
	if ctx.Err() != nil || count != 3 {
		return nil, errors.New("fixture generation rejected")
	}
	return []string{"synthetic", "fixture", "words"}, nil
}

// Run serves real native frames on a disposable connection. AlwaysYes approves
// host decisions, but it cannot bypass the broker's input, origin or replay rules.
func Run(mode Mode, args []string, getenv func(string) string, conn io.ReadWriteCloser) int {
	// Chrome supplies the extension origin as argv[1]. The expected origin is
	// set by the disposable test launcher, never accepted from a JSON request.
	if mode != Configured && mode != AlwaysYes && mode != Interactive {
		return 2
	}
	ext := getenv("PASSSMAN_FIXTURE_EXTENSION_ORIGIN")
	origin := getenv("PASSSMAN_FIXTURE_ORIGIN")
	u, err := url.Parse(origin)
	listen := mode == Interactive && len(args) == 2 && args[1] == "--listen"
	if getenv("PASSSMAN_FIXTURE_MODE") != "synthetic-only" || len(args) != 2 || (!listen && args[1] != ext) || !regexp.MustCompile(`^chrome-extension://[a-p]{32}/$`).MatchString(ext) || err != nil || !broker.ValidOrigin(origin) || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost" && u.Hostname() != "::1") {
		return 2
	}
	room := getenv("PASSSMAN_FIXTURE_ROOM")
	if room != "internet" && room != "developer" {
		return 2
	}
	parent := getenv("PASSSMAN_FIXTURE_TMPDIR")
	if (mode == AlwaysYes || mode == Interactive) && parent == "" {
		return 2
	}
	multiple := getenv("PASSSMAN_FIXTURE_MULTIPLE_MATCHES") == "allow"
	host := &fixtureAccount{origin: origin, locked: true, revision: 1, username: "synthetic-user", password: "synthetic-password-no-account", multiple: multiple, approve: mode == AlwaysYes || getenv("PASSSMAN_FIXTURE_APPROVAL") == "allow", embedding: mode == AlwaysYes || getenv("PASSSMAN_FIXTURE_EMBEDDING") == "allow", confirm: mode == AlwaysYes || getenv("PASSSMAN_FIXTURE_CONFIRM") == "allow"}
	host.denyAfterFirst = mode == Configured && getenv("PASSSMAN_FIXTURE_APPROVAL_AFTER_FIRST") == "deny"
	var pin broker.PINAuthority = broker.FixturePIN{Allow: mode == AlwaysYes || getenv("PASSSMAN_FIXTURE_UNLOCK") == "allow"}
	if mode == Interactive {
		zenity := getenv("PASSSMAN_INTERACTIVE_ZENITY")
		if !filepath.IsAbs(zenity) || filepath.Clean(zenity) != zenity {
			return 2
		}
		info, err := os.Stat(zenity)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
			return 2
		}
		environment := broker.NonSecretEnvironment(os.Environ())
		// Display selection is host launcher configuration, never browser input.
		if backend := getenv("GDK_BACKEND"); backend != "" {
			if backend != "x11" && backend != "wayland" {
				return 2
			}
			environment = append(environment, "GDK_BACKEND="+backend)
		}
		host.ui = &broker.HostUI{Command: broker.Command{Path: zenity, Environment: environment, Timeout: 2 * time.Minute}}
		pin = interactivePIN{}
	}
	if mode == AlwaysYes {
		if delay := getenv("PASSSMAN_E2E_CONFIRM_DELAY_MS"); delay != "" {
			ms, err := strconv.Atoi(delay)
			if err != nil || ms < 0 || ms > 2000 {
				return 2
			}
			host.confirmDelay = time.Duration(ms) * time.Millisecond
		}
	}
	config := broker.Config{AllowedExtensions: map[string]bool{ext: true}, Attempts: &broker.MemoryAttempts{}, FirstRequestUI: host}
	if parent != "" {
		if !filepath.IsAbs(parent) {
			return 2
		}
		directory, err := os.MkdirTemp(parent, "passsman-synthetic-pending-")
		if err != nil {
			return 2
		}
		defer os.RemoveAll(directory)
		host.confirmMarker = filepath.Join(directory, "confirmation-started")
		host.eventsPath = filepath.Join(directory, "events.json")
		if os.Chmod(directory, 0700) != nil {
			return 2
		}
		if host.writeEvents() != nil {
			return 2
		}
		key := make([]byte, 32)
		if _, err = rand.Read(key); err != nil {
			return 2
		}
		store, err := broker.NewFilePendingStore(filepath.Join(directory, "pending.enc"), key, time.Now)
		clear(key)
		if err != nil {
			return 2
		}
		config.Flows = &broker.FlowConfig{Store: store, Generator: fixtureWords{}, WordCount: 3, PendingLifetime: time.Hour, OperationLifetime: 5 * time.Minute, Approver: host, Confirmer: host, Writer: host}
	}
	b, err := broker.New(config, host, pin, host)
	if err != nil {
		return 2
	}
	if listen {
		return runInteractiveSocket(b, host, getenv)
	}
	// This disposable harness supplies the trusted desktop-unlocked event.
	// No browser protocol message can assert it in a real host.
	if b.DesktopUnlocked(context.Background()) != nil {
		return 2
	}
	s, err := b.NewSession(broker.Principal{Room: room, ExtensionOrigin: ext, Profile: "disposable-fixture"})
	if err != nil {
		return 2
	}
	ctx, cancel := context.WithCancel(context.Background())
	expiryDone := make(chan struct{})
	go func() { defer close(expiryDone); b.RunExpiry(ctx) }()
	defer func() { cancel(); <-expiryDone }()
	if err := broker.Serve(ctx, conn, s); err != nil {
		return 1
	}
	return 0
}
