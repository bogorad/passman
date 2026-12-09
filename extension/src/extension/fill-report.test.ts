import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTRACT_VERSION } from '../contracts/index.js';
import { parseBrokerRequest } from '../contracts/broker.js';
import { fillReport, reportFill, shouldReportFailure } from './protocol.js';

test('a filled outcome is reported with its written handles', async () => {
  const sent: unknown[] = [];
  await reportFill(async (body) => { sent.push(body); }, 'grant-1', { status: 'filled', completedHandles: ['user', 'pass'] });
  assert.deepEqual(sent, [{ type: 'native-filled', grantId: 'grant-1', status: 'filled', completedHandles: ['user', 'pass'] }]);
});

test('a partial outcome is reported with the handles written so far', () => {
  assert.deepEqual(fillReport('g', { status: 'partial', completedHandles: ['pass'], reason: 'stale-document' }),
    { type: 'native-filled', grantId: 'g', status: 'partial', completedHandles: ['pass'] });
});

test('cancelled and abstained outcomes are reported with no handles and no reason', () => {
  assert.deepEqual(fillReport('g', { status: 'cancelled', reason: 'grant-revoked' }), { type: 'native-filled', grantId: 'g', status: 'cancelled', completedHandles: [] });
  assert.deepEqual(fillReport('g', { status: 'abstained', reason: 'x' }), { type: 'native-filled', grantId: 'g', status: 'abstained', completedHandles: [] });
});

test('every report passes the strict native request parser and holds nothing else', () => {
  for (const outcome of [
    { status: 'filled', completedHandles: ['a'] },
    { status: 'partial', completedHandles: ['a'], reason: 'r' },
    { status: 'cancelled', reason: 'r' },
    { status: 'abstained', reason: 'r' },
  ] as const) {
    const request = parseBrokerRequest({ version: CONTRACT_VERSION, requestId: 'r-1', ...fillReport('grant-1', outcome) });
    assert.deepEqual(Object.keys(request).sort(), ['completedHandles', 'grantId', 'requestId', 'status', 'type', 'version']);
  }
});

test('a failed report is swallowed: the fill result stays as it is', async () => {
  await assert.doesNotReject(reportFill(async () => { throw new Error('native-unavailable'); }, 'g', { status: 'filled', completedHandles: ['a'] }));
});

test('a failed fill after approval reports an abstained outcome for the same grant', async () => {
  const sent: unknown[] = [];
  await reportFill(async (body) => { sent.push(body); }, 'grant-approved', { status: 'abstained', reason: 'stale-document' });
  assert.deepEqual(sent, [{ type: 'native-filled', grantId: 'grant-approved', status: 'abstained', completedHandles: [] }]);
});

test('a failure is reported only after approval, before the commit, and once', () => {
  assert.equal(shouldReportFailure('grant-1', false, 'ready'), true);
  assert.equal(shouldReportFailure('grant-1', false, 'release'), true);
  assert.equal(shouldReportFailure('grant-1', false, 'commit'), false);
  assert.equal(shouldReportFailure('grant-1', true, 'ready'), false);
  assert.equal(shouldReportFailure(null, false, 'ready'), false);
});
