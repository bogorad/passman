package broker

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"sync"
	"time"
)

// Item contains metadata only. Revision changes when item access or values
// change; a selected item must still match this metadata before extraction.
type Item struct{ ID, Label, Origin, Revision string }
type Backend interface {
	Matches(context.Context, string) ([]Item, error)
	Extract(context.Context, string, []string) (map[string]string, error)
	Unlock(context.Context) error
	Lock(context.Context) error
	Ready(context.Context) bool
}

// PINAuthority reports the separate vault PIN's current authority version.
// Neither the PIN nor its verifier enters the browser protocol.
type PINAuthority interface {
	Version(context.Context) (string, error)
}
type PINVerifier interface {
	PINAuthority
	Verify(context.Context, []byte) (bool, error)
}
type FirstRequestUI interface {
	// The Item is the account the user chose in the browser. Its Label is empty
	// while the vault is still locked, because names are unreadable until the
	// PIN is accepted. Flow requests pass a zero Item.
	ApproveUnlock(context.Context, Principal, BrowserContext, FillPlan, string, string, Item) (Approval, []byte, error)
}
type Approval struct {
	ItemID         string
	AllowOnce      bool
	AllowEmbedding bool
}
type Approver interface {
	Approve(context.Context, Principal, BrowserContext, FillPlan, Item) (Approval, error)
}

// Principal is supplied by authenticated host transport, never request JSON.
// Peer authentication must establish the room, installation and profile before
// NewSession. The extension must independently establish browser sender context.
type Principal struct {
	Room            string `json:"room"`
	ExtensionOrigin string `json:"extensionOrigin"`
	Profile         string `json:"profile"`
}
type Config struct {
	AllowedExtensions map[string]bool
	GrantLifetime     time.Duration
	Now               func() time.Time
	Attempts          AttemptStore
	FirstRequestUI    FirstRequestUI
	// Historical unit fixtures can explicitly retain standalone unlock. Live
	// hosts and browser E2E fixtures use first-request approval instead.
	FixtureStandaloneUnlock bool
	// FixtureItemIDs accepts the synthetic fixture item IDs. Fixture hosts only.
	FixtureItemIDs bool
	// Nil disables generation/capture/save wire operations. A configured flow
	// service requires protected storage and explicit host approval adapters.
	Flows *FlowConfig
}
type Broker struct {
	mu            sync.Mutex
	unlockMu      sync.Mutex
	desktopMu     sync.Mutex
	backend       Backend
	pin           PINAuthority
	approver      Approver
	config        Config
	locked        bool
	desktopLocked bool
	pinVersion    string
	epoch         uint64
	failures      int
	nextAttempt   time.Time
	sessions      map[*Session]bool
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
}

