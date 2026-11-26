import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTRACT_VERSION, MATCH_ERROR_CODES } from './index.js';
import { approveRequest, matchRequest, matchesResponse, parseBrokerRequest, parseBrokerResponse } from './broker.js';

const context = {
  tabId: 1, frameId: 0, documentId: 'doc-1', registeredNonce: 'nonce-1', navigationEpoch: 1,
  topOrigin: 'https://example.invalid', frameOrigin: 'https://example.invalid', privateContext: false,
};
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
  const full = approveRequest('request-1', context, plan as never, 'item-1');
  assert.equal(full.type === 'native-approve' && full.itemId, 'item-1');
  assert.throws(() => parseBrokerRequest({ ...request, context, plan }));
  for (const bad of ['', 'a\nb', 'a\rb', 'a\0b', 'x'.repeat(513), 7, null, '\ud800'])
    assert.throws(() => parseBrokerRequest({ ...request, context, plan, itemId: bad }));
  assert.throws(() => parseBrokerRequest({ ...request, context, plan, itemId: 'item-1', extra: 1 }));
});

test('itemId is forbidden on every other request type', () => {
  const base = { version: CONTRACT_VERSION, requestId: 'request-1' };
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-status', itemId: 'item-1' }));
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-match', context, itemId: 'item-1' }));
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-cancel', grantId: 'g', itemId: 'item-1' }));
  assert.throws(() => parseBrokerRequest({ ...base, type: 'native-release', context, operation: { operationId: 'o', planDigest: 'd' }, grantId: 'g', itemId: 'item-1' }));
});

test('native-match carries only version, type, requestId and context', () => {
  const request = matchRequest('request-1', context);
  assert.deepEqual(request, { version: CONTRACT_VERSION, type: 'native-match', requestId: 'request-1', context });
  const base = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-match' };
  assert.throws(() => parseBrokerRequest(base));
  assert.throws(() => parseBrokerRequest({ ...base, context, plan }));
  assert.throws(() => parseBrokerRequest({ ...base, context, grantId: 'g' }));
  assert.throws(() => parseBrokerRequest({ ...base, context, operation: { operationId: 'o', planDigest: 'd' } }));
});

test('native-matches validates every item strictly', () => {
  const ok = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-matches', items: [{ id: 'a', name: 'Work login' }] };
  assert.deepEqual(parseBrokerResponse(ok), ok);
  assert.deepEqual(matchesResponse('request-1', []), { ...ok, items: [] });
  assert.throws(() => parseBrokerResponse({ ...ok, items: undefined }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: 'x' }));
  assert.throws(() => parseBrokerResponse({ ...ok, extra: 1 }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: 'a', name: 'n', password: 'p' }] }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: 'a' }] }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: '', name: 'n' }] }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: 'a', name: 'bad\nname' }] }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: 'a', name: 'x'.repeat(513) }] }));
  assert.throws(() => parseBrokerResponse({ ...ok, items: [{ id: 'a', name: '界'.repeat(200) }] }), 'limit is UTF-8 bytes');
  assert.equal(parseBrokerResponse({ ...ok, items: [{ id: 'a', name: 'x'.repeat(512) }] }).type, 'native-matches');
  const many = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `id-${index}`, name: `name-${index}` }));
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
