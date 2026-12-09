import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTRACT_VERSION, MATCH_ERROR_CODES } from './index.js';
import { approveRequest, filledRequest, countRequest, countResponse, matchRequest, matchesResponse, parseBrokerRequest, parseBrokerResponse, parseNativeState, NO_TOTP_ERROR, REPROMPT_REQUIRED_ERROR } from './broker.js';

const context = {
  tabId: 1, frameId: 0, documentId: 'doc-1', registeredNonce: 'nonce-1', navigationEpoch: 1,
  topOrigin: 'https://example.invalid', frameOrigin: 'https://example.invalid', privateContext: false,
};
const frameUrl = 'https://example.invalid/login?next=%2Fhome';
const plan = {
  groupHandle: 'group-1', revision: 1, operationId: 'op-1', planDigest: 'digest-1',
  document: { documentId: 'doc-1', registeredNonce: 'nonce-1', navigationEpoch: 1, topOrigin: 'https://example.invalid', frameOrigin: 'https://example.invalid', privateContext: false },
  operation: 'login', assignments: [{ handle: 'field-1', role: 'current-password', source: 'saved-password' }], overwrite: 'empty-only', submit: false,
};

test('native unlock is a host UI request and cannot carry browser PIN or approval', () => {
  const request = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-unlock' };
  assert.equal(parseBrokerRequest(request).type, 'native-unlock');
  assert.throws(() => parseBrokerRequest({ ...request, pin: 'synthetic' }));
  assert.throws(() => parseBrokerRequest({ ...request, approved: true }));
  assert.throws(() => parseBrokerRequest({ ...request, context: {} }));
});

test('native approval requires a concrete plan, a context and the chosen item', () => {
  const request = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-approve' };
  assert.throws(() => parseBrokerRequest(request));
  assert.throws(() => parseBrokerRequest({ ...request, itemId: 'item-1' }));
  const full = approveRequest('request-1', context, plan as never, 'item-1', frameUrl);
  assert.equal(full.type === 'native-approve' && full.itemId, 'item-1');
  assert.throws(() => parseBrokerRequest({ ...request, context, plan, frameUrl }));
  for (const bad of ['', 'a\nb', 'a\rb', 'a\0b', 'x'.repeat(513), 7, null, '\ud800'])
    assert.throws(() => parseBrokerRequest({ ...request, context, plan, itemId: bad, frameUrl }));
  assert.throws(() => parseBrokerRequest({ ...request, context, plan, itemId: 'item-1', frameUrl, extra: 1 }));
});

test('itemId is forbidden on every other request type', () => {
  const base = { version: CONTRACT_VERSION, requestId: 'request-1' };
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-status', itemId: 'item-1' }));
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-match', context, frameUrl, itemId: 'item-1' }));
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-cancel', grantId: 'g', itemId: 'item-1' }));
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-release', context, frameUrl, operation: { operationId: 'o', planDigest: 'd' }, grantId: 'g', itemId: 'item-1' }));
});

test('native-match carries only version, type, requestId, context and the frame URL', () => {
  const request = matchRequest('request-1', context, frameUrl);
  assert.deepEqual(request, { version: CONTRACT_VERSION, type: 'native-match', requestId: 'request-1', context, frameUrl });
  const base = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-match' };
  assert.throws(() => parseBrokerRequest(base));
  assert.throws(() => parseBrokerRequest({ ...base, context, frameUrl, plan }));
  assert.throws(() => parseBrokerRequest({ ...base, context, frameUrl, grantId: 'g' }));
  assert.throws(() => parseBrokerRequest({ ...base, context, frameUrl, operation: { operationId: 'o', planDigest: 'd' } }));
});

test('native-matches validates every item strictly', () => {
  const ok = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-matches', items: [{ id: 'a', name: 'Work login', hasTotp: false }] };
  assert.deepEqual(parseBrokerResponse(ok), ok);
  assert.deepEqual(matchesResponse('request-1', []), { ...ok, items: [] });
  assert.throws(() => parseBrokerResponse({ ...ok, items: undefined }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: 'x' }));
  assert.throws(() => parseBrokerResponse({ ...ok, extra: 1 }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: 'a', name: 'n', hasTotp: false, password: 'p' }] }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: 'a', name: 'n' }] }), 'hasTotp is required');
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: 'a', name: 'n', hasTotp: 'yes' }] }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: '', name: 'n', hasTotp: false }] }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: 'a', name: 'bad\nname', hasTotp: false }] }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: 'a', name: 'x'.repeat(513), hasTotp: false }] }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: 'a', name: '界'.repeat(200), hasTotp: false }] }), 'limit is UTF-8 bytes');
  assert.equal(parseBrokerResponse({ ...ok, items: [{ id: 'a', name: 'x'.repeat(512), hasTotp: true }] }).type, 'native-matches');
  const many = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `id-${index}`, name: `name-${index}`, hasTotp: true }));
  assert.equal(parseBrokerResponse({ ...ok, items: many(64) }).type, 'native-matches');
  assert.throws(() => parseBrokerResponse({ ...ok, items: many(65) }));
});

