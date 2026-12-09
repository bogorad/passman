package broker

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Item contains metadata only. Revision changes when item access or values
// change; a selected item must still match this metadata before extraction.
type Item struct {
	ID, Label, Origin, Revision string
	// HasTOTP is true when the item has a TOTP secret. Metadata only.
	HasTOTP bool
	// NoUsername and NoPassword are true when the saved value is null or empty.
	NoUsername, NoPassword bool
	// User is the public username from `rbw list --raw` metadata. It is set only
	// for the identifier release and never enters a name list or a count reply.
	User string
}

// Backend reads the vault. rbw and its agent own the lock: the broker never
// locks or unlocks the vault. Ready reports whether the vault is unlocked.
type Backend interface {
	Matches(ctx context.Context, origin, frameURL string) ([]Item, error)
	Extract(context.Context, string, []string) (map[string]string, error)
	Ready(context.Context) bool
}

// revoker is implemented by backends that can cancel in-flight calls.
type revoker interface{ Revoke() }

// PINAuthority reports the separate vault PIN's current authority version.
// Neither the PIN nor its verifier enters the browser protocol.
type PINAuthority interface {
	Version(context.Context) (string, error)
}
type PINVerifier interface {
	PINAuthority
	Verify(context.Context, []byte) (bool, error)
}

// DuxNotice is one event that Dux shows to the user. It never holds a value, a
// URL or a one-time code. Code is one of fill-done, fill-failed, totp-copied,
// totp-failed, otp-continued or locked.
type DuxNotice struct {
	Code   string
	Item   string
	Status string // filled or partial, for fill-done
	// ClearAfter is the clipboard clear time in seconds for totp-copied. A nil
	// pointer means never.
	ClearAfter *int
}

// DuxUI is the approval surface. *DuxServer satisfies it.
type DuxUI interface {
	// Prompt shows one approval prompt and returns the answer with its ID. The
	// ID is empty when no prompt was sent. The caller clears the PIN buffer.
	Prompt(context.Context, DuxPrompt) (DuxAnswer, string, error)
	// SetVaultState pushes the vault state to Dux when it changes.
	SetVaultState(locked, pinGiven bool)
	Connected() bool
	// PromptResult sends the final result of one prompt. ID must be non-empty.
	PromptResult(id, result string, retryAfter int) error
	// Notice sends one event notice. It fails when Dux is not connected.
	Notice(DuxNotice) error
	// ClipboardClear is the clear time from the last hello or settings, or 30
	// when Dux is not connected.
	ClipboardClear() int
}
type Approval struct {
	ItemID         string
	AllowOnce      bool
	AllowEmbedding bool
}

// Principal is supplied by authenticated host configuration, never request JSON.
// The extension must independently establish browser sender context.
type Principal struct {
	ExtensionOrigin string `json:"extensionOrigin"`
}
type Config struct {
	AllowedExtensions map[string]bool
	GrantLifetime     time.Duration
	Now               func() time.Time
	Attempts          AttemptStore
	// FixtureItemIDs accepts the synthetic fixture item IDs. Fixture hosts only.
	FixtureItemIDs bool
	// RequireSleepWatch makes PIN authorization refuse until RunSleepWatch
	// reports a running sleep watcher. Real hosts set it.
	RequireSleepWatch bool
	// Logf writes one broker log line. Nil prints to stderr. A line never holds
	// a secret, a one-time code or an item name.
	Logf func(format string, args ...any)
	// Jev answers native-ask-jev. Nil refuses the request.
	Jev JevAsker
	// Mappings stores the field mappings. Nil refuses the mapping requests.
	Mappings Mappings
	// Nil disables generation/capture/save wire operations. A configured flow
	// service requires protected storage and explicit host approval adapters.
	Flows *FlowConfig
	// Clipboard writes a secret value to the system clipboard. Nil refuses a
	// one-time code copy and an explorer copy with clipboard-unavailable.
	Clipboard Clipboard
}
type Broker struct {
	mu        sync.Mutex
	unlockMu  sync.Mutex
	backend   Backend
	pin       PINVerifier
	dux       DuxUI
	explorer  *explorerAdapter
	editor    *editAdapter
	config    Config
	clipboard Clipboard
	// pinAuthorized is memory only. It ends on sleep, PIN replacement or restart.
	pinAuthorized bool
	// sleepDown is true while the sleep watcher is not running.
	sleepDown   bool
	pinVersion  string
	epoch       uint64
	failures    int
	nextAttempt time.Time
	sessions    map[*Session]bool
	// stateMu orders vault-state pushes and tracks the last pushed state. The
	// broker pushes only on a change.
	stateMu    sync.Mutex
	lastLocked bool
	lastPin    bool
	stateSet   bool
	// stateSeq orders native-state pushes. It increments under stateMu.
	stateSeq uint64
	// totpWG counts the one-time code deliveries that run after a fill report.
	totpWG sync.WaitGroup
	// jevBusy is set while one Ask Jev request runs. A second one is refused.
	jevBusy atomic.Bool
}
type Session struct {
	broker     *Broker
	principal  Principal
	associated bool
	closed     bool
	// All accesses are guarded by broker.mu. Records contain no credential values.
	operations     map[string]*operation
	grants         map[string]*operation
	flowOperations map[string]*flowOperation
	// continuations maps a tab ID to its one-time code continuation. At most
	// one continuation for each (session, tab ID). Guarded by broker.mu.
	continuations map[int64]*continuation
	// identifierReleases holds the times of the username releases of this
	// session in the last minute, for the per-session rate limit. Guarded by
	// broker.mu.
	identifierReleases []time.Time
}

