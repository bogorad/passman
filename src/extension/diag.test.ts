import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTRACT_VERSION, type GroupAssessment } from '../contracts/index.js';
import { DiagLimiter, DIAG_PER_MINUTE, parseBrokerRequest, parseBrokerResponse, parseDiagBody, parseDiagEvent } from '../contracts/broker.js';
import { detectionBody, diagnosing, invalidationBody, workerEvent } from './diag.js';
import { explain, explainOutcome, parseStatus } from './protocol.js';

const context = {
  tabId: 1, frameId: 0, documentId: 'doc-1', registeredNonce: 'nonce-1', navigationEpoch: 1,
  topOrigin: 'https://top.example.invalid', frameOrigin: 'https://frame.example.invalid', privateContext: false,
};
const on = { available: true, diagnostics: true as const };
const fill = { kind: 'fill', status: 'partial', reason: 'changed-group', phase: 'commit', roles: ['username'], targets: 2 };

test('the extension sends nothing when diagnostics are off', () => {
  const limiter = new DiagLimiter();
  for (const state of [{ available: true }, { available: true, diagnostics: false }, { available: false, diagnostics: true }]) {
    assert.equal(workerEvent({ state, incognitoContext: false, context, body: fill, limiter, now: 1 }), null);
  }
  assert.equal(diagnosing({ available: true }, true), false);
  assert.equal(diagnosing(on, false), false, 'no registered document');
  assert.equal(diagnosing(on, true), true);
  assert.equal(parseStatus({ available: true, locked: false, expiresAt: null, code: 'unlocked' }).diagnostics, undefined);
  assert.equal(parseStatus({ available: true, locked: false, expiresAt: null, code: 'unlocked', diagnostics: true }).diagnostics, true);
  assert.throws(() => parseStatus({ available: true, locked: false, expiresAt: null, code: 'unlocked', diagnostics: 'yes' }));
});

test('private windows send nothing, even with diagnostics on', () => {
  const limiter = new DiagLimiter();
  assert.equal(workerEvent({ state: on, incognitoContext: false, context: { ...context, privateContext: true }, body: fill, limiter, now: 1 }), null);
  assert.equal(workerEvent({ state: on, incognitoContext: true, context, body: fill, limiter, now: 1 }), null);
});

test('with diagnostics on the event has the two origins and the allowed fields only', () => {
  const event = workerEvent({ state: on, incognitoContext: false, context, body: fill, limiter: new DiagLimiter(), now: 1 });
  assert.deepEqual(event, { ...fill, origin: 'https://frame.example.invalid', top: 'https://top.example.invalid' });
  const request = parseBrokerRequest({ version: CONTRACT_VERSION, requestId: 'r', type: 'native-diag', diag: event });
  assert.equal(request.type, 'native-diag');
  assert.deepEqual(Object.keys(event!).sort(), ['kind', 'origin', 'phase', 'reason', 'roles', 'status', 'targets', 'top']);
});

test('a body with free text, a value, a path or an unknown field is dropped', () => {
  const limiter = new DiagLimiter();
  const bad: unknown[] = [
    { ...fill, reason: 'The form changed' },
    { ...fill, phase: 'while filling' },
    { ...fill, roles: ['field-handle-3f'] },
    { ...fill, value: 'hunter2' },
    { ...fill, url: 'https://frame.example.invalid/login' },
    { ...fill, targets: 99 },
    { kind: 'detect', flow: 'Sign in', groups: 1, fields: [] },
    { kind: 'detect', flow: 'login', groups: 1, fields: [{ index: 1, type: 'text', role: 'username', features: ['Phone number'] }] },
    { kind: 'detect', flow: 'login', groups: 1, fields: [{ index: 1, type: 'text', role: 'username', features: [], label: 'Phone' }] },
    { kind: 'detect', flow: 'login', groups: 1, fields: [{ index: 1, type: 'text', role: 'free text', features: [] }] },
    { kind: 'invalidate', why: 'mutation', pending: true, mutation: { type: 'attributes', tag: 'INPUT', attribute: null, added: 0, removed: 0, relevant: true } },
    { kind: 'invalidate', why: 'mutation', pending: true, mutation: { type: 'attributes', tag: 'input', attribute: 'value=1', added: 0, removed: 0, relevant: true } },
    { kind: 'invalidate', why: 'mutation', pending: true, mutation: { type: 'text', tag: 'input', attribute: null, added: 0, removed: 0, relevant: true } },
    { kind: 'other' },
  ];
  for (const body of bad) assert.equal(workerEvent({ state: on, incognitoContext: false, context, body, limiter, now: 1 }), null, JSON.stringify(body));
});

test('the worker limits reports to fewer than the host allows', () => {
  const limiter = new DiagLimiter();
  let sent = 0;
  for (let i = 0; i < 40; i++) if (workerEvent({ state: on, incognitoContext: false, context, body: fill, limiter, now: 1000 + i })) sent++;
  assert.equal(sent, DIAG_PER_MINUTE - 2);
  assert.ok(sent < DIAG_PER_MINUTE);
  assert.ok(workerEvent({ state: on, incognitoContext: false, context, body: fill, limiter, now: 62_000 }), 'the window slides');
});

