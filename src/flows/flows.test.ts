import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTRACT_VERSION, type AuthFlow, type BrowserContext, type CaptureResult,
  type FieldObservation, type FieldRole, type FillPlan, type GroupAssessment,
  type PendingGeneration } from '../contracts/index.js';
import { buildFlowPlan, IdentifierContinuation, SelectedFlow, type CapturePort,
  type CaptureReceipt, type CaptureTarget, type FlowSelection } from './index.js';

const context: BrowserContext = { tabId: 1, frameId: 0, documentId: 'doc-one', registeredNonce: 'nonce-one',
  navigationEpoch: 1, topOrigin: 'https://example.test', frameOrigin: 'https://example.test', privateContext: false };
const identity = { operationId: 'operation-one', planDigest: 'digest-one' };
const now = (): number => 100;

function field(role: FieldRole, handle: string = role): FieldObservation {
  return { handle, rootHandle: 'root', groupHandle: 'group', revision: 1, nativeFormHandle: 'form',
    elementKind: 'input', inputType: role.includes('password') ? 'password' : 'text',
    autocomplete: { valid: true, section: null, detail: role, webauthn: false },
    featureIds: [], roleScores: { [role]: 100 }, semanticRole: role,
    editable: true, visibleAtCollection: true, emptyAtCollection: true, requiredByMarkup: false };
}

function group(flow: AuthFlow, roles: readonly FieldRole[]): GroupAssessment {
  return { groupHandle: 'group', revision: 1, fields: roles.map((role) => field(role)),
    hypotheses: [{ flow, score: 100 }], selectedFlow: flow, need: 'unknown', blockers: [], ruleState: 'heuristic', contextFlags: [] };
}

function selection(flow: AuthFlow = 'password-change'): FlowSelection {
  const roles: FieldRole[] = flow === 'password-change' ? ['current-password', 'new-password', 'confirm-new-password']
    : flow === 'registration' || flow === 'password-reset' ? ['new-password', 'confirm-new-password'] : ['username', 'current-password'];
  const operation = flow === 'password-change' ? 'change-password' : flow === 'registration' || flow === 'password-reset' ? 'generate-new-password' : 'login';
  const result = buildFlowPlan({ group: group(flow, roles), context, identity, operation });
  assert.ok(result.plan);
  return { context, plan: result.plan, flow, itemId: 'account-one', expiresAt: 500 };
}

function pending(selected = selection()): PendingGeneration {
  return { pendingId: 'pending-one', operation: identity, itemId: selected.itemId,
    origin: context.frameOrigin, createdAt: 100, expiresAt: 400, state: 'pending' };
}

type Target = { role: FieldRole; value: string; valid: boolean };
function portFor(selected = selection()): {
  port: CapturePort<Target>; targets: Map<string, Target>; reads: string[]; sends: CaptureResult[];
} {
  const targets = new Map(selected.plan.assignments.map((assignment) => [assignment.handle,
    { role: assignment.role, value: assignment.role === 'current-password' ? 'synthetic-old' : assignment.role === 'username' ? 'synthetic-user' : 'synthetic-new', valid: true }]));
  const reads: string[] = [];
  const sends: CaptureResult[] = [];
  const port: CapturePort<Target> = {
    context: () => context,
    isAuthorized: () => true,
    resolve: (handle) => targets.get(handle) ?? null,
    validate: (target, expected) => target.valid && target.role === expected.role,
    read: (target) => { reads.push(target.role); return target.value; },
    submit: async (_request, result, itemId) => {
      sends.push(structuredClone(result));
      return { operation: identity, itemId, pendingId: 'pending-one' };
    },
  };
  return { port, targets, reads, sends };
}

test('flow plans separate saved/current, generated/new and OTP sources', () => {
  const ordinary = selection('login').plan;
  assert.deepEqual(ordinary.assignments.map((item) => item.source), ['username', 'saved-password']);
  const change = selection().plan;
  assert.deepEqual(change.assignments.map((item) => item.source), ['saved-password', 'generated-password', 'generated-password']);
  for (const flow of ['registration', 'password-reset'] as const) {
    assert.equal(selection(flow).plan.assignments.some((item) => item.source === 'saved-password'), false);
  }
  const otp = buildFlowPlan({ group: group('otp-challenge', ['otp']), context, identity, operation: 'otp' });
  assert.deepEqual(otp.plan?.assignments, [{ handle: 'otp', role: 'otp', source: 'otp' }]);
  assert.equal(ordinary.submit, false);
});

