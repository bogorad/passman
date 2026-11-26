import assert from 'node:assert/strict';
import test from 'node:test';
import { BADGE_DEBOUNCE_MS, BADGE_LOCKED, BadgeScheduler, badgeText } from './badge.js';
import { EXTENSION_VERSION, UNAVAILABLE, buttonVisible, parseContentCount, parseCountReply, type Status } from './protocol.js';

test('badge text mapping', () => {
  assert.equal(badgeText({ count: 0 }), '');
  assert.equal(badgeText({ count: 1 }), '1');
  assert.equal(badgeText({ count: 99 }), '99');
  assert.equal(badgeText({ count: 100 }), '99+');
  assert.equal(badgeText({ count: 10_000 }), '99+');
  assert.equal(badgeText({ code: 'vault-locked' }), BADGE_LOCKED);
  assert.equal(BADGE_LOCKED, '!');
  assert.equal(badgeText({ code: 'native-unavailable' }), '');
  assert.equal(badgeText({ code: 'stale-document' }), '');
  assert.equal(badgeText(null), '');
});

function harness(compute: (tabId: number) => Promise<string>) {
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const applied: [number, string][] = [];
  const scheduler = new BadgeScheduler(compute, (tabId, text) => { applied.push([tabId, text]); }, {
    setTimeout: (fn, ms) => { timers.push({ fn, ms, live: true }); return timers.length - 1; },
    clearTimeout: (handle) => { timers[handle as number]!.live = false; },
  });
  const fire = () => { for (const t of timers) if (t.live) { t.live = false; t.fn(); } };
  return { scheduler, applied, timers, fire };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('updates are debounced per tab', async () => {
  const h = harness(async (tabId) => `t${tabId}`);
  h.scheduler.schedule(1); h.scheduler.schedule(1); h.scheduler.schedule(2);
  assert.equal(h.timers.filter((t) => t.live).length, 2);
  assert.ok(h.timers.every((t) => t.ms === BADGE_DEBOUNCE_MS));
  h.fire(); await settle();
  assert.deepEqual(h.applied.sort(), [[1, 't1'], [2, 't2']]);
});

test('a stale reply is dropped', async () => {
  const replies: ((text: string) => void)[] = [];
  const h = harness(() => new Promise<string>((resolve) => { replies.push(resolve); }));
  h.scheduler.schedule(7); h.fire();
  // A navigation schedules again while the first reply is in flight.
  h.scheduler.schedule(7); h.fire();
  replies[1]!('2'); await settle();
  replies[0]!('9'); await settle();
  assert.deepEqual(h.applied, [[7, '2']]);
});

test('forgetting a tab drops pending work', async () => {
  const h = harness(async () => '5');
  h.scheduler.schedule(3); h.scheduler.forget(3);
  h.fire(); await settle();
  assert.deepEqual(h.applied, []);
});

test('a failed count clears the badge', async () => {
  const h = harness(async () => { throw new Error('x'); });
  h.scheduler.schedule(4); h.fire(); await settle();
  assert.deepEqual(h.applied, [[4, '']]);
});

const unlocked: Status = { available: true, locked: false, expiresAt: null, code: 'unlocked' };
const locked: Status = { available: true, locked: true, expiresAt: null, code: 'vault-locked' };
const visible = (status: Status, count: number | null, detected = true, hasTarget = true) => buttonVisible({ detected, hasTarget, status, count });

test('button visibility rules', () => {
  assert.equal(visible(unlocked, 1), true);
  assert.equal(visible(unlocked, 5), true);
  assert.equal(visible(unlocked, 0), false);
  assert.equal(visible(unlocked, null), false);
  assert.equal(visible(locked, null), true);
  assert.equal(visible(locked, 0), true);
  assert.equal(visible(UNAVAILABLE, 3), false);
  assert.equal(visible(UNAVAILABLE, null), false);
  assert.equal(visible(unlocked, 3, false), false);
  assert.equal(visible(locked, null, false), false);
  assert.equal(visible(unlocked, 3, true, false), false);
});

test('the content count message carries no context', () => {
  parseContentCount({ version: EXTENSION_VERSION, type: 'count' });
  assert.throws(() => parseContentCount({ version: EXTENSION_VERSION, type: 'count', context: {} }));
  assert.throws(() => parseContentCount({ version: EXTENSION_VERSION, type: 'matches' }));
  assert.throws(() => parseContentCount({ version: 'x', type: 'count' }));
});

test('count reply is strict', () => {
  assert.deepEqual(parseCountReply({ count: 3 }), { count: 3 });
  assert.deepEqual(parseCountReply({ code: 'vault-locked' }), { code: 'vault-locked' });
  for (const bad of [-1, 10_001, 1.5, '3', null, NaN]) assert.throws(() => parseCountReply({ count: bad }));
  assert.throws(() => parseCountReply({ count: 1, items: [] }));
  assert.throws(() => parseCountReply({ code: 'x', count: 1 }));
  assert.throws(() => parseCountReply({}));
});
