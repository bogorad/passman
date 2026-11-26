package broker

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"
)

// FlowCommand is a separate narrow wire envelope. The caller cannot supply an
// account ID, pending ID, room, writer, generator policy, or persistent path.
// Those are selected and retained by the host during prepare.
type FlowCommand struct {
	Action    string             `json:"action"`
	Context   *BrowserContext    `json:"context"`
	Plan      *FillPlan          `json:"plan,omitempty"`
	AuthFlow  string             `json:"authFlow,omitempty"`
	Purpose   string             `json:"purpose,omitempty"`
	Operation *OperationIdentity `json:"operation,omitempty"`
	GrantID   string             `json:"grantId,omitempty"`
	Values    map[string]string  `json:"values,omitempty"`
	Decision  string             `json:"decision,omitempty"`
	Outcome   string             `json:"outcome,omitempty"`
}
type FlowReply struct {
	AuthFlow  string `json:"authFlow"`
	State     string `json:"state"`
	PendingID string `json:"pendingId,omitempty"`
	ExpiresAt int64  `json:"expiresAt"`
}
type FlowApprover interface {
	ApproveFlow(context.Context, Principal, BrowserContext, FillPlan, string, string, []Item) (Approval, error)
}
type PendingConfirmer interface {
	ConfirmPending(context.Context, PendingMetadata, string) (bool, error)
}
type PendingWriter interface {
	WritePending(context.Context, PendingWrite) error
}
type FlowConfig struct {
	Store             *FilePendingStore
	Generator         DicewareGenerator
	WordCount         int
	PendingLifetime   time.Duration
	OperationLifetime time.Duration
	Approver          FlowApprover
	Confirmer         PendingConfirmer
	Writer            PendingWriter
}

func (c *FlowConfig) validate() error {
	if c.Store == nil || c.Generator == nil || c.WordCount < 3 || c.WordCount > 20 || c.PendingLifetime <= 0 ||
		c.OperationLifetime <= 0 || c.Approver == nil || c.Confirmer == nil || c.Writer == nil {
		return errInvalid
	}
	return nil
}

type flowOperation struct {
	plan     FillPlan
	binding  PendingBinding
	authFlow string
	purpose  string
	token    string
	state    string
	pending  PendingMetadata
	deadline time.Time
	grant    FillGrant
	epoch    uint64
	ctx      context.Context
	cancel   context.CancelFunc
}

func validFlowPlan(plan FillPlan, flow, purpose string) bool {
	if validatePlan(plan) != nil || (purpose != "generate" && purpose != "capture") {
		return false
	}
	counts := map[string]int{}
	for _, assignment := range plan.Assignments {
		counts[assignment.Role]++
	}
	if counts["new-password"] > 1 || counts["confirm-new-password"] > 1 || counts["otp"] > 0 || counts["otp-slot"] > 0 {
		return false
	}
	switch flow {
	case "login", "reauthentication":
		return purpose == "capture" && plan.Operation == "login" && counts["current-password"] == 1
	case "registration", "password-reset":
		return plan.Operation == "generate-new-password" && counts["new-password"] == 1 && counts["current-password"] == 0
	case "password-change":
		return plan.Operation == "change-password" && counts["new-password"] == 1 && counts["current-password"] == 1
	default:
		return false
	}
}
func validateFlowCommand(command FlowCommand) error {
	c := command.Context
	if c == nil || !validDocument(c.DocumentIdentity) || c.TabID < 0 || c.FrameID < 0 {
		return errInvalid
	}
	if command.Action == "prepare" {
		if command.Plan == nil || command.Operation != nil || command.GrantID != "" || command.Values != nil || command.Decision != "" || command.Outcome != "" ||
			!validText(command.Plan.OperationID, 512) || !validText(command.Plan.PlanDigest, 128) || !sameDocument(command.Plan.Document, c.DocumentIdentity) || !validFlowPlan(*command.Plan, command.AuthFlow, command.Purpose) {
			return errInvalid
		}
		return nil
	}
	if command.Plan != nil || command.AuthFlow != "" || command.Purpose != "" || command.Operation == nil || !validText(command.Operation.OperationID, 512) ||
		!validText(command.Operation.PlanDigest, 128) || !validText(command.GrantID, 512) {
		return errInvalid
	}
	switch command.Action {
	case "generate", "cancel":
		if command.Values != nil || command.Decision != "" || command.Outcome != "" {
			return errInvalid
		}
	case "capture":
		if command.Decision != "" || command.Outcome != "" || len(command.Values) == 0 || len(command.Values) > 4 {
			return errInvalid
		}
		for handle, value := range command.Values {
			if !validText(handle, 512) || !validPendingValue(value) {
				return errInvalid
			}
		}
	case "decide":
		if command.Values != nil || (command.Decision != "save" && command.Decision != "update" && command.Decision != "discard") ||
			(command.Outcome != "success-likely" && command.Outcome != "failure-observed" && command.Outcome != "outcome-unknown") {
			return errInvalid
		}
	default:
		return errInvalid
	}
	return nil
}

