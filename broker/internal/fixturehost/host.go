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
	broker "passsman/broker"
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
)

type Stdio struct{}

func (Stdio) Read(p []byte) (int, error)  { return os.Stdin.Read(p) }
func (Stdio) Write(p []byte) (int, error) { return os.Stdout.Write(p) }
func (Stdio) Close() error                { _ = os.Stdin.Close(); return os.Stdout.Close() }

// fixtureAccount is a synthetic memory-only account set. It has no path to
// rbw, a PIN verifier, a real vault, or any non-loopback origin. It is also the
// fake Dux: it answers prompts from fixed settings and gives the synthetic PIN.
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
	overwrite      bool
	denyAfterFirst bool
	totpOn         bool
	// lockFile, when set, makes the vault report locked while the file exists.
	// Only the synthetic host uses it; the real broker never reads a file here.
	lockFile string
}

func (f *fixtureAccount) recordApproval(pinPrompt, overwrite bool) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.approvals++
	f.overwrite = overwrite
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
		Overwrite  bool `json:"overwrite"`
	}{f.pinPrompts, f.approvals, f.overwrite})
	if err != nil {
		return err
	}
	temp := f.eventsPath + ".tmp"
	if err = os.WriteFile(temp, data, 0600); err != nil {
		return err
	}
	return os.Rename(temp, f.eventsPath)
}

// Prompt is the fake Dux. The synthetic PIN is 123456; FixturePIN decides
// whether the broker accepts it.
func (f *fixtureAccount) Prompt(ctx context.Context, p broker.DuxPrompt) (broker.DuxAnswer, string, error) {
	allow, err := f.recordApproval(p.PINRequired, p.Overwrite)
	if err != nil {
		return broker.DuxAnswer{}, "", err
	}
	if ctx.Err() != nil {
		return broker.DuxAnswer{}, "", ctx.Err()
	}
	if p.Site != f.origin || !allow || (p.EmbeddedIn != "" && !f.embedding) {
		return broker.DuxAnswer{}, "", nil
	}
	ans := broker.DuxAnswer{Approved: true}
	if p.PINRequired {
		ans.PIN = []byte("123456")
	}
	return ans, "", nil
}
func (f *fixtureAccount) SetVaultState(bool, bool)                  {}
func (f *fixtureAccount) Connected() bool                           { return true }
func (f *fixtureAccount) PromptResult(string, string, int) error    { return nil }
func (f *fixtureAccount) Notice(broker.DuxNotice) error             { return nil }
func (f *fixtureAccount) ClipboardClear() int                       { return 30 }

func (f *fixtureAccount) Matches(ctx context.Context, origin, _ string) ([]broker.Item, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if f.locked || origin != f.origin {
		return nil, nil
	}
	items := []broker.Item{{ID: "fixture-account", Label: "Synthetic account", Origin: f.origin, Revision: "fixture-" + strconv.Itoa(f.revision), HasTOTP: f.totpOn, User: f.username}}
	if f.multiple {
		items = append(items, broker.Item{ID: "fixture-account-2", Label: "Synthetic alternate account", Origin: f.origin, Revision: "fixture-" + strconv.Itoa(f.revision), HasTOTP: f.totpOn, User: "synthetic-alt-user"})
	}
	return items, nil
}

// Code returns the fixed synthetic one-time code for the OTP release path.
func (f *fixtureAccount) Code(ctx context.Context, id string) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if ctx.Err() != nil || f.locked || !f.totpOn || (id != "fixture-account" && (!f.multiple || id != "fixture-account-2")) {
		return nil, errors.New("fixture code rejected")
	}
	return []byte("123456"), nil
}