test('items are forbidden on all other responses', () => {
  const items = [{ id: 'a', name: 'n' }];
  const base = { version: CONTRACT_VERSION, requestId: 'request-1' };
  assert.throws(() => parseBrokerResponse({ ...base, type: 'native-error', code: 'vault-locked', items }));
  assert.throws(() => parseBrokerResponse({ ...base, type: 'native-cancelled', items }));
  assert.throws(() => parseBrokerResponse({ ...base, type: 'native-status', lock: { version: CONTRACT_VERSION, type: 'lock-state', locked: false, expiresAt: null }, items }));
});

test('the new native-error codes are accepted', () => {
  for (const code of MATCH_ERROR_CODES) {
    const response = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-error', code };
    assert.deepEqual(parseBrokerResponse(response), response);
  }
  assert.deepEqual([...MATCH_ERROR_CODES], ['vault-locked', 'item-not-found', 'dux-unavailable']);
});

test('native responses reject extra values outside the release variant', () => {
  const response = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-error', code: 'unavailable' };
  assert.deepEqual(parseBrokerResponse(response), response);
  assert.throws(() => parseBrokerResponse({ ...response, values: { field: 'synthetic' } }));
  assert.throws(() => parseBrokerResponse({ ...response, code: 'é'.repeat(40_000) }));
});

test('native-count request carries only version, type, requestId, context and the frame URL', () => {
  const request = countRequest('request-1', context, frameUrl);
  assert.deepEqual(request, { version: CONTRACT_VERSION, type: 'native-count', requestId: 'request-1', context, frameUrl });
  const base = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-count' };
  assert.throws(() => parseBrokerRequest(base));
  assert.throws(() => parseBrokerRequest({ ...base, context, frameUrl, plan }));
  assert.throws(() => parseBrokerRequest({ ...base, context, frameUrl, itemId: 'item-1' }));
  assert.throws(() => parseBrokerRequest({ ...base, context, frameUrl, extra: 1 }));
});

test('native-count response is an integer from 0 to 10000 and nothing else', () => {
  const ok = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-count', count: 3 };
  assert.deepEqual(parseBrokerResponse(ok), ok);
  assert.deepEqual(countResponse('request-1', 3), ok);
  assert.equal(parseBrokerResponse({ ...ok, count: 0 }).type, 'native-count');
  assert.equal(parseBrokerResponse({ ...ok, count: 10_000 }).type, 'native-count');
  for (const bad of [-1, 10_001, 1.5, NaN, Infinity, '3', null, undefined, true])
    assert.throws(() => parseBrokerResponse({ ...ok, count: bad }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [] }));
  assert.throws(() => parseBrokerResponse({ ...ok, extra: 1 }));
});

test('count is forbidden on every other response type', () => {
  const base = { version: CONTRACT_VERSION, requestId: 'request-1' };
  assert.throws(() => parseBrokerResponse({ ...base, type: 'native-error', code: 'vault-locked', count: 1 }));
  assert.throws(() => parseBrokerResponse({ ...base, type: 'native-cancelled', count: 1 }));
  assert.throws(() => parseBrokerResponse({ ...base, type: 'native-matches', items: [], count: 1 }));
  assert.throws(() => parseBrokerResponse({ ...base, type: 'native-status', lock: { version: CONTRACT_VERSION, type: 'lock-state', locked: false, expiresAt: null }, count: 1 }));
  for (const code of ['vault-locked', 'unavailable', 'not-associated'])
    assert.equal(parseBrokerResponse({ ...base, type: 'native-error', code }).type, 'native-error');
});

test('the frame URL is required on match, count, approve and release, and nowhere else', () => {
  const base = { version: CONTRACT_VERSION, requestId: 'request-1' };
  const release = { ...base, type: 'native-release', context, operation: { operationId: 'o', planDigest: 'd' }, grantId: 'g' };
  assert.equal(parseBrokerRequest({ ...release, frameUrl }).type, 'native-release');
  assert.throws(() => parseBrokerRequest(release));
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-match', context }));
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-count', context }));
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-approve', context, plan, itemId: 'item-1' }));
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-status', frameUrl }));
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-cancel', grantId: 'g', frameUrl }));
});