test('flow plans reject contradictory groups, operation mismatch and duplicate handles', () => {
  const ambiguous = { ...group('login', ['username', 'current-password']), blockers: ['contradictory-flow'] };
  assert.equal(buildFlowPlan({ group: ambiguous, context, identity, operation: 'login' }).reason, 'contradictory-flow');
  assert.equal(buildFlowPlan({ group: group('password-reset', ['new-password']), context, identity, operation: 'login' }).plan, null);
  const invalid = { ...group('login', []), fields: [field('username', 'same'), field('current-password', 'same')] };
  assert.equal(buildFlowPlan({ group: invalid, context, identity, operation: 'login' }).reason, 'inconsistent-group');
});

test('segmented OTP plans preserve the selected component order for 4, 6 and 8 slots', () => {
  for (const length of [4, 6, 8]) {
    const fields = Array.from({ length }, (_, index) => field('otp-slot', `slot-${index}`));
    const otpGroup = { ...group('otp-challenge', []), fields };
    const result = buildFlowPlan({ group: otpGroup, context, identity, operation: 'otp' });
    assert.deepEqual(result.plan?.assignments.map((assignment) => assignment.handle), fields.map((item) => item.handle));
    assert.equal(result.plan?.assignments.every((assignment) => assignment.source === 'otp'), true);
  }
});

test('explicit identifier choice narrows username ambiguity without permitting duplicate current-password targets', () => {
  const fields = [field('username', 'account-one'), field('email-identifier', 'account-two'), field('current-password')];
  const ambiguous = { ...group('login', []), selectedFlow: 'ambiguous' as const, blockers: ['ambiguous-assignment'], fields };
  assert.equal(buildFlowPlan({ group: ambiguous, context, identity, operation: 'login' }).plan, null);
  assert.equal(buildFlowPlan({ group: ambiguous, context, identity, operation: 'login', selectedHandle: 'account-two' })
    .plan?.assignments.find((assignment) => assignment.source === 'username')?.handle, 'account-two');
  assert.equal(buildFlowPlan({ group: { ...ambiguous, fields: [...fields, field('current-password', 'other-password')] },
    context, identity, operation: 'login', selectedHandle: 'account-two' }).plan, null);
});

test('identifier-first continuation narrows item only and is consumed on same/new document transitions', () => {
  for (const next of [context, { ...context, documentId: 'doc-two', registeredNonce: 'nonce-two', navigationEpoch: 2 }]) {
    const continuation = new IdentifierContinuation(now);
    continuation.remember({ itemId: 'account-one', context, operation: identity, expiresAt: 500 });
    const input = { context: next, predecessor: context, flow: 'reauthentication' as const, itemId: 'account-one', accountMatches: null };
    assert.deepEqual(continuation.resume(input), { itemId: 'account-one', requiresAuthorization: true });
    assert.equal(continuation.resume(input), null);
  }
});

test('continuation rejects account, origin, port, private context, tab, lineage, flow and expiry changes', () => {
  const baseline = { context, predecessor: context, flow: 'login' as AuthFlow, itemId: 'account-one', accountMatches: true };
  const changes = [
    { itemId: 'account-two' }, { accountMatches: false }, { flow: 'registration' as AuthFlow },
    { context: { ...context, topOrigin: 'https://other.test' } },
    { context: { ...context, frameOrigin: 'https://example.test:444' } },
    { context: { ...context, privateContext: true } }, { context: { ...context, tabId: 2 } },
    { predecessor: { ...context, registeredNonce: 'forged' } },
  ];
  for (const change of changes) {
    const continuation = new IdentifierContinuation(now);
    continuation.remember({ itemId: 'account-one', context, operation: identity, expiresAt: 500 });
    assert.equal(continuation.resume({ ...baseline, ...change }), null);
  }
  let clock = 100;
  const continuation = new IdentifierContinuation(() => clock);
  continuation.remember({ itemId: 'account-one', context, operation: identity, expiresAt: 101 });
  clock = 101;
  assert.equal(continuation.resume(baseline), null);
});