const field = (over: Record<string, unknown>) => ({ semanticRole: null, featureIds: [], inputType: 'text', elementKind: 'input', ...over });
const group = (fields: unknown[], flow = 'login') => ({ selectedFlow: flow, fields }) as unknown as GroupAssessment;

test('detection summary: type, role and evidence codes. No label, name, id or value', () => {
  const selected = group([
    field({ semanticRole: 'username', featureIds: ['identifier-compound-username', 'row-label', 'Has Space', 'x'.repeat(60)] }),
    field({ semanticRole: 'current-password', inputType: 'password', featureIds: [] }),
    field({ inputType: null, elementKind: 'textarea' }),
  ]);
  const body = detectionBody([selected, group([], 'non-authentication')], selected);
  assert.deepEqual(body, { kind: 'detect', flow: 'login', groups: 2, fields: [
    { index: 1, type: 'text', role: 'username', features: ['identifier-compound-username', 'row-label'] },
    { index: 2, type: 'password', role: 'current-password', features: [] },
    { index: 3, type: 'textarea', role: null, features: [] },
  ] });
  parseDiagBody(body);
  assert.deepEqual(detectionBody([], undefined), { kind: 'detect', flow: 'none', groups: 0, fields: [] });
});

test('invalidation report: mutation type, tag, attribute and counts only', () => {
  const body = invalidationBody('mutation', { type: 'attributes', tag: 'input', attribute: 'type', added: 0, removed: 0, relevant: true });
  assert.deepEqual(body, { kind: 'invalidate', why: 'mutation', pending: true, mutation: { type: 'attributes', tag: 'input', attribute: 'type', added: 0, removed: 0, relevant: true } });
  const odd = invalidationBody('ignored', { type: 'childList', tag: 'my:widget', attribute: 'data-x=1', added: 3, removed: 1_000_000, relevant: false });
  assert.deepEqual(odd.kind === 'invalidate' ? odd.mutation : null, { type: 'childList', tag: 'unknown', attribute: null, added: 3, removed: 100_000, relevant: false });
  assert.deepEqual(invalidationBody('route'), { kind: 'invalidate', why: 'route', pending: true, mutation: null });
  assert.equal((invalidationBody('The page changed') as { why: string }).why, 'other');
});

test('the origins come from the registered document, never from the body', () => {
  const event = workerEvent({ state: on, incognitoContext: false, context, body: { ...fill, origin: 'https://evil.example.invalid', top: 'https://evil.example.invalid' }, limiter: new DiagLimiter(), now: 1 });
  assert.equal(event?.origin, 'https://frame.example.invalid');
  assert.equal(event?.top, 'https://top.example.invalid');
});

test('the full event needs two exact origins', () => {
  assert.throws(() => parseDiagEvent({ ...fill, origin: 'https://frame.example.invalid' }));
  assert.throws(() => parseDiagEvent({ ...fill, origin: 'https://frame.example.invalid/', top: 'https://top.example.invalid' }));
  assert.throws(() => parseDiagEvent({ ...fill, origin: 'null', top: 'https://top.example.invalid' }));
});

test('native status carries the diagnostics flag, and the answer to a report is plain', () => {
  const lock = { version: CONTRACT_VERSION, type: 'lock-state', locked: false, expiresAt: null };
  assert.equal((parseBrokerResponse({ version: CONTRACT_VERSION, requestId: 'r', type: 'native-status', lock, diagnostics: true }) as { diagnostics: boolean }).diagnostics, true);
  assert.throws(() => parseBrokerResponse({ version: CONTRACT_VERSION, requestId: 'r', type: 'native-status', lock }));
  assert.throws(() => parseBrokerResponse({ version: CONTRACT_VERSION, requestId: 'r', type: 'native-status', lock, diagnostics: 1 }));
  assert.equal(parseBrokerResponse({ version: CONTRACT_VERSION, requestId: 'r', type: 'native-diagnosed' }).type, 'native-diagnosed');
});

test('a partial fill names its reason code in the toast and the popup', () => {
  assert.equal(explain('partial', 'changed-group'), 'Only part of the form was filled (changed-group). Check it before continuing.');
  assert.equal(explainOutcome({ status: 'partial', completedHandles: ['h'], reason: 'changed-group' }), 'Only part of the form was filled (changed-group). Check it before continuing.');
  assert.equal(explain('partial'), 'Only part of the form was filled. Check it before continuing.');
  assert.equal(explain('partial', 'Not a code!'), 'Only part of the form was filled (unknown). Check it before continuing.');
  assert.equal(explainOutcome({ status: 'filled', completedHandles: ['h'] }), 'The selected fields were filled. The form was not submitted.');
  assert.equal(explainOutcome({ status: 'abstained', reason: 'nonempty-field' }), 'An existing field value was kept.');
});