// continuation is one saved one-time code approval for a login fill with two
// steps. It is valid for 120 s, one use, and only while the PIN epoch is the
// same as when it was created.
type continuation struct {
	itemID  string
	created time.Time
	epoch   uint64
	used    bool
}
type operation struct {
	context BrowserContext
	plan    FillPlan
	item    Item
	grant   FillGrant
	grantID string
	state   string
	epoch   uint64
	opCtx   context.Context
	cancel  context.CancelFunc
	// reported is true after the extension reported the fill result.
	reported bool
	// viaContinuation is true when the fill used a saved one-time code
	// continuation, so the otp-continued notice waits for the fill result.
	viaContinuation bool
}

func New(config Config, backend Backend, pin PINAuthority, dux DuxUI) (*Broker, error) {
	if backend == nil || pin == nil || dux == nil || config.Attempts == nil || len(config.AllowedExtensions) == 0 {
		return nil, errors.New("missing host adapter")
	}
	verifier, ok := pin.(PINVerifier)
	if !ok {
		return nil, errors.New("missing vault PIN verifier")
	}
	if config.Logf == nil {
		config.Logf = func(format string, args ...any) { fmt.Fprintf(os.Stderr, "passsman-host: "+format+"\n", args...) }
	}
	if config.Now == nil {
		config.Now = time.Now
	}
	if config.Flows != nil && config.Flows.validate() != nil {
		return nil, errors.New("incomplete flow host adapters")
	}
	if config.GrantLifetime <= 0 || config.GrantLifetime > time.Minute {
		config.GrantLifetime = 30 * time.Second
	}
	attempts, err := config.Attempts.Load()
	if err != nil {
		return nil, err
	}
	return &Broker{config: config, clipboard: config.Clipboard, sleepDown: config.RequireSleepWatch, backend: backend, pin: verifier, dux: dux, sessions: map[*Session]bool{}, failures: attempts.Failures, nextAttempt: time.UnixMilli(attempts.NextAttempt)}, nil
}
func (b *Broker) NewSession(p Principal) (*Session, error) {
	if !b.config.AllowedExtensions[p.ExtensionOrigin] {
		return nil, errors.New("unauthorized-peer")
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	s := &Session{broker: b, principal: p, operations: map[string]*operation{}, grants: map[string]*operation{}, flowOperations: map[string]*flowOperation{}, continuations: map[int64]*continuation{}}
	b.sessions[s] = true
	return s, nil
}
func (s *Session) Close() {
	b := s.broker
	b.mu.Lock()
	defer b.mu.Unlock()
	s.closed = true
	s.associated = false
	for _, op := range s.operations {
		op.cancel()
		op.state = "cancelled"
	}
	for _, op := range s.flowOperations {
		op.cancel()
		op.state = "cancelled"
	}
	clear(s.flowOperations)
	clear(s.operations)
	clear(s.grants)
	delete(b.sessions, s)
}
func (s *Session) Handle(ctx context.Context, r Request) Response {
	result := Response{Version: Version, RequestID: r.RequestID}
	reject := func(code string) Response {
		return Response{Version: Version, RequestID: r.RequestID, Type: "native-error", Code: code}
	}
	if validateRequest(r, s.broker.config.FixtureItemIDs) != nil {
		return reject("invalid-request")
	}
	b := s.broker
	b.mu.Lock()
	if s.closed {
		b.mu.Unlock()
		return reject("not-associated")
	}
	if r.Type == "native-associate" {
		s.associated = true
		b.mu.Unlock()
		b.refresh(ctx)
		result.Type = "native-status"
		result.Lock = b.state(ctx)
		result.Pin = b.pinString()
		return result
	}
	associated := s.associated
	b.mu.Unlock()
	if !associated {
		return reject("not-associated")
	}
	switch r.Type {
	case "native-flow":
		return s.handleFlow(ctx, r)
	case "native-lock":
		// The broker never locks the vault. Kept so an older extension gets a status.
		b.refresh(ctx)
		result.Type = "native-status"
		result.Lock = b.state(ctx)
		result.Pin = b.pinString()
	case "native-status":
		b.refresh(ctx)
		result.Type = "native-status"
		result.Lock = b.state(ctx)
		result.Pin = b.pinString()
	case "native-unlock":
		return reject("unsupported-operation")
	case "native-match":
		items, code := s.match(ctx, *r.Context, r.FrameURL)
		if code != "" {
			return reject(code)
		}
		result.Type = "native-matches"
		result.Items = items
	case "native-count":
		n, code := s.count(ctx, *r.Context, r.FrameURL)
		if code != "" {
			return reject(code)
		}
		result.Type = "native-count"
		result.Count = n
	case "native-ask-jev":
		jev, code := s.askJev(ctx, r.Context.FrameOrigin, *r.Form)
		if code != "" {
			return reject(code)
		}
		result.Type = "native-jev"
		result.Jev = jev
	case "native-mappings-list":
		if b.config.Mappings == nil {
			return reject("unsupported-operation")
		}
		items, next, err := b.config.Mappings.List(r.Origin, r.After)
		if err != nil {
			return reject(mappingCode(err))
		}
		result.Type = "native-mappings"
		result.Mappings = items
		result.Next = next
	case "native-mapping-put":
		if b.config.Mappings == nil {
			return reject("unsupported-operation")
		}
		if err := b.config.Mappings.Put(*r.Mapping); err != nil {
			return reject(mappingCode(err))
		}
		result.Type = "native-mapping-saved"
	case "native-mapping-delete":
		if b.config.Mappings == nil {
			return reject("unsupported-operation")
		}
		if err := b.config.Mappings.Delete(r.MappingID); err != nil {
			return reject(mappingCode(err))
		}
		result.Type = "native-mapping-deleted"
	case "native-approve":
		grantID, grant, code := s.approve(ctx, *r.Context, *r.Plan, r.ItemID, r.FrameURL, r.JevRoles)
		if code != "" {
			return reject(code)
		}
		result.Type = "native-approved"
		result.Grant = grant
		result.GrantID = grantID
	case "native-release":
		grant, values, code := s.release(ctx, *r.Context, *r.Operation, r.GrantID, r.FrameURL)
		if code != "" {
			return reject(code)
		}
		result.Type = "native-released"
		result.Grant = grant
		result.Values = values
	case "native-release-identifier":
		value, code := s.releaseIdentifier(ctx, *r.Context, r.FrameURL, r.ItemID)
		if code != "" {
			return reject(code)
		}
		result.Type = "native-identifier"
		result.Value = value
	case "native-filled":
		if code := s.filled(r.GrantID, r.Status, r.CompletedHandles); code != "" {
			return reject(code)
		}
		result.Type = "native-filled"
	case "native-cancel":
		b.mu.Lock()
		op := s.grants[r.GrantID]
		if op != nil {
			op.cancel()
			op.state = "cancelled"
		}
		b.mu.Unlock()
		result.Type = "native-cancelled"
	}
	return result
}

// state reports whether rbw is locked. The PIN state travels beside it.
func (b *Broker) state(ctx context.Context) *LockState {
	return &LockState{Version: Version, Type: "lock-state", Locked: !b.backend.Ready(ctx)}
}

// pinString is needed or given for the native-status reply.
func (b *Broker) pinString() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.pinAuthorized {
		return "given"
	}
	return "needed"
}