test('the frame URL has no fragment, no user info and the origin of the context', () => {
  const ok = (url: unknown) => parseBrokerRequest({ version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-match', context, frameUrl: url });
  assert.equal(ok('https://example.invalid/').type, 'native-match');
  assert.equal(ok('https://example.invalid').type, 'native-match');
  for (const bad of ['', 7, null, 'https://example.invalid/#top', 'https://example.invalid/#', 'https://user@example.invalid/',
    'http://example.invalid/', 'https://other.invalid/', 'https://example.invalid:8443/', 'ftp://example.invalid/', 'https://example.invalid/a b',
    'https://example.invalid/\n', 'https://example.invalid/' + 'a'.repeat(2048)]) assert.throws(() => ok(bad));
});

test('native-filled carries only the grant, the status and the written handles', () => {
  const base = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-filled', grantId: 'g' };
  assert.deepEqual(parseBrokerRequest({ ...base, status: 'filled', completedHandles: ['a', 'b'] }), { ...base, status: 'filled', completedHandles: ['a', 'b'] });
  assert.deepEqual(filledRequest('request-1', 'g', 'partial', ['b']), { ...base, status: 'partial', completedHandles: ['b'] });
  assert.deepEqual(parseBrokerRequest({ ...base, status: 'cancelled', completedHandles: [] }), { ...base, status: 'cancelled', completedHandles: [] });
  assert.throws(() => parseBrokerRequest(base));
  assert.throws(() => parseBrokerRequest({ ...base, status: 'filled' }));
  assert.throws(() => parseBrokerRequest({ ...base, status: 'filled', completedHandles: [] }));
  assert.throws(() => parseBrokerRequest({ ...base, status: 'partial', completedHandles: [] }));
  assert.throws(() => parseBrokerRequest({ ...base, status: 'cancelled', completedHandles: ['a'] }));
  assert.throws(() => parseBrokerRequest({ ...base, status: 'done', completedHandles: ['a'] }));
  assert.throws(() => parseBrokerRequest({ ...base, status: 'filled', completedHandles: ['a', 'a'] }));
  assert.throws(() => parseBrokerRequest({ ...base, status: 'filled', completedHandles: [1] }));
  assert.throws(() => parseBrokerRequest({ ...base, status: 'filled', completedHandles: Array.from({ length: 33 }, (_, i) => `h${i}`) }));
  assert.throws(() => parseBrokerRequest({ ...base, status: 'filled', completedHandles: ['a'], code: '123456' }));
  assert.throws(() => parseBrokerRequest({ ...base, status: 'filled', completedHandles: ['a'], context, frameUrl }));
  assert.throws(() => parseBrokerRequest({ ...base, grantId: '', status: 'filled', completedHandles: ['a'] }));
  // The fields belong to native-filled only.
  assert.throws(() => parseBrokerRequest({ version: CONTRACT_VERSION, requestId: 'r', type: 'native-cancel', grantId: 'g', status: 'filled', completedHandles: ['a'] }));
});

test('the native-filled reply has no payload', () => {
  const ok = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-filled' };
  assert.deepEqual(parseBrokerResponse(ok), ok);
  assert.throws(() => parseBrokerResponse({ ...ok, code: '123456' }));
  assert.throws(() => parseBrokerResponse({ ...ok, values: { a: 'b' } }));
});

test('native-matches carries hasTotp as a boolean flag', () => {
  const ok = { version: CONTRACT_VERSION, requestId: 'r', type: 'native-matches', items: [{ id: 'a', name: 'n', hasTotp: true }] };
  assert.deepEqual(parseBrokerResponse(ok), ok);
});

test('the native-status reply carries the PIN state', () => {
  const lock = { version: CONTRACT_VERSION, type: 'lock-state', locked: false, expiresAt: null };
  for (const pin of ['needed', 'given']) {
    const response = { version: CONTRACT_VERSION, requestId: 'r', type: 'native-status', lock, pin };
    assert.deepEqual(parseBrokerResponse(response), response);
  }
  assert.throws(() => parseBrokerResponse({ version: CONTRACT_VERSION, requestId: 'r', type: 'native-status', lock, pin: 'maybe' }));
});

test('the no-totp code names a one-time code fill of an item without TOTP', () => {
  assert.equal(NO_TOTP_ERROR, 'no-totp');
  const response = { version: CONTRACT_VERSION, requestId: 'r', type: 'native-error', code: NO_TOTP_ERROR };
  assert.deepEqual(parseBrokerResponse(response), response);
});

test('the reprompt-required code names an item that asks for the master password again', () => {
  assert.equal(REPROMPT_REQUIRED_ERROR, 'reprompt-required');
  const response = { version: CONTRACT_VERSION, requestId: 'r', type: 'native-error', code: REPROMPT_REQUIRED_ERROR };
  assert.deepEqual(parseBrokerResponse(response), response);
});

test('native-state is a broker-initiated lock and PIN push', () => {
  assert.deepEqual(parseNativeState({ version: CONTRACT_VERSION, type: 'native-state', lock: { locked: true }, pin: 'needed' }), { version: CONTRACT_VERSION, type: 'native-state', lock: { locked: true }, pin: 'needed' });
  assert.deepEqual(parseNativeState({ version: CONTRACT_VERSION, type: 'native-state', lock: { locked: false }, pin: 'given' })?.pin, 'given');
  for (const bad of [
    null, 'x', [],
    { version: CONTRACT_VERSION, type: 'native-state', lock: { locked: true } },
    { version: CONTRACT_VERSION, type: 'native-state', lock: { locked: 'yes' }, pin: 'needed' },
    { version: CONTRACT_VERSION, type: 'native-state', lock: { locked: true, expiresAt: null }, pin: 'needed' },
    { version: CONTRACT_VERSION, type: 'native-state', lock: { locked: true }, pin: 'maybe' },
    { version: CONTRACT_VERSION, type: 'native-state', lock: { locked: true }, pin: 'needed', requestId: 'r' },
    { version: 'passsman/6', type: 'native-state', lock: { locked: true }, pin: 'needed' },
  ]) assert.equal(parseNativeState(bad), null);
});
