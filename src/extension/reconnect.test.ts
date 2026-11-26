import assert from 'node:assert/strict';
import test from 'node:test';
import { Reconnector, startKeepAlive } from './reconnect.js';

function harness() {
  const waits: number[] = [];
  const callbacks: (() => void)[] = [];
  let attempts = 0;
  const timers = { setTimeout: (fn: () => void, ms: number) => { waits.push(ms); callbacks.push(fn); return callbacks.length; }, clearTimeout: () => {} };
  const reconnector = new Reconnector(() => { attempts++; }, timers);
  const fire = () => callbacks.pop()!();
  return { waits, reconnector, fire, attempts: () => attempts, pending: () => callbacks.length };
}

test('backoff doubles from 1 s to a 60 s cap', () => {
  const h = harness();
  for (let i = 0; i < 9; i++) { h.reconnector.schedule(); h.fire(); }
  assert.deepEqual(h.waits, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  assert.equal(h.attempts(), 9);
});

test('success resets the backoff', () => {
  const h = harness();
  for (let i = 0; i < 3; i++) { h.reconnector.schedule(); h.fire(); }
  h.reconnector.success();
  h.reconnector.schedule();
  assert.deepEqual(h.waits, [1000, 2000, 4000, 1000]);
});

test('only one timer is pending', () => {
  const h = harness();
  h.reconnector.schedule(); h.reconnector.schedule(); h.reconnector.schedule();
  assert.equal(h.pending(), 1);
  assert.deepEqual(h.waits, [1000]);
  h.fire();
  h.reconnector.schedule();
  assert.deepEqual(h.waits, [1000, 2000]);
});

test('incognito instance does not auto-connect', () => {
  let connects = 0;
  assert.equal(startKeepAlive(true, () => { connects++; }), false);
  assert.equal(connects, 0);
  assert.equal(startKeepAlive(false, () => { connects++; }), true);
  assert.equal(connects, 1);
});