// expireLocked ends PIN authorization and cancels every pending approval and
// outstanding grant. The caller holds b.mu.
func (b *Broker) expireLocked() {
	b.pinAuthorized = false
	b.epoch++
	b.pinVersion = ""
	for s := range b.sessions {
		for _, op := range s.operations {
			op.cancel()
			op.state = "cancelled"
		}
	}
	for s := range b.sessions {
		for _, op := range s.flowOperations {
			op.cancel()
			op.state = "cancelled"
		}
	}
	for s := range b.sessions {
		s.continuations = map[int64]*continuation{}
	}
}

// ExpirePIN ends PIN authorization at once. It cancels pending approvals and
// grants, revokes in-flight backend calls, and tells Dux the PIN is needed.
func (b *Broker) ExpirePIN() {
	b.mu.Lock()
	b.expireLocked()
	b.mu.Unlock()
	if r, ok := b.backend.(revoker); ok {
		r.Revoke()
	}
	if b.explorer != nil {
		b.explorer.Close()
	}
	if b.editor != nil {
		b.editor.Close()
	}
	b.publishPINState()
}

// publishPINState pushes the vault state after a PIN change. It is one step so
// Dux never ends on a stale state.
func (b *Broker) publishPINState() {
	b.syncState(context.Background())
}

// Lock runs the Dux lock action. It expires the PIN authorization at once
// (which cancels open prompts, grants and continuations, drops the explorer
// session and the match index, and revokes in-flight rbw calls), optimistically
// pushes locked=true to Dux and native-state, and tells Dux the vault is locked.
// The next real check corrects a lock that failed.
func (b *Broker) Lock() {
	b.mu.Lock()
	b.expireLocked()
	b.mu.Unlock()
	if r, ok := b.backend.(revoker); ok {
		r.Revoke()
	}
	if b.explorer != nil {
		b.explorer.Close()
	}
	if b.editor != nil {
		b.editor.Close()
	}
	// Push locked=true at once instead of checking `rbw unlocked` here: Dux
	// runs `rbw lock` next, so a check now would still see unlocked and flip
	// the icon green before it turns red. The next real check corrects a lock
	// that actually failed. Always push, even when the record looks the same.
	b.stateMu.Lock()
	b.lastLocked, b.lastPin, b.stateSet = true, false, true
	b.stateSeq++
	seq := b.stateSeq
	b.dux.SetVaultState(true, false)
	links := b.nativeLinks()
	b.stateMu.Unlock()
	b.sendNativeState(links, seq, true, false)
	_ = b.dux.Notice(DuxNotice{Code: "locked"})
}

// nativeStateMsg is the broker-initiated state push to an extension session.
type nativeStateMsg struct {
	Version string `json:"version"`
	Type    string `json:"type"`
	Lock    struct {
		Locked bool `json:"locked"`
	} `json:"lock"`
	Pin string `json:"pin"`
}