func decodeFlowEnvelope(data []byte, fields map[string]json.RawMessage) (Request, error) {
	var result Request
	if len(fields) != 4 || required(fields, "version", "type", "requestId", "flow") != nil {
		return result, errInvalid
	}
	var flow map[string]json.RawMessage
	if json.Unmarshal(fields["flow"], &flow) != nil || required(flow, "action", "context") != nil {
		return result, errInvalid
	}
	var action string
	if json.Unmarshal(flow["action"], &action) != nil {
		return result, errInvalid
	}
	allowed := map[string]bool{"action": true, "context": true}
	switch action {
	case "prepare":
		for _, key := range []string{"plan", "authFlow", "purpose"} {
			allowed[key] = true
		}
		if required(flow, "plan", "authFlow", "purpose") != nil {
			return result, errInvalid
		}
	case "generate", "capture", "decide", "cancel":
		allowed["operation"] = true
		allowed["grantId"] = true
		if required(flow, "operation", "grantId") != nil || requireObject(flow["operation"], "operationId", "planDigest") != nil {
			return result, errInvalid
		}
		if action == "capture" {
			allowed["values"] = true
			if required(flow, "values") != nil {
				return result, errInvalid
			}
		}
		if action == "decide" {
			allowed["decision"] = true
			allowed["outcome"] = true
			if required(flow, "decision", "outcome") != nil {
				return result, errInvalid
			}
		}
	default:
		return result, errInvalid
	}
	for key := range flow {
		if !allowed[key] {
			return result, errInvalid
		}
	}
	if requireObject(flow["context"], "tabId", "frameId", "registeredNonce", "navigationEpoch", "topOrigin", "frameOrigin", "privateContext") != nil || requireNullable(flow["context"], "documentId") != nil {
		return result, errInvalid
	}
	if action == "prepare" {
		// Reuse the complete strict plan/context decoder through a value-free legacy
		// approval envelope, then apply the additional explicit flow constraints.
		probe, _ := json.Marshal(map[string]any{"version": Version, "type": "native-approve", "requestId": "flow-schema", "itemId": "018f2e42-ffff-7bbb-8ccc-0123456789ab", "context": flow["context"], "plan": flow["plan"]})
		if _, err := DecodeRequest(probe); err != nil {
			return result, errInvalid
		}
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&result) != nil || validateRequest(result, false) != nil {
		return Request{}, errInvalid
	}
	return result, nil
}

