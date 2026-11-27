package broker

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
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

// DuxUI is the approval surface. *DuxServer satisfies it.
type DuxUI interface {
	Prompt(context.Context, DuxPrompt) (DuxAnswer, error)
	SetPINState(bool)
	Connected() bool
	// SendTOTP sends one one-time code to Dux for the clipboard. The caller
	// clears its buffer. NotifyTOTPFailed makes Dux show that the
	// code was not copied. Both fail when Dux is not connected.
	SendTOTP(code []byte) error
	NotifyTOTPFailed() error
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
	// Diagnostics turns on the native-diag events. The host config sets it.
	Diagnostics bool
	// Jev answers native-ask-jev. Nil refuses the request.
	Jev JevAsker
	// Mappings stores the field mappings. Nil refuses the mapping requests.
	Mappings Mappings
	// Nil disables generation/capture/save wire operations. A configured flow
	// service requires protected storage and explicit host approval adapters.
	Flows *FlowConfig
}
type Broker struct {
	mu       sync.Mutex
	unlockMu sync.Mutex
	backend  Backend
	pin      PINVerifier
	dux      DuxUI
	config   Config
	// pinAuthorized is memory only. It ends on sleep, PIN replacement or restart.
	pinAuthorized bool
	// sleepDown is true while the sleep watcher is not running.
	sleepDown   bool
	pinVersion  string
	epoch       uint64
	failures    int
	nextAttempt time.Time
	sessions    map[*Session]bool
	// notifyMu orders PIN-state notifications to Dux.
	notifyMu sync.Mutex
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
	// diagTimes holds the times of the recent diagnostic events. Guarded by broker.mu.
	diagTimes []time.Time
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
	return &Broker{config: config, sleepDown: config.RequireSleepWatch, backend: backend, pin: verifier, dux: dux, sessions: map[*Session]bool{}, failures: attempts.Failures, nextAttempt: time.UnixMilli(attempts.NextAttempt)}, nil
}
func (b *Broker) NewSession(p Principal) (*Session, error) {
	if !b.config.AllowedExtensions[p.ExtensionOrigin] {
		return nil, errors.New("unauthorized-peer")
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	s := &Session{broker: b, principal: p, operations: map[string]*operation{}, grants: map[string]*operation{}, flowOperations: map[string]*flowOperation{}}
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
		result.Diagnostics = b.config.Diagnostics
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
		result.Diagnostics = b.config.Diagnostics
	case "native-status":
		b.refresh(ctx)
		result.Type = "native-status"
		result.Lock = b.state(ctx)
		result.Diagnostics = b.config.Diagnostics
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
	case "native-diag":
		if code := s.handleDiag(*r.Diag); code != "" {
			return reject(code)
		}
		result.Type = "native-diagnosed"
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

// state reports only whether rbw is locked. Chrome never learns the PIN state.
func (b *Broker) state(ctx context.Context) *LockState {
	return &LockState{Version: Version, Type: "lock-state", Locked: !b.backend.Ready(ctx)}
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
	b.publishPINState()
}

// publishPINState sends the current PIN state to Dux. The notify mutex makes the
// read and the send one step, so Dux never ends on a stale state.
func (b *Broker) publishPINState() {
	b.notifyMu.Lock()
	defer b.notifyMu.Unlock()
	b.mu.Lock()
	given := b.pinAuthorized
	b.mu.Unlock()
	b.dux.SetPINState(given)
}

// RunSleepWatch runs watch (production passes WatchSleep) with ExpirePIN as the
// sleep handler. PIN authorization is refused until the watcher calls onReady
// (it holds its first inhibitor lock) and again after the watcher returns.
// A failed watcher restarts with capped backoff (1s doubling to 60s).
func (b *Broker) RunSleepWatch(ctx context.Context, watch func(ctx context.Context, onSleep, onResume, onReady func()) error) {
	delay := time.Second
	ready := func() {
		b.mu.Lock()
		b.sleepDown = false
		b.mu.Unlock()
	}
	for ctx.Err() == nil {
		started := time.Now()
		_ = watch(ctx, b.ExpirePIN, nil, ready)
		b.mu.Lock()
		b.sleepDown = true
		b.mu.Unlock()
		b.ExpirePIN()
		if ctx.Err() != nil {
			return
		}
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
	ans, code := b.duxPrompt(ctx, prompt)
	clear(ans.PIN)
	return code
}

func (b *Broker) duxPrompt(ctx context.Context, prompt DuxPrompt) (DuxAnswer, string) {
	ans, err := b.dux.Prompt(ctx, prompt)
	if err != nil {
		clear(ans.PIN)
		switch {
		case errors.Is(err, ErrDuxBusy):
			return DuxAnswer{}, "dux-busy"
		case errors.Is(err, ErrDuxUnavailable):
			return DuxAnswer{}, "dux-unavailable"
		case ctx.Err() != nil:
			return DuxAnswer{}, "cancelled"
		}
		return DuxAnswer{}, "unavailable"
	}
	if !ans.Approved {
		clear(ans.PIN)
		return DuxAnswer{}, "denied"
	}
	return ans, ""
}

// duxPIN runs with unlockMu held and the attempt delay already checked.
func (b *Broker) duxPIN(ctx context.Context, prompt DuxPrompt, epoch uint64) string {
	before, err := b.pin.Version(ctx)
	if err != nil {
		return "unavailable"
	}
	ans, code := b.duxPrompt(ctx, prompt)
	if code != "" {
		return code
	}
	defer clear(ans.PIN)
	if ctx.Err() != nil {
		return "cancelled"
	}
	ok, err := b.verifyAttempt(func() (bool, error) { return b.pin.Verify(ctx, ans.PIN) })
	if err != nil {
		return "unavailable"
	}
	if !ok {
		return "denied"
	}
	after, err := b.pin.Version(ctx)
	if err != nil || before != after {
		return "stale-context"
	}
	if err := b.config.Attempts.Save(AttemptState{}); err != nil {
		return "unavailable"
	}
	b.mu.Lock()
	if b.epoch != epoch || ctx.Err() != nil {
		b.mu.Unlock()
		return "cancelled"
	}
	if b.sleepDown {
		b.mu.Unlock()
		return "sleep-watch-unavailable"
	}
	b.pinAuthorized = true
	b.pinVersion = after
	b.failures = 0
	b.nextAttempt = time.Time{}
	b.mu.Unlock()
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
		out = append(out, MatchItem{ID: item.ID, Name: item.Label})
	}
	if len(out) > MaxMatchItems {
		return nil, "unavailable"
	}
	return out, ""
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
	selected, code := b.approveFill(callCtx, c, p, itemID, frameURL, jevRoles)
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
	}
	return "unavailable"
}