test('generation waits for a matching host pending receipt and never stores a generated value', () => {
  const controller = new SelectedFlow(now);
  controller.select(selection());
  assert.deepEqual(controller.generationRequest({ minLength: 12 }), {
    version: CONTRACT_VERSION, type: 'generation-request', operation: identity, context,
    target: { groupHandle: 'group', revision: 1 }, constraints: { minLength: 12 },
  });
  assert.throws(() => controller.generatedPending({ ...pending(), itemId: 'account-two' }), /mismatch/);
  controller.generatedPending(pending());
  assert.equal(controller.state, 'generated-password-pending');
  controller.cancel();
  assert.equal(controller.state, 'discarded');
  assert.equal(JSON.stringify(controller).includes('synthetic'), false);
});

test('selected capture reads only authorized handles and transfers role-scoped values', async () => {
  const controller = new SelectedFlow(now);
  controller.select(selection());
  const { port, targets, reads, sends } = portFor();
  targets.set('unselected-otp', { role: 'otp', value: '012345', valid: true });
  targets.set('other-password', { role: 'current-password', value: 'do-not-read', valid: true });
  assert.deepEqual(await controller.capture(port), { status: 'candidate', pendingId: 'pending-one' });
  assert.deepEqual(reads, ['current-password', 'new-password', 'confirm-new-password']);
  assert.deepEqual(sends[0]?.captured, { 'current-password': 'synthetic-old', 'new-password': 'synthetic-new', 'confirm-new-password': 'synthetic-new' });
  assert.equal(controller.state, 'candidate-captured');
  assert.equal((await controller.capture(port)).status, 'discarded');
  assert.equal(sends.length, 1);
});

test('confirmation mismatch stops capture before the host receives any candidate', async () => {
  const controller = new SelectedFlow(now);
  controller.select(selection());
  const { port, targets, sends } = portFor();
  targets.get('confirm-new-password')!.value = 'different-synthetic-value';
  assert.deepEqual(await controller.capture(port), { status: 'discarded', reason: 'confirmation-mismatch' });
  assert.equal(sends.length, 0);
  assert.throws(() => controller.saveRequest('update'), /inactive-flow/);
});

test('stale, hidden or reclassified target stops all reads; mutation during read stops transfer', async () => {
  for (const reason of ['invalid-target', 'missing-target', 'context-change', 'approval-revoked', 'during-read']) {
    const controller = new SelectedFlow(now);
    controller.select(selection());
    const { port, targets, reads, sends } = portFor();
    if (reason === 'invalid-target') targets.get('new-password')!.valid = false;
    if (reason === 'missing-target') targets.delete('new-password');
    if (reason === 'context-change') port.context = () => ({ ...context, registeredNonce: 'new-document' });
    if (reason === 'approval-revoked') port.isAuthorized = () => false;
    if (reason === 'during-read') {
      const originalRead = port.read;
      port.read = (target) => { const value = originalRead(target); targets.delete('new-password'); return value; };
    }
    assert.equal((await controller.capture(port)).status, 'discarded');
    assert.equal(reads.length, reason === 'during-read' ? 1 : 0);
    assert.equal(sends.length, 0);
  }
});

test('OTP, PIN, recovery and mixed-role capture plans never read values', async () => {
  for (const role of ['otp', 'otp-slot', 'pin', 'recovery-code', 'other'] as const) {
    const controller = new SelectedFlow(now);
    const selected = selection('login');
    const plan: FillPlan = { ...selected.plan, assignments: [{ handle: 'forbidden', role, source: 'saved-password' }] };
    controller.select({ ...selected, plan });
    const { port, reads, sends } = portFor({ ...selected, plan });
    assert.equal((await controller.capture(port)).status, 'discarded');
    assert.equal(reads.length, 0);
    assert.equal(sends.length, 0);
  }
});

test('capture clears its transfer object after sending; navigation during transfer does not accept receipt', async () => {
  const controller = new SelectedFlow(now);
  controller.select(selection());
  const { port } = portFor();
  let captured: Readonly<Record<string, string>> | undefined;
  port.submit = async (_request, result, itemId) => {
    captured = result.captured;
    port.context = () => ({ ...context, registeredNonce: 'new-document' });
    return { operation: identity, itemId, pendingId: 'pending-one' };
  };
  assert.equal((await controller.capture(port)).status, 'unknown');
  assert.deepEqual(Object.keys(captured ?? {}), []);
  assert.equal(controller.state, 'discarded');
});