func (s *Session) handleFlow(ctx context.Context, request Request) Response {
	reject := func(code string) Response {
		return Response{Version: Version, Type: "native-error", RequestID: request.RequestID, Code: code}
	}
	if s.broker.config.Flows == nil {
		return reject("unsupported-operation")
	}
	command := *request.Flow
	if command.Action == "prepare" {
		return s.prepareFlow(ctx, request.RequestID, command)
	}
	b := s.broker
	b.refresh(ctx)
	b.mu.Lock()
	op := s.flowOperations[command.Operation.OperationID]
	if op == nil || op.token != command.GrantID {
		b.mu.Unlock()
		return reject("replayed")
	}
	if op.plan.OperationIdentity != *command.Operation || !sameContext(op.binding.Context, *command.Context) {
		op.state = "cancelled"
		op.cancel()
		b.mu.Unlock()
		return reject("stale-context")
	}
	if b.locked || s.closed || op.epoch != b.epoch || op.ctx.Err() != nil || !b.config.Now().Before(op.deadline) {
		b.mu.Unlock()
		return reject("locked-or-expired")
	}
	if command.Action == "cancel" {
		op.state = "cancelled"
		op.cancel()
		b.mu.Unlock()
		return Response{Version: Version, Type: "native-flow-cancelled", RequestID: request.RequestID}
	}
	previous := op.state
	switch command.Action {
	case "generate":
		if op.state != "approved" || op.purpose != "generate" {
			b.mu.Unlock()
			return reject("replayed")
		}
		op.state = "generating"
	case "capture":
		if !((op.state == "approved" && op.purpose == "capture") || op.state == "generated") {
			b.mu.Unlock()
			return reject("replayed")
		}
		op.state = "capturing"
	case "decide":
		if op.state != "captured" && !(command.Decision == "discard" && op.state == "generated") {
			b.mu.Unlock()
			return reject("invalid-flow-state")
		}
		op.state = "deciding"
	}
	b.mu.Unlock()
	callCtx, stopCall := flowCallContext(ctx, op.ctx)
	defer stopCall()
	fail := func(code string) Response {
		b.mu.Lock()
		op.state = "cancelled"
		op.cancel()
		b.mu.Unlock()
		return reject(code)
	}
	service := s.pendingService(op)
	result := Response{Version: Version, RequestID: request.RequestID}
	switch command.Action {
	case "generate":
		metadata, value, err := service.Generate(callCtx, op.binding, op.authFlow, GenerationConstraints{})
		if err != nil {
			return fail("generation-unavailable")
		}
		defer func() { value = "" }()
		sources := []string{}
		seen := map[string]bool{}
		for _, assignment := range op.plan.Assignments {
			if assignment.Source != "generated-password" && !seen[assignment.Source] {
				sources = append(sources, assignment.Source)
				seen[assignment.Source] = true
			}
		}
		values := map[string]string{}
		if len(sources) > 0 {
			values, err = b.backend.Extract(callCtx, op.binding.ItemID, sources)
			if err != nil {
				return fail("unavailable")
			}
		}
		defer clear(values)
		if err = s.flowAuthorized(callCtx, op, op.binding); err != nil {
			return fail("stale-context")
		}
		payload := map[string]string{}
		for _, assignment := range op.plan.Assignments {
			selected := value
			if assignment.Source != "generated-password" {
				selected = values[assignment.Source]
			}
			if !validPendingValue(selected) {
				clear(payload)
				return fail("unavailable")
			}
			payload[assignment.Handle] = selected
		}
		b.mu.Lock()
		if !s.flowLiveLocked(op) || callCtx.Err() != nil {
			b.mu.Unlock()
			clear(payload)
			return fail("stale-context")
		}
		op.pending = metadata
		op.state = "generated"
		op.grant.ExpiresAt = b.config.Now().Add(b.config.GrantLifetime).UnixMilli()
		grant := op.grant
		b.mu.Unlock()
		result.Type = "native-flow-generated"
		result.Grant = &grant
		result.Values = payload
		result.Flow = &FlowReply{AuthFlow: op.authFlow, State: "pending", PendingID: metadata.ID, ExpiresAt: metadata.ExpiresAt}
	case "capture":
		defer clear(command.Values)
		roles := map[string]string{}
		defer clear(roles)
		if len(command.Values) != len(op.plan.Assignments) {
			return fail("invalid-capture-targets")
		}
		confirmation := false
		for _, assignment := range op.plan.Assignments {
			value, ok := command.Values[assignment.Handle]
			if !ok || !validPendingValue(value) {
				return fail("invalid-capture-targets")
			}
			if _, duplicate := roles[assignment.Role]; duplicate {
				return fail("invalid-capture-targets")
			}
			roles[assignment.Role] = value
			if assignment.Role == "confirm-new-password" {
				confirmation = true
			}
		}
		var metadata PendingMetadata
		var err error
		if previous == "generated" {
			metadata, err = service.CaptureGenerated(callCtx, op.pending.ID, op.binding, roles, confirmation)
		} else {
			metadata, err = service.Capture(callCtx, op.binding, op.authFlow, roles, confirmation)
		}
		if err != nil {
			return fail("capture-rejected")
		}
		b.mu.Lock()
		if !s.flowLiveLocked(op) || callCtx.Err() != nil {
			b.mu.Unlock()
			return fail("stale-context")
		}
		op.pending = metadata
		op.state = "captured"
		b.mu.Unlock()
		result.Type = "native-flow-captured"
		result.Flow = &FlowReply{AuthFlow: op.authFlow, State: "pending", PendingID: metadata.ID, ExpiresAt: metadata.ExpiresAt}
	case "decide":
		if err := service.Decide(callCtx, op.pending.ID, op.binding, command.Decision, command.Outcome); err != nil {
			return fail("save-rejected-or-unknown")
		}
		metadata, err := b.config.Flows.Store.Get(op.pending.ID)
		if err != nil {
			return fail("save-state-unavailable")
		}
		metadata.Password = ""
		metadata.Username = ""
		b.mu.Lock()
		op.state = metadata.State
		op.cancel()
		b.mu.Unlock()
		result.Type = "native-flow-decided"
		result.Flow = &FlowReply{AuthFlow: op.authFlow, State: metadata.State, PendingID: metadata.ID, ExpiresAt: metadata.ExpiresAt}
	}
	return result
}

