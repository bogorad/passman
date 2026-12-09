import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTRACT_VERSION, type BrowserContext, type FillPlan } from '../contracts/index.js';
import { parseFlowRequest, parseFlowResponse } from '../contracts/flow-wire.js';

const context: BrowserContext = { tabId: 1, frameId: 0, documentId: 'document', registeredNonce: 'nonce', navigationEpoch: 1,
  topOrigin: 'https://example.test', frameOrigin: 'https://example.test', privateContext: false };
const { tabId: _tabId, frameId: _frameId, ...document } = context;
const plan: FillPlan = { operationId: 'operation', planDigest: 'digest', groupHandle: 'group', revision: 1, document,
  operation: 'generate-new-password', assignments: [{ handle: 'new', role: 'new-password', source: 'generated-password' },
    { handle: 'confirmation', role: 'confirm-new-password', source: 'generated-password' }], overwrite: 'empty-only', submit: false };
const header = { version: CONTRACT_VERSION, requestId: 'request' };
const prepare = { ...header, type: 'native-flow', flow: { action: 'prepare', context, plan, authFlow: 'registration', purpose: 'generate' } };
const bound = { context, operation: { operationId: plan.operationId, planDigest: plan.planDigest }, grantId: 'host-grant' };

test('flow preparation carries an explicit compatible flow and exact document', () => {
  assert.deepEqual(parseFlowRequest(prepare), prepare);
  for (const flow of [{ ...prepare.flow, authFlow: 'login' }, { ...prepare.flow, purpose: 'unknown' },
    { ...prepare.flow, context: { ...context, privateContext: true } }, { ...prepare.flow, context: { ...context, documentId: 'other' } },
    { ...prepare.flow, plan: { ...plan, assignments: [...plan.assignments, plan.assignments[0]] } }]) {
    assert.throws(() => parseFlowRequest({ ...prepare, flow }));
  }
});

test('flow requests cannot name their own host account, pending state, policy or writer', () => {
  for (const [field, value] of Object.entries({ itemId: 'chosen', pendingId: 'chosen', principal: {}, wordCount: 3, writer: 'command', path: '/tmp/state' })) {
    assert.throws(() => parseFlowRequest({ ...prepare, flow: { ...prepare.flow, [field]: value } }));
    assert.throws(() => parseFlowRequest({ ...prepare, [field]: value }));
  }
});

test('capture preserves credential whitespace and bounds UTF-8 bytes and handle count', () => {
  const request = { ...header, type: 'native-flow', flow: { ...bound, action: 'capture', values: { new: '\n Synthetic value \n' } } };
  const parsed = parseFlowRequest(request);
  assert.equal(parsed.flow.action, 'capture');
  if (parsed.flow.action === 'capture') assert.equal(parsed.flow.values.new, '\n Synthetic value \n');
  for (const values of [{}, { new: '' }, { new: 'é'.repeat(2049) }, { a: 'a', b: 'b', c: 'c', d: 'd', e: 'e' }]) {
    assert.throws(() => parseFlowRequest({ ...request, flow: { ...request.flow, values } }));
  }
});

test('each bound action rejects sibling fields and requires exact operation and token', () => {
  const generate = { ...header, type: 'native-flow', flow: { ...bound, action: 'generate' } };
  assert.deepEqual(parseFlowRequest(generate), generate);
  assert.throws(() => parseFlowRequest({ ...generate, flow: { ...generate.flow, values: { new: 'synthetic' } } }));
  assert.throws(() => parseFlowRequest({ ...generate, flow: { ...generate.flow, grantId: '' } }));
  assert.throws(() => parseFlowRequest({ ...generate, flow: { ...generate.flow, operation: { operationId: 'operation' } } }));
  const decide = { ...header, type: 'native-flow', flow: { ...bound, action: 'decide', decision: 'save', outcome: 'outcome-unknown' } };
  assert.deepEqual(parseFlowRequest(decide), decide);
  assert.throws(() => parseFlowRequest({ ...decide, flow: { ...decide.flow, outcome: 'form-disappeared-means-success' } }));
});

test('flow receipt variants cannot leak values or imply unconfirmed completion', () => {
  const pending = { authFlow: 'registration', state: 'pending', pendingId: 'host-pending', expiresAt: 1000 };
  const captured = { ...header, type: 'native-flow-captured', flow: pending };
  assert.deepEqual(parseFlowResponse(captured), captured);
  assert.throws(() => parseFlowResponse({ ...captured, values: { new: 'synthetic' } }));
  assert.throws(() => parseFlowResponse({ ...captured, flow: { ...pending, pendingId: undefined } }));
  assert.throws(() => parseFlowResponse({ ...captured, flow: { ...pending, state: 'committed' } }));
  assert.throws(() => parseFlowResponse({ ...captured, type: 'native-flow-decided' }));
  const committed = { ...captured, type: 'native-flow-decided', flow: { ...pending, state: 'committed' } };
  assert.deepEqual(parseFlowResponse(committed), committed);
});

test('generated response alone carries values with a reserved grant and pending receipt', () => {
  const grant = { operationId: plan.operationId, planDigest: plan.planDigest, binding: { ...context, groupHandle: 'group', revision: 1 },
    itemId: 'host-account', expiresAt: 500, state: 'reserved' };
  const generated = { ...header, type: 'native-flow-generated', grant, values: { new: 'Synthetic0-Fixture-Words', confirmation: 'Synthetic0-Fixture-Words' },
    flow: { authFlow: 'registration', state: 'pending', pendingId: 'host-pending', expiresAt: 1000 } };
  assert.equal(parseFlowResponse(generated).type, 'native-flow-generated');
  assert.throws(() => parseFlowResponse({ ...generated, flow: { ...generated.flow, state: 'approved' } }));
  assert.throws(() => parseFlowResponse({ ...generated, grantId: 'unexpected' }));
});