// Count matches Matches without building items.
func (f *fixtureAccount) Count(ctx context.Context, origin, frameURL string) (int, error) {
	items, err := f.Matches(ctx, origin, frameURL)
	return len(items), err
}
func (f *fixtureAccount) Extract(ctx context.Context, id string, sources []string) (map[string]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if ctx.Err() != nil || f.locked || (id != "fixture-account" && (!f.multiple || id != "fixture-account-2")) {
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
func (f *fixtureAccount) Ready(ctx context.Context) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.locked || ctx.Err() != nil {
		return false
	}
	if f.lockFile != "" {
		if _, err := os.Stat(f.lockFile); err == nil {
			return false
		}
	}
	return true
}
func (f *fixtureAccount) ApproveFlow(ctx context.Context, _ broker.Principal, c broker.BrowserContext, _ broker.FillPlan, flow, purpose string, items []broker.Item) (broker.Approval, error) {
	if (flow != "login" && flow != "reauthentication" && flow != "registration" && flow != "password-change" && flow != "password-reset") || (purpose != "generate" && purpose != "capture") {
		return broker.Approval{}, errors.New("fixture flow rejected")
	}
	if len(items) != 1 {
		return broker.Approval{}, errors.New("unexpected fixture account multiplicity")
	}
	allow, err := f.recordApproval(false, false)
	if err != nil {
		return broker.Approval{}, err
	}
	if ctx.Err() != nil || !allow || c.FrameOrigin != f.origin {
		return broker.Approval{}, nil
	}
	return broker.Approval{ItemID: items[0].ID, AllowOnce: true, AllowEmbedding: f.embedding}, nil
}
func (f *fixtureAccount) ConfirmPending(ctx context.Context, p broker.PendingMetadata, action string) (bool, error) {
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
	if ctx.Err() != nil || f.locked || p.Binding.ItemID != "fixture-account" || p.Binding.ItemRevision != "fixture-"+strconv.Itoa(f.revision) || p.Binding.Context.FrameOrigin != f.origin || p.Password == "" || (p.Action != "save" && p.Action != "update") {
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
	if mode != Configured && mode != AlwaysYes {
		return 2
	}
	ext := getenv("PASSSMAN_FIXTURE_EXTENSION_ORIGIN")
	origin := getenv("PASSSMAN_FIXTURE_ORIGIN")
	u, err := url.Parse(origin)
	if getenv("PASSSMAN_FIXTURE_MODE") != "synthetic-only" || len(args) != 2 || args[1] != ext || !regexp.MustCompile(`^chrome-extension://[a-p]{32}/$`).MatchString(ext) || err != nil || !broker.ValidOrigin(origin) || (u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost" && u.Hostname() != "::1") {
		return 2
	}
	parent := getenv("PASSSMAN_FIXTURE_TMPDIR")
	if mode == AlwaysYes && parent == "" {
		return 2
	}
	multiple := getenv("PASSSMAN_FIXTURE_MULTIPLE_MATCHES") == "allow"
	host := &fixtureAccount{origin: origin, revision: 1, username: "synthetic-user", password: "synthetic-password-no-account", multiple: multiple, approve: mode == AlwaysYes || getenv("PASSSMAN_FIXTURE_APPROVAL") == "allow", embedding: mode == AlwaysYes || getenv("PASSSMAN_FIXTURE_EMBEDDING") == "allow", confirm: mode == AlwaysYes || getenv("PASSSMAN_FIXTURE_CONFIRM") == "allow"}
	host.totpOn = getenv("PASSSMAN_FIXTURE_TOTP") == "on"
	host.denyAfterFirst = mode == Configured && getenv("PASSSMAN_FIXTURE_APPROVAL_AFTER_FIRST") == "deny"
	if lockFile := getenv("PASSSMAN_FIXTURE_LOCK_FILE"); lockFile != "" {
		if !filepath.IsAbs(lockFile) {
			return 2
		}
		host.lockFile = lockFile
	}
	var pin broker.PINAuthority = broker.FixturePIN{Allow: mode == AlwaysYes || getenv("PASSSMAN_FIXTURE_UNLOCK") == "allow"}
	if mode == AlwaysYes {
		if delay := getenv("PASSSMAN_E2E_CONFIRM_DELAY_MS"); delay != "" {
			ms, err := strconv.Atoi(delay)
			if err != nil || ms < 0 || ms > 2000 {
				return 2
			}
			host.confirmDelay = time.Duration(ms) * time.Millisecond
		}
	}
	config := broker.Config{AllowedExtensions: map[string]bool{ext: true}, Attempts: &broker.MemoryAttempts{}, FixtureItemIDs: true, Jev: fixtureJev{}, Mappings: &broker.MemoryMappings{}}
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
	s, err := b.NewSession(broker.Principal{ExtensionOrigin: ext})
	if err != nil {
		return 2
	}
	ctx, cancel := context.WithCancel(context.Background())
	expiryDone := make(chan struct{})
	go func() { defer close(expiryDone); b.RunExpiry(ctx) }()
	stateDone := make(chan struct{})
	go func() { defer close(stateDone); b.RunStatePoll(ctx) }()
	defer func() { cancel(); <-expiryDone; <-stateDone }()
	if err := broker.Serve(ctx, conn, s); err != nil {
		return 1
	}
	return 0
}

// fixtureJev is the synthetic Ask Jev answer. It never calls an outside
// service. It picks the first password input and the first plain text-like
// input before it, by type only. The broker still checks the choice.
type fixtureJev struct{}

func (fixtureJev) Ask(ctx context.Context, form broker.JevForm) (broker.JevResult, error) {
	if ctx.Err() != nil {
		return broker.JevResult{}, ctx.Err()
	}
	result := broker.JevResult{SignIn: 0.9, Model: "fixture"}
	for _, in := range form.Inputs {
		blocked := in.Type == "search" || len(in.Flags) > 0
		switch {
		case blocked:
		case in.Type == "password" && result.Password == 0:
			result.Password = in.Index
		case in.Type != "password" && result.Password == 0 && result.Username == 0:
			result.Username = in.Index
		}
	}
	if result.Username == 0 && result.Password == 0 {
		return broker.JevResult{}, broker.ErrJevNoFields
	}
	return result, nil
}