func New(config Config, backend Backend, pin PINAuthority, approver Approver) (*Broker, error) {
	if backend == nil || pin == nil || approver == nil || config.Attempts == nil || len(config.AllowedExtensions) == 0 {
		return nil, errors.New("missing host adapter")
	}
	if config.Now == nil {
		config.Now = time.Now
	}
	if config.Flows != nil && config.Flows.validate() != nil {
		return nil, errors.New("incomplete flow host adapters")
	}
	if config.FirstRequestUI != nil {
		if _, ok := pin.(PINVerifier); !ok {
			return nil, errors.New("missing vault PIN verifier")
		}
	}
	if config.GrantLifetime <= 0 || config.GrantLifetime > time.Minute {
		config.GrantLifetime = 30 * time.Second
	}
	attempts, err := config.Attempts.Load()
	if err != nil {
		return nil, err
	}
	return &Broker{config: config, backend: backend, pin: pin, approver: approver, locked: true, desktopLocked: !config.FixtureStandaloneUnlock, sessions: map[*Session]bool{}, failures: attempts.Failures, nextAttempt: time.UnixMilli(attempts.NextAttempt)}, nil
}
func (b *Broker) NewSession(p Principal) (*Session, error) {
	if (p.Room != "internet" && p.Room != "developer") || !b.config.AllowedExtensions[p.ExtensionOrigin] || !validText(p.Profile, 512) {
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
		result.Lock = b.state()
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
		err := b.Lock(ctx)
		if err != nil {
			return reject("unavailable")
		}
		result.Type = "native-status"
		result.Lock = b.state()
	case "native-status":
		b.refresh(ctx)
		result.Type = "native-status"
		result.Lock = b.state()
	case "native-unlock":
		code := b.unlock(ctx)
		if code != "" {
			return reject(code)
		}
		result.Type = "native-status"
		result.Lock = b.state()
	case "native-match":
		items, code := s.match(ctx, *r.Context)
		if code != "" {
			return reject(code)
		}
		result.Type = "native-matches"
		result.Items = items
	case "native-approve":
		grantID, grant, code := s.approve(ctx, *r.Context, *r.Plan, r.ItemID)
		if code != "" {
			return reject(code)
		}
		result.Type = "native-approved"
		result.Grant = grant
		result.GrantID = grantID
	case "native-release":
		grant, values, code := s.release(ctx, *r.Context, *r.Operation, r.GrantID)
		if code != "" {
			return reject(code)
		}
		result.Type = "native-released"
		result.Grant = grant
		result.Values = values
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
func (b *Broker) state() *LockState {
	b.mu.Lock()
	defer b.mu.Unlock()
	s := &LockState{Version: Version, Type: "lock-state", Locked: b.locked}
	return s
}
func (b *Broker) invalidateLocked() {
	b.locked = true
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

// Lock invalidates authorization immediately; no prompt or PIN check occurs.
// An in-flight backend read can finish, but its result cannot pass the epoch check.
func (b *Broker) Lock(ctx context.Context) error {
	b.mu.Lock()
	b.invalidateLocked()
	b.mu.Unlock()
	return b.backend.Lock(ctx)
}

// DesktopLocked/Unlocked are host-only integration methods. No native request
// can call DesktopUnlocked. A fresh desktop session always starts vault-locked.
func (b *Broker) DesktopLocked(ctx context.Context) error {
	b.desktopMu.Lock()
	defer b.desktopMu.Unlock()
	b.mu.Lock()
	b.desktopLocked = true
	b.invalidateLocked()
	b.mu.Unlock()
	return b.backend.Lock(ctx)
}
func (b *Broker) DesktopUnlocked(ctx context.Context) error {
	b.desktopMu.Lock()
	defer b.desktopMu.Unlock()
	b.mu.Lock()
	alreadyUnlocked := !b.desktopLocked
	b.mu.Unlock()
	if alreadyUnlocked {
		return nil
	}
	if err := b.Lock(ctx); err != nil {
		return err
	}
	b.mu.Lock()
	b.desktopLocked = false
	b.mu.Unlock()
	return nil
}
func (b *Broker) refresh(ctx context.Context) {
	// A cancelled request is no evidence that the shared vault authority or
	// backend changed. Its own operation still rejects the cancelled context.
	if ctx.Err() != nil {
		return
	}
	b.mu.Lock()
	if b.locked {
		b.mu.Unlock()
		return
	}
	epoch := b.epoch
	version := b.pinVersion
	b.mu.Unlock()
	current, err := b.pin.Version(ctx)
	ready := b.backend.Ready(ctx)
	if ctx.Err() != nil {
		return
	}
	if err != nil || current != version || !ready {
		b.mu.Lock()
		changed := ctx.Err() == nil && b.epoch == epoch && !b.locked
		if changed {
			b.invalidateLocked()
		}
		b.mu.Unlock()
		if changed {
			_ = b.backend.Lock(ctx)
		}
	}
}
func (b *Broker) unlock(ctx context.Context) string {
	if !b.config.FixtureStandaloneUnlock {
		return "unsupported-operation"
	}
	pin, ok := b.pin.(interface {
		PromptAndVerify(context.Context) (bool, error)
	})
	if !ok {
		return "unsupported-operation"
	}
	return b.unlockWith(ctx, func() (bool, error) { return b.verifyAttempt(func() (bool, error) { return pin.PromptAndVerify(ctx) }) })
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
func (b *Broker) unlockWith(ctx context.Context, verify func() (bool, error)) string {
	// At most one host PIN prompt/attempt at once. Browsers never supply the PIN.
	if !b.unlockMu.TryLock() {
		return "rate-limited"
	}
	defer b.unlockMu.Unlock()
	b.refresh(ctx)
	b.mu.Lock()
	if b.desktopLocked {
		b.mu.Unlock()
		return "locked"
	}
	if !b.locked {
		b.mu.Unlock()
		return ""
	}
	if b.config.Now().Before(b.nextAttempt) {
		b.mu.Unlock()
		return "rate-limited"
	}
	epoch := b.epoch
	b.mu.Unlock()
	before, err := b.pin.Version(ctx)
	if err != nil {
		return "unavailable"
	}
	ok, err := verify()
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
	if err = b.backend.Unlock(ctx); err != nil {
		return "unavailable"
	}
	if !b.backend.Ready(ctx) {
		_ = b.backend.Lock(ctx)
		return "unavailable"
	}
	if err := b.config.Attempts.Save(AttemptState{}); err != nil {
		_ = b.backend.Lock(ctx)
		return "unavailable"
	}
	b.mu.Lock()
	if b.epoch != epoch || ctx.Err() != nil {
		b.mu.Unlock()
		_ = b.backend.Lock(ctx)
		return "cancelled"
	}
	b.locked = false
	b.pinVersion = after
	b.failures = 0
	b.nextAttempt = time.Time{}
	b.mu.Unlock()
	return ""
}

// match lists the item names for the recipient frame origin. It needs no PIN and
// no Dux, and it never reads usernames, passwords or revisions into the reply.
func (s *Session) match(ctx context.Context, c BrowserContext) ([]MatchItem, string) {
	b := s.broker
	b.mu.Lock()
	desktopLocked := b.desktopLocked
	b.mu.Unlock()
	if desktopLocked || !b.backend.Ready(ctx) {
		return nil, "vault-locked"
	}
	items, err := b.backend.Matches(ctx, c.FrameOrigin)
	if err != nil {
		// Matches fails with this error when the guarded rbw session is locked.
		if !b.backend.Ready(ctx) {
			return nil, "vault-locked"
		}
		return nil, "unavailable"
	}
	out := make([]MatchItem, 0, len(items))
	for _, item := range items {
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

func (s *Session) approve(ctx context.Context, c BrowserContext, p FillPlan, itemID string) (string, *FillGrant, string) {
	b := s.broker
	b.refresh(ctx)
	// Generated values require the encrypted pending-generation adapter from .6.
	for _, a := range p.Assignments {
		if a.Source == "generated-password" {
			return "", nil, "unsupported-operation"
		}
	}
	b.mu.Lock()
	if s.closed || b.desktopLocked || (b.locked && b.config.FirstRequestUI == nil) {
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
	approval, allowed, code := b.approveRequest(callCtx, s.principal, c, p, "", "fill", itemID, func(ctx context.Context, items []Item) (Approval, error) {
		// With a selected item, approveRequest passes exactly that one item.
		return b.approver.Approve(ctx, s.principal, c, p, items[0])
	})
	if code != "" {
		return fail(code)
	}
	if approval.ItemID != itemID {
		return fail("denied")
	}
	if !approval.AllowOnce || (c.FrameOrigin != c.TopOrigin && !approval.AllowEmbedding) {
		return fail("denied")
	}
	var selected *Item
	for _, i := range allowed {
		if i.ID == approval.ItemID {
			x := i
			selected = &x
			break
		}
	}
	if selected == nil {
		return fail("denied")
	}
	var token [32]byte
	if _, err := rand.Read(token[:]); err != nil {
		return fail("unavailable")
	}
	b.refresh(callCtx)
	b.mu.Lock()
	defer b.mu.Unlock()
	if callCtx.Err() != nil || b.locked || s.closed || op.state != "preparing" || b.epoch != op.epoch {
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

func (s *Session) release(ctx context.Context, c BrowserContext, id OperationIdentity, grantID string) (*FillGrant, map[string]string, string) {
	b := s.broker
	b.mu.Lock()
	op := s.grants[grantID]
	if b.locked || s.closed {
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
	if b.locked || s.closed {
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
	items, err := b.backend.Matches(ctx, c.FrameOrigin)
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
	valid := !b.locked && !s.closed && b.epoch == epoch && op.state == "consuming"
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
		return fail("unavailable")
	}
	items, err = b.backend.Matches(ctx, c.FrameOrigin)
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
	if b.locked || s.closed || op.state != "consuming" || b.epoch != epoch || ctx.Err() != nil || b.config.Now().UnixMilli() >= op.grant.ExpiresAt {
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
