import assert from 'node:assert/strict';
import test from 'node:test';
import { decideAutoFill, type AutoFillFacts } from './auto-fill.js';
import type { GroupSummary } from './protocol.js';

const group = (overrides: Partial<GroupSummary> = {}): GroupSummary => ({
  groupHandle: 'g', flow: 'identifier-first', fieldCount: 1, identifier: true, password: false, focused: true, autoFill: true, ...overrides,
});

const facts = (overrides: Partial<AutoFillFacts> = {}): AutoFillFacts => ({
  privateContext: false, sameOrigin: true, done: false, available: true, locked: false, matchCount: 1, group: group(), listedItems: 1, ...overrides,
});

test('auto-fill runs for one matching login with real login evidence', () => {
  assert.equal(decideAutoFill(facts()), true);
});

test('auto-fill never runs in a private window', () => {
  assert.equal(decideAutoFill(facts({ privateContext: true })), false);
});

test('auto-fill never runs in a cross-origin embedded frame', () => {
  assert.equal(decideAutoFill(facts({ sameOrigin: false })), false);
});

test('auto-fill never runs a second time for the same document', () => {
  assert.equal(decideAutoFill(facts({ done: true })), false);
});

test('auto-fill needs an available, unlocked vault', () => {
  assert.equal(decideAutoFill(facts({ available: false })), false);
  assert.equal(decideAutoFill(facts({ locked: true })), false);
});

test('auto-fill needs exactly one saved login', () => {
  assert.equal(decideAutoFill(facts({ matchCount: 0 })), false);
  assert.equal(decideAutoFill(facts({ matchCount: 2 })), false);
  assert.equal(decideAutoFill(facts({ listedItems: 0 })), false);
  assert.equal(decideAutoFill(facts({ listedItems: 2 })), false);
});

test('auto-fill skips a group with no real login evidence', () => {
  assert.equal(decideAutoFill(facts({ group: group({ autoFill: false }) })), false);
  const bare: GroupSummary = { groupHandle: 'g', flow: 'identifier-first', fieldCount: 1, identifier: true, password: false, focused: true };
  assert.equal(decideAutoFill(facts({ group: bare })), false);
});

test('auto-fill never fills a password step', () => {
  assert.equal(decideAutoFill(facts({ group: group({ flow: 'login', password: true }) })), false);
  assert.equal(decideAutoFill(facts({ group: group({ identifier: false }) })), false);
});

test('auto-fill skips a group that is not the identifier step', () => {
  assert.equal(decideAutoFill(facts({ group: group({ flow: 'non-authentication' }) })), false);
  assert.equal(decideAutoFill(facts({ group: null })), false);
});