func (s *Session) prepareFlow(ctx context.Context, requestID string, command FlowCommand) Response {
	b := s.broker
	b.refresh(ctx)
	reject := func(code string) Response {
		return Response{Version: Version, Type: "native-error", RequestID: requestID, Code: code}
	}
	b.mu.Lock()
	plan := *command.Plan
	if s.closed || b.desktopLocked || (b.locked && b.config.FirstRequestUI == nil) {
		b.mu.Unlock()
		return reject("locked")
	}
	if s.flowOperations[plan.OperationID] != nil || s.operations[plan.OperationID] != nil {
		b.mu.Unlock()
		return reject("replayed")
	}
	if len(s.flowOperations)+len(s.operations) >= 256 {
		b.mu.Unlock()
		return reject("unavailable")
	}
	// A completed prepare request cannot retire a multi-message operation.
	// Session.Close, host lock and explicit cancel own its retained lifetime.
	opCtx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	plan.Assignments = append([]Assignment(nil), plan.Assignments...)
	op := &flowOperation{plan: plan, authFlow: command.AuthFlow, purpose: command.Purpose, state: "preparing", epoch: b.epoch, ctx: opCtx, cancel: cancel}
	s.flowOperations[plan.OperationID] = op
	b.mu.Unlock()
	callCtx, stopCall := flowCallContext(ctx, opCtx)
	defer stopCall()
	fail := func(code string) Response {
		b.mu.Lock()
		op.state = "cancelled"
		op.cancel()
		b.mu.Unlock()
		return reject(code)
	}
	approval, allowed, code := b.approveRequest(callCtx, s.principal, *command.Context, plan, command.AuthFlow, command.Purpose, "", func(ctx context.Context, items []Item) (Approval, error) {
		return b.config.Flows.Approver.ApproveFlow(ctx, s.principal, *command.Context, plan, command.AuthFlow, command.Purpose, items)
	})
	if code != "" {
		return fail(code)
	}
	if !approval.AllowOnce || (command.Context.FrameOrigin != command.Context.TopOrigin && !approval.AllowEmbedding) {
		return fail("denied")
	}
	var selected *Item
	for _, item := range allowed {
		if item.ID == approval.ItemID {
			copy := item
			selected = &copy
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
	if b.locked || s.closed || op.epoch != b.epoch || op.state != "preparing" || callCtx.Err() != nil {
		b.mu.Unlock()
		return fail("stale-context")
	}
	op.binding = PendingBinding{Principal: s.principal, Context: *command.Context, Operation: plan.OperationIdentity, ItemID: selected.ID, ItemRevision: selected.Revision}
	op.token = hex.EncodeToString(token[:])
	op.deadline = b.config.Now().Add(b.config.Flows.OperationLifetime)
	op.state = "approved"
	op.grant = FillGrant{OperationIdentity: plan.OperationIdentity, Binding: Binding{BrowserContext: *command.Context, GroupHandle: plan.GroupHandle, Revision: plan.Revision}, ItemID: selected.ID, ExpiresAt: b.config.Now().Add(b.config.GrantLifetime).UnixMilli(), State: "reserved"}
	grant := op.grant
	deadline := op.deadline.UnixMilli()
	b.mu.Unlock()
	return Response{Version: Version, Type: "native-flow-approved", RequestID: requestID, GrantID: op.token, Grant: &grant, Flow: &FlowReply{AuthFlow: op.authFlow, State: "approved", ExpiresAt: deadline}}
}

func flowCallContext(request, operation context.Context) (context.Context, func()) {
	ctx, cancel := context.WithCancel(request)
	stop := context.AfterFunc(operation, cancel)
	if operation.Err() != nil {
		cancel()
	}
	return ctx, func() { stop(); cancel() }
}

func (s *Session) flowLiveLocked(op *flowOperation) bool {
	b := s.broker
	return !b.locked && !s.closed && op.epoch == b.epoch && op.ctx.Err() == nil && op.state != "cancelled" && b.config.Now().Before(op.deadline)
}
func (s *Session) flowAuthorized(ctx context.Context, op *flowOperation, binding PendingBinding) error {
	b := s.broker
	b.refresh(ctx)
	b.mu.Lock()
	valid := s.flowLiveLocked(op) && samePendingBinding(op.binding, binding)
	b.mu.Unlock()
	if !valid || ctx.Err() != nil {
		return errors.New("flow-not-authorized")
	}
	items, err := b.backend.Matches(ctx, binding.Context.FrameOrigin)
	if err != nil {
		return errors.New("flow-not-authorized")
	}
	for _, item := range items {
		if item.ID == binding.ItemID && item.Revision == binding.ItemRevision && item.Origin == binding.Context.FrameOrigin {
			b.mu.Lock()
			valid = s.flowLiveLocked(op)
			b.mu.Unlock()
			if valid && ctx.Err() == nil {
				return nil
			}
			break
		}
	}
	return errors.New("flow-not-authorized")
}
func (s *Session) pendingService(op *flowOperation) *PendingService {
	config := s.broker.config.Flows
	return &PendingService{Store: config.Store, Generator: config.Generator, WordCount: config.WordCount, Lifetime: config.PendingLifetime,
		Authorize: func(ctx context.Context, binding PendingBinding, _ string) error {
			return s.flowAuthorized(ctx, op, binding)
		},
		Confirm: config.Confirmer.ConfirmPending,
		Write: func(ctx context.Context, write PendingWrite) error {
			if err := s.flowAuthorized(ctx, op, write.Binding); err != nil {
				return err
			}
			return config.Writer.WritePending(ctx, write)
		}}
}