// readyState is implemented by backends that can tell a cancelled readiness
// check apart from a real "rbw unlocked" failure.
type readyState interface {
	ReadyState(ctx context.Context) (ready, cancelled bool)
}

// vaultLocked reports whether the vault is locked now. cancelled is true when
// the check was cancelled (a revoke or an ended request) and says nothing about
// the lock. A cancelled check must not change the pushed state.
func (b *Broker) vaultLocked(ctx context.Context) (locked, cancelled bool) {
	if rs, ok := b.backend.(readyState); ok {
		ready, cancelled := rs.ReadyState(ctx)
		return !ready, cancelled
	}
	return !b.backend.Ready(ctx), ctx.Err() != nil
}

// syncState checks rbw and pushes the vault state to Dux and to every
// associated session when the lock or the PIN state changed. It is the only
// place that pushes a change.
func (b *Broker) syncState(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	locked, cancelled := b.vaultLocked(ctx)
	if cancelled || ctx.Err() != nil {
		// A cancelled readiness check is no evidence of a lock change.
		return
	}
	// stateMu holds the read, the change record and the Dux push as one step, so
	// a concurrent change cannot leave Dux on a stale state. The extension push
	// is sent after the lock is released, because one slow relay must not block
	// the poll, ExpirePIN or a new Dux connection.
	b.stateMu.Lock()
	b.mu.Lock()
	pin := b.pinAuthorized
	b.mu.Unlock()
	if b.stateSet && locked == b.lastLocked && pin == b.lastPin {
		b.stateMu.Unlock()
		return
	}
	// An edit session survives a PIN success (amber to green): the write still
	// needs the session it was opened from. It ends only when the vault becomes
	// locked or the PIN authorization is dropped (sleep or lock).
	becameLocked := locked && (!b.stateSet || !b.lastLocked)
	pinDropped := b.stateSet && b.lastPin && !pin
	b.lastLocked, b.lastPin, b.stateSet = locked, pin, true
	b.stateSeq++
	seq := b.stateSeq
	if locked && b.explorer != nil {
		b.explorer.Close()
	}
	if (becameLocked || pinDropped) && b.editor != nil {
		b.editor.Close()
	}
	b.dux.SetVaultState(locked, pin)
	links := b.nativeLinks()
	b.stateMu.Unlock()
	b.sendNativeState(links, seq, locked, pin)
}

// currentVaultState reports the live vault state for a new Dux connection. It
// writes the first vault message through send while it holds stateMu, so a
// concurrent push can never leave the older value on the wire last. It also
// pushes a change to the extension sessions, after it releases stateMu.
func (b *Broker) currentVaultState(ctx context.Context, send func(locked, pinGiven bool)) {
	locked, cancelled := b.vaultLocked(ctx)
	b.stateMu.Lock()
	b.mu.Lock()
	pinGiven := b.pinAuthorized
	b.mu.Unlock()
	if cancelled {
		// The check was cancelled: keep the last recorded lock and just answer.
		send(b.lastLocked, pinGiven)
		b.stateMu.Unlock()
		return
	}
	var links []*sessionLink
	var seq uint64
	changed := !b.stateSet || locked != b.lastLocked || pinGiven != b.lastPin
	if changed {
		b.lastLocked, b.lastPin, b.stateSet = locked, pinGiven, true
		b.stateSeq++
		seq = b.stateSeq
		if locked && b.explorer != nil {
			b.explorer.Close()
		}
		if b.editor != nil {
			b.editor.Close()
		}
		links = b.nativeLinks()
	}
	send(locked, pinGiven)
	b.stateMu.Unlock()
	if changed {
		b.sendNativeState(links, seq, locked, pinGiven)
	}
}

// nativeLinks snapshots the live links of the associated sessions. The caller
// holds stateMu, which also guards the change record. It takes b.mu briefly.
func (b *Broker) nativeLinks() []*sessionLink {
	b.mu.Lock()
	defer b.mu.Unlock()
	var links []*sessionLink
	for s := range b.sessions {
		if !s.associated || s.closed {
			continue
		}
		if v, ok := sessionLinks.Load(s); ok {
			links = append(links, v.(*sessionLink))
		}
	}
	return links
}

// sendNativeState sends one native-state message to each link. It runs outside
// stateMu. Each link keeps the order of pushes and uses a bounded write, so one
// relay that does not read cannot block the others.
func (b *Broker) sendNativeState(links []*sessionLink, seq uint64, locked, pinGiven bool) {
	msg := nativeStateMsg{Version: Version, Type: "native-state"}
	msg.Lock.Locked = locked
	if pinGiven {
		msg.Pin = "given"
	} else {
		msg.Pin = "needed"
	}
	for _, l := range links {
		go l.sendState(seq, msg)
	}
}

// shouldPoll reports whether the 2 s state poll must run: a Dux connection or
// at least one extension session is open.
func (b *Broker) shouldPoll() bool {
	if b.dux.Connected() {
		return true
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	for s := range b.sessions {
		if s.associated && !s.closed {
			return true
		}
	}
	return false
}

// RunStatePoll checks rbw every 2 s while a Dux or extension session is open and
// pushes the vault state on a change. It returns when ctx ends.
func (b *Broker) RunStatePoll(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if b.shouldPoll() {
				b.syncState(ctx)
			}
		}
	}
}