test('concurrent capture and lock during host transfer cannot leave a saveable candidate', async () => {
  const controller = new SelectedFlow(now);
  controller.select(selection());
  const { port, reads } = portFor();
  let finish!: (receipt: CaptureReceipt) => void;
  port.submit = () => new Promise((resolve) => { finish = resolve; });
  const first = controller.capture(port);
  assert.equal((await controller.capture(port)).status, 'discarded');
  assert.equal(reads.length, 3);
  controller.cancel();
  finish({ operation: identity, itemId: 'account-one', pendingId: 'pending-one' });
  assert.equal((await first).status, 'unknown');
  assert.throws(() => controller.saveRequest('update'), /inactive-flow/);
});

test('host receipt must match operation and exact account identity', async () => {
  for (const receipt of [
    { operation: { ...identity, operationId: 'different' }, itemId: 'account-one', pendingId: 'pending-one' },
    { operation: identity, itemId: 'account-two', pendingId: 'pending-one' },
  ]) {
    const controller = new SelectedFlow(now);
    controller.select(selection());
    const { port } = portFor();
    port.submit = async () => receipt;
    assert.deepEqual(await controller.capture(port), { status: 'unknown', reason: 'capture-receipt-mismatch' });
    assert.throws(() => controller.saveRequest('update'), /no-pending-candidate/);
  }
});

test('failed host transfer reports unknown pending state and cannot request an update', async () => {
  const controller = new SelectedFlow(now);
  controller.select(selection());
  const { port } = portFor();
  port.submit = async () => { throw new Error('transport closed after send'); };
  assert.deepEqual(await controller.capture(port), { status: 'unknown', reason: 'capture-transfer-failed' });
  assert.equal(controller.state, 'outcome-unknown');
  assert.throws(() => controller.saveRequest('update'), /no-pending-candidate/);
});

test('save requires observed submission, explicit host confirmation and matching account receipt', async () => {
  const controller = new SelectedFlow(now);
  controller.select(selection());
  await controller.capture(portFor().port);
  assert.throws(() => controller.saveRequest('update'), /save-without-confirmable-outcome/);
  controller.submissionObserved();
  // Form disappearance produces uncertainty, not an automatic write.
  controller.observeOutcome('outcome-unknown');
  const request = controller.saveRequest('update');
  assert.equal(request.itemId, 'account-one');
  assert.equal(controller.state, 'save-or-update-confirmation');
  assert.throws(() => controller.decisionResolved({ operation: identity, pendingId: 'pending-one', itemId: 'account-two', action: 'update' }), /mismatch/);
  controller.decisionResolved({ operation: identity, pendingId: 'pending-one', itemId: 'account-one', action: 'update' });
  assert.equal(controller.state, 'committed');
});

test('failed login blocks update and decline requests discard instead', async () => {
  const controller = new SelectedFlow(now);
  const selected = selection('login');
  controller.select(selected);
  await controller.capture(portFor(selected).port);
  controller.submissionObserved();
  controller.observeOutcome('failure-observed');
  assert.throws(() => controller.observeOutcome('success-likely'), /failed-flow/);
  assert.throws(() => controller.saveRequest('update'), /save-without-confirmable-outcome/);
  const request = controller.saveRequest('discard');
  controller.decisionResolved({ operation: identity, itemId: request.itemId, pendingId: request.pendingId, action: 'discard' });
  assert.equal(controller.state, 'discarded');
});

test('new-account save and generated abandonment preserve host ownership', async () => {
  const controller = new SelectedFlow(now);
  const selected = selection('registration');
  controller.select(selected);
  controller.generatedPending(pending(selected));
  assert.throws(() => controller.submissionObserved(), /submission-without-validated-candidate/);
  await controller.capture(portFor(selected).port);
  controller.submissionObserved();
  controller.observeOutcome('success-likely');
  assert.throws(() => controller.saveRequest('update'), /registration-requires-save/);
  assert.equal(controller.saveRequest('save').action, 'save');
  controller.cancel();
  assert.equal(controller.state, 'discarded');
  // Cancellation clears only this controller, never host pending storage.
  assert.equal(pending(selected).state, 'pending');
});

test('selected capture may validate generated fields before submission; expired selection stops reads', async () => {
  let clock = 100;
  const controller = new SelectedFlow(() => clock);
  controller.select(selection());
  controller.generatedPending(pending());
  assert.equal((await controller.capture(portFor().port)).status, 'candidate');
  const expired = new SelectedFlow(() => clock);
  expired.select(selection());
  clock = 500;
  const { port, reads } = portFor();
  assert.equal((await expired.capture(port)).status, 'discarded');
  assert.equal(reads.length, 0);
});
