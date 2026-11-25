import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTRACT_VERSION } from './index.js';
import { parseBrokerRequest, parseBrokerResponse } from './broker.js';

test('native unlock is a host UI request and cannot carry browser PIN or approval', () => {
  const request = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-unlock' };
  assert.equal(parseBrokerRequest(request).type, 'native-unlock');
  assert.throws(() => parseBrokerRequest({ ...request, pin: 'synthetic' }));
  assert.throws(() => parseBrokerRequest({ ...request, approved: true }));
  assert.throws(() => parseBrokerRequest({ ...request, context: {} }));
});

test('native approval requires a concrete plan and host account choice', () => {
  const request = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-approve' };
  assert.throws(() => parseBrokerRequest(request));
  assert.throws(() => parseBrokerRequest({ ...request, itemId: 'browser-selected-item' }));
});

test('native responses reject extra values outside the release variant', () => {
  const response = { version: CONTRACT_VERSION, requestId: 'request-1', type: 'native-error', code: 'unavailable' };
  assert.deepEqual(parseBrokerResponse(response), response);
  assert.throws(() => parseBrokerResponse({ ...response, values: { field: 'synthetic' } }));
  assert.throws(() => parseBrokerResponse({ ...response, code: 'é'.repeat(40_000) }));
});