// retryAfter is the whole seconds until the next PIN attempt is allowed, or 0.
func (b *Broker) retryAfter() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	d := b.nextAttempt.Sub(b.config.Now())
	if d <= 0 {
		return 0
	}
	secs := d / time.Second
	if d%time.Second != 0 {
		secs++
	}
	return int(secs)
}

// RunSleepWatch runs watch (production passes WatchSleep) with ExpirePIN as the
// sleep handler. PIN authorization is refused until the watcher calls onReady
// (it holds its first inhibitor lock) and again after the watcher returns.
// A failed watcher restarts with capped backoff (1s doubling to 60s).
func (b *Broker) RunSleepWatch(ctx context.Context, watch func(ctx context.Context, onSleep, onResume, onReady func()) error) {
	delay := time.Second
	up := false
	loggedDown := false
	ready := func() {
		b.mu.Lock()
		b.sleepDown = false
		b.mu.Unlock()
		if !up {
			b.config.Logf("sleep-watch: ready")
		}
		up = true
		loggedDown = false
	}
	for ctx.Err() == nil {
		started := time.Now()
		err := watch(ctx, b.ExpirePIN, nil, ready)
		b.mu.Lock()
		b.sleepDown = true
		b.mu.Unlock()
		b.ExpirePIN()
		if ctx.Err() != nil {
			return
		}
		// Log one line for each state change. The reason is a fixed word.
		if up || !loggedDown {
			b.config.Logf("sleep-watch: unavailable reason=%s", sleepWatchReason(err))
			loggedDown = true
		}
		up = false
		if time.Since(started) > time.Minute {
			delay = time.Second
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		delay = min(delay*2, time.Minute)
	}
}

// sleepWatchReason maps a watcher error to a fixed code. It never echoes the
// error text, which may hold host detail.
func sleepWatchReason(err error) string {
	if err != nil && strings.Contains(err.Error(), "inhibit") {
		return "inhibit"
	}
	return "bus"
}

// refresh ends PIN authorization when the PIN verifier was replaced or cannot
// be read. rbw lock state does not end it: rbw owns that.
func (b *Broker) refresh(ctx context.Context) {
	// A cancelled request is no evidence that the shared vault authority
	// changed. Its own operation still rejects the cancelled context.
	if ctx.Err() != nil {
		return
	}
	b.mu.Lock()
	if !b.pinAuthorized {
		b.mu.Unlock()
		return
	}
	epoch := b.epoch
	version := b.pinVersion
	b.mu.Unlock()
	current, err := b.pin.Version(ctx)
	if ctx.Err() != nil {
		return
	}
	if err != nil || current != version {
		b.mu.Lock()
		changed := ctx.Err() == nil && b.epoch == epoch && b.pinAuthorized
		if changed {
			b.expireLocked()
		}
		b.mu.Unlock()
		if changed {
			if r, ok := b.backend.(revoker); ok {
				r.Revoke()
			}
			b.publishPINState()
		}
	}
}

// Call only while unlockMu is held, after ALLOW and immediately before the
// verifier. DENY has no PIN attempt. Persistence failure prevents verification.
func (b *Broker) verifyAttempt(verify func() (bool, error)) (bool, error) {
	b.mu.Lock()
	b.failures = min(b.failures+1, 1_000_000)
	delay := time.Second * time.Duration(1<<min(b.failures-1, 10))
	b.nextAttempt = b.config.Now().Add(delay)
	attempt := AttemptState{Failures: b.failures, NextAttempt: b.nextAttempt.UnixMilli()}
	b.mu.Unlock()
	if err := b.config.Attempts.Save(attempt); err != nil {
		return false, err
	}
	return verify()
}

// promptResultCode maps an approval outcome to a prompt-result result. An
// outcome with no dedicated result ends as cancelled.
func promptResultCode(code string) string {
	switch code {
	case "":
		return "approved"
	case "denied":
		return "denied"
	case "rate-limited":
		return "rate-limited"
	case "sleep-watch-unavailable":
		return "sleep-watch-unavailable"
	case "cancelled":
		return "cancelled"
	default:
		return "cancelled"
	}
}

// sendPromptResult sends the final result of one prompt, when one was sent.
func (b *Broker) sendPromptResult(id, result string, retryAfter int) {
	if id == "" {
		return
	}
	_ = b.dux.PromptResult(id, result, retryAfter)
}

// duxApprove shows one Dux prompt. When the prompt asks for the PIN, it applies
// the attempt rules and sets pinAuthorized on success. It returns "" when the
// user approved (and, if asked, gave a correct PIN).
func (b *Broker) duxApprove(ctx context.Context, prompt DuxPrompt) string {
	if !b.dux.Connected() {
		return "dux-unavailable"
	}
	if prompt.PINRequired {
		// At most one PIN prompt/attempt at once. Browsers never supply the PIN.
		if !b.unlockMu.TryLock() {
			return "rate-limited"
		}
		defer b.unlockMu.Unlock()
		b.mu.Lock()
		down := b.sleepDown
		wait := b.config.Now().Before(b.nextAttempt)
		epoch := b.epoch
		b.mu.Unlock()
		if down {
			return "sleep-watch-unavailable"
		}
		if wait {
			return "rate-limited"
		}
		return b.duxPIN(ctx, prompt, epoch)
	}
	ans, id, code := b.duxPrompt(ctx, prompt)
	clear(ans.PIN)
	b.sendPromptResult(id, promptResultCode(code), 0)
	return code
}

// duxPrompt sends one prompt and returns the answer, the prompt ID (empty when
// no prompt was sent) and the outcome code.
func (b *Broker) duxPrompt(ctx context.Context, prompt DuxPrompt) (DuxAnswer, string, string) {
	ans, id, err := b.dux.Prompt(ctx, prompt)
	if err != nil {
		clear(ans.PIN)
		switch {
		case errors.Is(err, ErrDuxBusy):
			return DuxAnswer{}, "", "dux-busy"
		case errors.Is(err, ErrDuxUnavailable):
			return DuxAnswer{}, "", "dux-unavailable"
		case ctx.Err() != nil:
			return DuxAnswer{}, id, "cancelled"
		}
		return DuxAnswer{}, id, "unavailable"
	}
	if !ans.Approved {
		clear(ans.PIN)
		return DuxAnswer{}, id, "denied"
	}
	return ans, id, ""
}

// duxPIN runs with unlockMu held and the attempt delay already checked.
func (b *Broker) duxPIN(ctx context.Context, prompt DuxPrompt, epoch uint64) string {
	before, err := b.pin.Version(ctx)
	if err != nil {
		return "unavailable"
	}
	ans, id, code := b.duxPrompt(ctx, prompt)
	if code != "" {
		b.sendPromptResult(id, promptResultCode(code), 0)
		return code
	}
	defer clear(ans.PIN)
	if ctx.Err() != nil {
		b.sendPromptResult(id, "cancelled", 0)
		return "cancelled"
	}
	ok, err := b.verifyAttempt(func() (bool, error) { return b.pin.Verify(ctx, ans.PIN) })
	if err != nil {
		b.sendPromptResult(id, "cancelled", 0)
		return "unavailable"
	}
	if !ok {
		b.sendPromptResult(id, "wrong-pin", b.retryAfter())
		return "denied"
	}
	after, err := b.pin.Version(ctx)
	if err != nil || before != after {
		b.sendPromptResult(id, "cancelled", 0)
		return "stale-context"
	}
	if err := b.config.Attempts.Save(AttemptState{}); err != nil {
		b.sendPromptResult(id, "cancelled", 0)
		return "unavailable"
	}
	b.mu.Lock()
	if b.epoch != epoch || ctx.Err() != nil {
		b.mu.Unlock()
		b.sendPromptResult(id, "cancelled", 0)
		return "cancelled"
	}
	if b.sleepDown {
		b.mu.Unlock()
		b.sendPromptResult(id, "sleep-watch-unavailable", 0)
		return "sleep-watch-unavailable"
	}
	b.pinAuthorized = true
	b.pinVersion = after
	b.failures = 0
	b.nextAttempt = time.Time{}
	b.mu.Unlock()
	b.sendPromptResult(id, "approved", 0)
	b.publishPINState()
	return ""
}

// match lists the item names whose saved URIs match the recipient frame URL. It needs no PIN and
// no Dux, and it never reads usernames, passwords or revisions into the reply.
func (s *Session) match(ctx context.Context, c BrowserContext, frameURL string) ([]MatchItem, string) {
	b := s.broker
	if !b.backend.Ready(ctx) {
		return nil, "vault-locked"
	}
	items, err := b.backend.Matches(ctx, c.FrameOrigin, frameURL)
	if err != nil {
		// Matches fails with this error when the guarded rbw session is locked.
		if !b.backend.Ready(ctx) {
			return nil, "vault-locked"
		}
		return nil, "unavailable"
	}
	out := make([]MatchItem, 0, len(items))
	for _, item := range items {
		if item.NoUsername && item.NoPassword {
			continue
		}
		if item.Origin != c.FrameOrigin || !validText(item.ID, 512) || !validText(item.Label, 512) {
			continue
		}
		out = append(out, MatchItem{ID: item.ID, Name: item.Label, HasTotp: item.HasTOTP})
	}
	if len(out) > MaxMatchItems {
		return nil, "unavailable"
	}
	return out, ""
}

// identifierReleasePerMinute bounds the username-only releases of one session.
const identifierReleasePerMinute = 30

// allowIdentifierRelease records one username release and reports whether the
// session is within its rate limit. It is guarded by broker.mu.
func (s *Session) allowIdentifierRelease() bool {
	b := s.broker
	now := b.config.Now()
	cutoff := now.Add(-time.Minute)
	kept := s.identifierReleases[:0]
	for _, at := range s.identifierReleases {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	if len(kept) >= identifierReleasePerMinute {
		s.identifierReleases = kept
		return false
	}
	s.identifierReleases = append(kept, now)
	return true
}

// releaseIdentifier answers native-release-identifier: it returns only the
// username of an item that matches the frame URL. It needs no Dux prompt, no
// grant and no PIN. It never reads or returns a password or a one-time code.
func (s *Session) releaseIdentifier(ctx context.Context, c BrowserContext, frameURL, itemID string) (string, string) {
	b := s.broker
	if !b.backend.Ready(ctx) {
		return "", "vault-locked"
	}
	items, code := b.matchedItems(ctx, c.FrameOrigin, frameURL)
	if code != "" {
		if code == "locked" {
			return "", "vault-locked"
		}
		return "", code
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
		return "", "item-not-found"
	}
	if selected.NoUsername {
		return "", "no-username"
	}
	// The username is public metadata from `rbw list --raw`; the release never
	// reads the vault with `rbw get --raw`. Items that need a reprompt also work.
	value := selected.User
	if value == "" || !validText(value, 4096) {
		return "", "no-username"
	}
	b.mu.Lock()
	if s.closed {
		b.mu.Unlock()
		return "", "not-associated"
	}
	allowed := s.allowIdentifierRelease()
	b.mu.Unlock()
	if !allowed {
		return "", "rate-limited"
	}
	return value, ""
}

func (s *Session) approve(ctx context.Context, c BrowserContext, p FillPlan, itemID, frameURL string, jevRoles bool) (string, *FillGrant, string) {
	b := s.broker
	b.refresh(ctx)
	// Generated values require the encrypted pending-generation adapter from .6.
	for _, a := range p.Assignments {
		if a.Source == "generated-password" {
			return "", nil, "unsupported-operation"
		}
	}
	// No Dux means no approval: fail before any extraction or attempt.
	if !b.dux.Connected() {
		return "", nil, "dux-unavailable"
	}
	if !b.backend.Ready(ctx) {
		return "", nil, "locked"
	}
	b.mu.Lock()
	if s.closed {
		b.mu.Unlock()
		return "", nil, "locked"
	}
	if _, exists := s.operations[p.OperationID]; exists {
		b.mu.Unlock()
		return "", nil, "replayed"
	}
	if _, exists := s.flowOperations[p.OperationID]; exists {
		b.mu.Unlock()
		return "", nil, "replayed"
	}
	if len(s.operations) >= 256 {
		b.mu.Unlock()
		return "", nil, "unavailable"
	}
	// Reserve the operation ID before any asynchronous host prompt. This also
	// prevents two simultaneous approve requests from creating two usable grants.
	opCtx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	p.Assignments = append([]Assignment(nil), p.Assignments...)
	op := &operation{context: c, plan: p, state: "preparing", epoch: b.epoch, opCtx: opCtx, cancel: cancel}
	s.operations[p.OperationID] = op
	b.mu.Unlock()
	callCtx, stopCall := flowCallContext(ctx, opCtx)
	defer stopCall()
	fail := func(code string) (string, *FillGrant, string) {
		b.mu.Lock()
		op.state = "cancelled"
		op.cancel()
		b.mu.Unlock()
		return "", nil, code
	}
	selected, viaContinuation, code := b.approveFill(callCtx, s, c, p, itemID, frameURL, jevRoles)
	if code != "" {
		return fail(code)
	}
	var token [32]byte
	if _, err := rand.Read(token[:]); err != nil {
		return fail("unavailable")
	}
	b.refresh(callCtx)
	b.mu.Lock()
	defer b.mu.Unlock()
	if callCtx.Err() != nil || !b.pinAuthorized || s.closed || op.state != "preparing" || b.epoch != op.epoch {
		op.state = "cancelled"
		return "", nil, "stale-context"
	}
	op.item = *selected
	op.viaContinuation = viaContinuation
	op.state = "reserved"
	op.grantID = hex.EncodeToString(token[:])
	s.grants[op.grantID] = op
	op.grant = FillGrant{OperationIdentity: p.OperationIdentity, Binding: Binding{BrowserContext: c, GroupHandle: p.GroupHandle, Revision: p.Revision}, ItemID: selected.ID, ExpiresAt: b.config.Now().Add(b.config.GrantLifetime).UnixMilli(), State: "reserved"}
	grant := op.grant
	return op.grantID, &grant, ""
}

func (s *Session) release(ctx context.Context, c BrowserContext, id OperationIdentity, grantID, frameURL string) (*FillGrant, map[string]string, string) {
	b := s.broker
	b.mu.Lock()
	op := s.grants[grantID]
	if !b.pinAuthorized || s.closed {
		b.mu.Unlock()
		return nil, nil, "locked"
	}
	if op == nil || op.state != "reserved" {
		b.mu.Unlock()
		return nil, nil, "replayed"
	}
	opCtx := op.opCtx
	b.mu.Unlock()
	// Cancellation of either message or approved operation must reach every
	// backend command, including the first refresh before reservation checks.
	ctx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(opCtx, cancel)
	defer func() { stop(); cancel() }()
	if opCtx.Err() != nil {
		cancel()
	}
	b.refresh(ctx)
	b.mu.Lock()
	if !b.pinAuthorized || s.closed {
		b.mu.Unlock()
		return nil, nil, "locked"
	}
	if op == nil || op.state != "reserved" {
		b.mu.Unlock()
		return nil, nil, "replayed"
	}
	if op.plan.OperationIdentity != id || !sameContext(op.context, c) {
		op.state = "cancelled"
		op.cancel()
		b.mu.Unlock()
		return nil, nil, "stale-context"
	}
	if b.config.Now().UnixMilli() >= op.grant.ExpiresAt {
		op.state = "cancelled"
		op.cancel()
		b.mu.Unlock()
		return nil, nil, "expired"
	}
	// This transition is atomic and precedes metadata validation and extraction.
	// Failure never makes the grant reusable.
	op.state = "consuming"
	epoch := b.epoch
	b.mu.Unlock()
	fail := func(code string) (*FillGrant, map[string]string, string) {
		b.mu.Lock()
		op.state = "cancelled"
		op.cancel()
		b.mu.Unlock()
		return nil, nil, code
	}
	items, err := b.backend.Matches(ctx, c.FrameOrigin, frameURL)
	if err != nil {
		return fail("unavailable")
	}
	current := false
	for _, i := range items {
		if i == op.item {
			current = true
			break
		}
	}
	if !current {
		return fail("denied")
	}
	b.refresh(ctx)
	b.mu.Lock()
	valid := b.pinAuthorized && !s.closed && b.epoch == epoch && op.state == "consuming"
	b.mu.Unlock()
	if !valid || ctx.Err() != nil {
		return fail("stale-context")
	}
	if op.plan.Operation == "otp" {
		backend, ok := b.backend.(totpBackend)
		if !ok {
			return fail("unavailable")
		}
		code, cerr := backend.Code(ctx, op.item.ID)
		if cerr != nil {
			clear(code)
			if !b.backend.Ready(ctx) {
				return fail("locked")
			}
			return fail("unavailable")
		}
		slots := 0
		for _, a := range op.plan.Assignments {
			if a.Role == "otp-slot" {
				slots++
			}
		}
		result := make(map[string]string, len(op.plan.Assignments))
		bad := slots > 0 && (slots != len(op.plan.Assignments) || slots != len(code))
		if !bad {
			for i, a := range op.plan.Assignments {
				if slots > 0 {
					result[a.Handle] = string(code[i : i+1])
				} else {
					result[a.Handle] = string(code)
				}
			}
		}
		clear(code)
		if bad {
			clear(result)
			return fail("invalid-request")
		}
		b.mu.Lock()
		if !b.pinAuthorized || s.closed || op.state != "consuming" || b.epoch != epoch || ctx.Err() != nil || b.config.Now().UnixMilli() >= op.grant.ExpiresAt {
			clear(result)
			op.state = "cancelled"
			b.mu.Unlock()
			return nil, nil, "stale-context"
		}
		op.state = "consumed"
		op.grant.State = "consumed"
		op.cancel()
		grant := op.grant
		grant.State = "reserved"
		b.mu.Unlock()
		return &grant, result, ""
	}
	sources := []string{}
	seen := map[string]bool{}
	for _, a := range op.plan.Assignments {
		if !seen[a.Source] {
			sources = append(sources, a.Source)
			seen[a.Source] = true
		}
	}
	values, err := b.backend.Extract(ctx, op.item.ID, sources)
	if err != nil {
		return fail(extractCode(err))
	}
	items, err = b.backend.Matches(ctx, c.FrameOrigin, frameURL)
	current = false
	for _, i := range items {
		if i == op.item {
			current = true
			break
		}
	}
	if err != nil || !current {
		clear(values)
		return fail("denied")
	}
	b.refresh(ctx)
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.pinAuthorized || s.closed || op.state != "consuming" || b.epoch != epoch || ctx.Err() != nil || b.config.Now().UnixMilli() >= op.grant.ExpiresAt {
		clear(values)
		op.state = "cancelled"
		return nil, nil, "stale-context"
	}
	result := make(map[string]string, len(op.plan.Assignments))
	otpSlots := 0
	for _, a := range op.plan.Assignments {
		if a.Role == "otp-slot" {
			otpSlots++
		}
	}
	if otpSlots > 0 && (otpSlots != len(op.plan.Assignments) || len(values["otp"]) != otpSlots) {
		clear(values)
		op.state = "cancelled"
		return nil, nil, "invalid-request"
	}
	for index, a := range op.plan.Assignments {
		v, ok := values[a.Source]
		if !ok || len(v) == 0 || len(v) > 4096 {
			clear(values)
			clear(result)
			op.state = "cancelled"
			return nil, nil, "unavailable"
		}
		if otpSlots > 0 {
			if v[index] < '0' || v[index] > '9' {
				clear(values)
				clear(result)
				op.state = "cancelled"
				return nil, nil, "invalid-request"
			}
			v = v[index : index+1]
		}
		result[a.Handle] = v
	}
	clear(values)
	op.state = "consumed"
	op.grant.State = "consumed"
	op.cancel()
	grant := op.grant
	// The host record is consumed. The returned projection is the reservation
	// for one direct browser delivery, whose registry must independently retire
	// it after the fill. It cannot make this native operation reusable.
	grant.State = "reserved"
	return &grant, result, ""
}

// extractCode maps an Extract failure to a fixed native error code. An empty
// username or password is a clear result: no-username or no-password.
func extractCode(err error) string {
	switch {
	case errors.Is(err, errNoUsername):
		return "no-username"
	case errors.Is(err, errNoPassword):
		return "no-password"
	case errors.Is(err, errRepromptRequired):
		return "reprompt-required"
	case errors.Is(err, errItemNotFound):
		return "item-not-found"
	case errors.Is(err, errVaultLocked):
		return "vault-locked"
	}
	return "unavailable"
}
