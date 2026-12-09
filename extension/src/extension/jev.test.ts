import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTRACT_VERSION } from '../contracts/index.js';
import { parseBrokerRequest, parseBrokerResponse, parseJevForm, type JevInput } from '../contracts/broker.js';
import { parseRuleDefinition } from '../rules/index.js';
import { BrokerMappings } from './broker-mappings.js';
import { migrateMappings } from './mapping-migration.js';
import { EXTENSION_VERSION, explain, jevLine, jevOffered, jevSignInLine, parseJevReply, parsePopupAskJev, planReply, popupGroup, type FrameSummary, type GroupSummary } from './protocol.js';

const context = {
  tabId: 1, frameId: 0, documentId: 'doc-1', registeredNonce: 'nonce-1', navigationEpoch: 1,
  topOrigin: 'https://example.invalid', frameOrigin: 'https://example.invalid', privateContext: false,
};
const input = (index: number, extra: Partial<JevInput> = {}): JevInput => ({ index, tag: 'input', type: 'text', name: `n${index}`, id: '', autocomplete: '', placeholder: '', ariaLabel: '', label: '', inContainer: true, flags: [], ...extra });
const form = { title: 'Sign in', submit: 'Continue', inputs: [input(1), input(2, { type: 'password' })] };

const fillable = new Set(['login', 'identifier-first', 'reauthentication']);
let groupNumber = 0;
const group = (flow: GroupSummary['flow'], identifier: boolean, password = false, focused = false, fieldCount = 2): GroupSummary => ({ groupHandle: `g-${flow}-${++groupNumber}`, flow, fieldCount, identifier, password, focused });
const frame = (groups: GroupSummary[], inputs = 2): FrameSummary => ({ context: context as never, groups, inputs });

test('Ask Jev button: shown with no fillable group, or a full login group with no username', () => {
  assert.equal(jevOffered(frame([]), fillable), true, 'no group');
  assert.equal(jevOffered(frame([group('non-authentication', false)]), fillable), true, 'only a non-auth group');
  assert.equal(jevOffered(frame([group('registration', true)]), fillable), true, 'registration is not fillable');
  assert.equal(jevOffered(frame([group('ambiguous', false)]), fillable), true);
  assert.equal(jevOffered(frame([group('login', false)]), fillable), true, 'login with no username');
  assert.equal(jevOffered(frame([group('login', true)]), fillable), false, 'login with a username');
  assert.equal(jevOffered(frame([group('login', true), group('login', false)]), fillable), true, 'a second group lacks one');
  assert.equal(jevOffered(frame([group('identifier-first', true)]), fillable), false);
  // Never on a one-time code page.
  assert.equal(jevOffered(frame([group('otp-challenge', true)]), fillable), false, 'OTP page');
  assert.equal(jevOffered(frame([group('otp-challenge', false)]), fillable), false, 'OTP page without a username');
  // A lone password reauthentication step has no username for Jev to find.
  assert.equal(jevOffered(frame([group('reauthentication', false, true, false, 1)]), fillable), false, 'password-only reauthentication');
  // A reauthentication-shaped form with another (unclassified) field is a full login form.
  assert.equal(jevOffered(frame([group('reauthentication', false, true, false, 2)]), fillable), true, 'full login form with an unrecognised username');
});

test('Ask Jev button: hidden when the frame has no input to send', () => {
  assert.equal(jevOffered(frame([], 0), fillable), false);
  assert.equal(jevOffered(frame([group('login', false)], 0), fillable), false);
});

test('the toolbar shows one list for the best group in a frame', () => {
  const first = group('login', true, true);
  const second = group('reauthentication', true, true);
  assert.equal(popupGroup(frame([first, second]), fillable), null, 'two complete groups are ambiguous');
  assert.equal(popupGroup(frame([group('login', false), second]), fillable)?.groupHandle, second.groupHandle);
  const focused = group('login', false, false, true);
  assert.equal(popupGroup(frame([second, focused]), fillable)?.groupHandle, focused.groupHandle);
  const one = group('login', true, true);
  assert.equal(popupGroup(frame([group('login', false), one]), fillable)?.groupHandle, one.groupHandle);
  const firstOnly = group('login', false);
  assert.equal(popupGroup(frame([firstOnly, group('reauthentication', false)]), fillable)?.groupHandle, firstOnly.groupHandle);
});

test('popup lines and fixed error texts', () => {
  assert.equal(jevLine({ username: 3, password: 5 }), 'Jev: field 3 = username, field 5 = password');
  assert.equal(jevLine({ username: null, password: 5 }), 'Jev: field 5 = password');
  assert.equal(jevSignInLine(0.754), 'Jev: sign-in form 75 %');
  assert.equal(explain('jev-unavailable'), 'Jev not available');
  assert.equal(explain('jev-no-fields'), 'Jev found no login fields');
});

test('identifier release limit and master-password reprompt have their own texts', () => {
  const limited = explain('rate-limited');
  assert.equal(limited, 'Too many requests. Wait a moment, then try again.');
  assert.equal(limited.includes('PIN'), false, 'the identifier release limit does not name the PIN');
  assert.equal(explain('reprompt-required'), 'This item asks for the master password again. Open it in Bitwarden.');
});

test('popup Ask Jev reply is strict', () => {
  assert.deepEqual(parseJevReply({ username: 2, password: 3, signIn: 0.75 }), { username: 2, password: 3, signIn: 0.75 });
  assert.deepEqual(parseJevReply({ code: 'jev-unavailable' }), { code: 'jev-unavailable' });
  for (const bad of [{ username: 0, password: 1, signIn: 0.5 }, { username: 33, password: 1, signIn: 0.5 }, { username: 1, password: 2, signIn: 2 }, { username: 1, password: 2 }, { username: 1, password: 2, signIn: 0.5, extra: 1 }, null, []]) {
    assert.throws(() => parseJevReply(bad));
  }
  assert.deepEqual(parsePopupAskJev({ version: EXTENSION_VERSION, type: 'ask-jev', context: 7 }), 7);
  assert.throws(() => parsePopupAskJev({ version: EXTENSION_VERSION, type: 'ask-jev', context: 7, form: {} }));
});

test('plan reply carries the Jev use and at most two rules', () => {
  const rule = { id: 'jev-username-0123456789abcdef', rule: { version: 1, exactOrigin: 'https://example.invalid', pathPrefix: '/login', fieldFingerprint: 'f', expectedRole: 'username', uniqueMatch: true, explanation: 'e', expiresAt: 2_000 },
    selector: '#u', ownerSelector: null, expectedFlow: null, fixtures: { positive: 'p', negative: 'n' }, reviewedAt: 1, enabled: true };
  const plan = { groupHandle: 'g', revision: 1, operationId: 'op', planDigest: 'pending', document: { documentId: 'd', registeredNonce: 'n', navigationEpoch: 1, topOrigin: 'https://example.invalid', frameOrigin: 'https://example.invalid', privateContext: false },
    operation: 'login', assignments: [{ handle: 'h', role: 'current-password', source: 'saved-password' }], overwrite: 'explicitly-approved', submit: false };
  const ok = planReply({ plan, authFlow: 'login', jev: { used: true, save: [rule] } });
  assert.equal(ok.jev.used, true);
  assert.equal(ok.jev.save[0]?.id, rule.id);
  assert.equal(planReply({ plan, authFlow: 'login', jev: { used: false, save: [] } }).jev.used, false);
  assert.throws(() => planReply({ plan, authFlow: 'login' }), 'jev is required');
  assert.throws(() => planReply({ plan, authFlow: 'login', jev: { used: false, save: [rule] } }), 'nothing to save when unused');
  assert.throws(() => planReply({ plan, authFlow: 'login', jev: { used: true, save: [rule, rule, rule] } }));
  assert.throws(() => planReply({ plan, authFlow: 'login', jev: { used: true, save: [{ ...rule, value: 'x' }] } }));
});

test('native Ask Jev request: strict payload, no value and no URL', () => {
  const base = { version: CONTRACT_VERSION, requestId: 'r', type: 'native-ask-jev', context, form };
  assert.equal(parseBrokerRequest(base).type, 'native-ask-jev');
  for (const bad of [
    { ...base, frameUrl: 'https://example.invalid/' },
    { ...base, site: 'Example' },
    { ...base, form: { ...form, url: 'https://example.invalid/' } },
    { ...base, form: { ...form, inputs: [{ ...input(1), value: 'hunter2' }] } },
    { ...base, form: { ...form, inputs: [] } },
    { ...base, form: { ...form, inputs: Array.from({ length: 33 }, (_, n) => input(n + 1)) } },
    { ...base, form: { ...form, inputs: [input(1), input(1)] } },
    { ...base, form: { ...form, inputs: [input(1, { type: 'checkbox' })] } },
    { ...base, form: { ...form, inputs: [input(1, { flags: ['visible' as never] })] } },
    { ...base, form: { ...form, inputs: [input(1, { label: 'a'.repeat(201) })] } },
    { ...base, form: { ...form, inputs: [input(1, { label: 'a\nb' })] } },
    { ...base, form: { ...form, title: 'Ж'.repeat(101) } },
  ]) assert.throws(() => parseBrokerRequest(bad));
  assert.equal(parseJevForm({ ...form, inputs: Array.from({ length: 32 }, (_, n) => input(n + 1)) }).inputs.length, 32);
  assert.equal(parseJevForm({ ...form, title: 'Ж'.repeat(100) }).title.length, 100, '200 bytes');
});

test('native Ask Jev response: numbers only', () => {
  const base = { version: CONTRACT_VERSION, requestId: 'r', type: 'native-jev' };
  assert.deepEqual(parseBrokerResponse({ ...base, jev: { username: 1, password: 2, signIn: 0.75 } }), { ...base, jev: { username: 1, password: 2, signIn: 0.75 } });
  assert.equal(parseBrokerResponse({ ...base, jev: { username: null, password: 2, signIn: 0 } }).type, 'native-jev');
  for (const bad of [{ username: null, password: null, signIn: 0.5 }, { username: 0, password: 2, signIn: 0.5 }, { username: '1', password: 2, signIn: 0.5 }, { username: 1, password: 2, signIn: 1.5 }, { username: 1, password: 2, signIn: 0.5, model: 'x' }]) {
    assert.throws(() => parseBrokerResponse({ ...base, jev: bad }));
  }
});

test('native approve may carry the Jev flag as true only', () => {
  const request = { version: CONTRACT_VERSION, requestId: 'r', type: 'native-approve', context, itemId: 'item', frameUrl: 'https://example.invalid/login',
    plan: { groupHandle: 'g', revision: 1, operationId: 'op', planDigest: 'd', document: { documentId: 'doc-1', registeredNonce: 'nonce-1', navigationEpoch: 1, topOrigin: 'https://example.invalid', frameOrigin: 'https://example.invalid', privateContext: false },
      operation: 'login', assignments: [{ handle: 'h', role: 'current-password', source: 'saved-password' }], overwrite: 'empty-only', submit: false } };
  assert.equal((parseBrokerRequest({ ...request, jevRoles: true }) as { jevRoles?: true }).jevRoles, true);
  assert.equal('jevRoles' in parseBrokerRequest(request), false);
  assert.throws(() => parseBrokerRequest({ ...request, jevRoles: false }));
  assert.throws(() => parseBrokerRequest({ ...request, jevRoles: 'yes' }));
  assert.throws(() => parseBrokerRequest({ version: CONTRACT_VERSION, requestId: 'r', type: 'native-match', context, frameUrl: request.frameUrl, jevRoles: true }));
});

test('mapping messages', () => {
  const v = { version: CONTRACT_VERSION, requestId: 'r' };
  assert.equal(parseBrokerRequest({ ...v, type: 'native-mappings-list' }).type, 'native-mappings-list');
  assert.equal(parseBrokerRequest({ ...v, type: 'native-mappings-list', origin: 'https://example.invalid', after: 'jev-a' }).type, 'native-mappings-list');
  assert.throws(() => parseBrokerRequest({ ...v, type: 'native-mappings-list', origin: 'https://example.invalid/path' }));
  assert.throws(() => parseBrokerRequest({ ...v, type: 'native-mappings-list', context }));
  assert.equal(parseBrokerRequest({ ...v, type: 'native-mapping-put', mapping: { id: 'a' } }).type, 'native-mapping-put');
  assert.throws(() => parseBrokerRequest({ ...v, type: 'native-mapping-put' }));
  assert.throws(() => parseBrokerRequest({ ...v, type: 'native-mapping-put', mapping: [] }));
  assert.throws(() => parseBrokerRequest({ ...v, type: 'native-mapping-put', mapping: { id: 'a'.repeat(13_000) } }));
  assert.equal(parseBrokerRequest({ ...v, type: 'native-mapping-delete', mappingId: 'jev-a' }).type, 'native-mapping-delete');
  assert.throws(() => parseBrokerRequest({ ...v, type: 'native-mapping-delete' }));
  assert.equal(parseBrokerResponse({ ...v, type: 'native-mappings', items: [{ id: 'a' }], next: null }).type, 'native-mappings');
  assert.throws(() => parseBrokerResponse({ ...v, type: 'native-mappings', items: [] }));
  assert.equal(parseBrokerResponse({ ...v, type: 'native-mapping-saved' }).type, 'native-mapping-saved');
  assert.equal(parseBrokerResponse({ ...v, type: 'native-mapping-deleted' }).type, 'native-mapping-deleted');
});

const definition = (id: string, origin = 'https://example.invalid') => ({
  id, rule: { version: 1, exactOrigin: origin, pathPrefix: '/login', fieldFingerprint: 'f', expectedRole: 'username', uniqueMatch: true, explanation: 'e', expiresAt: 2_000 },
  selector: '#u', ownerSelector: null, expectedFlow: null, fixtures: { positive: 'p', negative: 'n' }, reviewedAt: 1, enabled: true,
});

test('broker mappings: pages are read until the end', async () => {
  const pages = [{ items: [definition('a')], next: 'a' }, { items: [definition('b')], next: 'b' }, { items: [definition('c')], next: null }];
  const asked: unknown[] = [];
  const store = new BrokerMappings(async (body) => {
    asked.push(body);
    const page = pages.shift()!;
    return { version: CONTRACT_VERSION, requestId: 'r', type: 'native-mappings', ...page };
  });
  const found = await store.inspect(false, 'https://example.invalid');
  assert.deepEqual(found.map((entry) => entry.definition.id), ['a', 'b', 'c']);
  assert.deepEqual(asked, [
    { type: 'native-mappings-list', origin: 'https://example.invalid' },
    { type: 'native-mappings-list', origin: 'https://example.invalid', after: 'a' },
    { type: 'native-mappings-list', origin: 'https://example.invalid', after: 'b' },
  ]);
});

test('broker mappings: a private context never reaches the broker', async () => {
  const store = new BrokerMappings(async () => { throw new Error('called'); });
  assert.deepEqual(await store.inspect(true), []);
  await assert.rejects(store.save(parseRuleDefinition(definition('a')), true));
  await store.remove('a', true);
  await store.disable('a', true);
});

test('broker mappings: loops, duplicates, bad pages and broker errors fail loud', async () => {
  const reply = (extra: Record<string, unknown>) => async () => ({ version: CONTRACT_VERSION, requestId: 'r', type: 'native-mappings', ...extra }) as never;
  await assert.rejects(new BrokerMappings(reply({ items: [], next: 'a' })).inspect(false), 'a cursor that does not advance');
  await assert.rejects(new BrokerMappings(reply({ items: [definition('a'), definition('a')], next: null })).inspect(false), 'duplicate id');
  await assert.rejects(new BrokerMappings(reply({ items: [{ id: 'a' }], next: null })).inspect(false), 'not a rule');
  await assert.rejects(new BrokerMappings(async () => ({ version: CONTRACT_VERSION, requestId: 'r', type: 'native-error', code: 'mappings-unavailable' })).inspect(false), /mappings-unavailable/);
});

test('broker mappings: save, remove and disable use put and delete', async () => {
  const calls: Record<string, unknown>[] = [];
  const store = new BrokerMappings(async (body) => {
    calls.push(body as never);
    if (body.type === 'native-mappings-list') return { version: CONTRACT_VERSION, requestId: 'r', type: 'native-mappings', items: [definition('a')], next: null };
    if (body.type === 'native-mapping-put') return { version: CONTRACT_VERSION, requestId: 'r', type: 'native-mapping-saved' };
    return { version: CONTRACT_VERSION, requestId: 'r', type: 'native-mapping-deleted' };
  });
  await store.save(parseRuleDefinition(definition('b')), false);
  await store.remove('a', false);
  await store.disable('a', false);
  assert.deepEqual(calls.map((call) => call.type), ['native-mapping-put', 'native-mapping-delete', 'native-mappings-list', 'native-mapping-put']);
  assert.equal((calls[3]!.mapping as { enabled: boolean }).enabled, false);
});

const stored = (entries: unknown[]) => entries;

test('migration: every stored mapping goes to the broker, then the old key is cleared', async () => {
  const put: string[] = [];
  let cleared = 0;
  const result = await migrateMappings({
    read: async () => stored([{ definition: definition('a'), privateContext: false }, { definition: definition('b'), privateContext: false }]),
    clear: async () => { cleared++; },
    put: async (rule) => { put.push(rule.id); },
  });
  assert.deepEqual(put, ['a', 'b']);
  assert.deepEqual(result, { moved: 2, dropped: 0, cleared: true });
  assert.equal(cleared, 1);
});

test('migration: nothing stored means nothing to do', async () => {
  let touched = 0;
  const result = await migrateMappings({ read: async () => undefined, clear: async () => { touched++; }, put: async () => { touched++; } });
  assert.deepEqual(result, { moved: 0, dropped: 0, cleared: false });
  assert.equal(touched, 0);
});

test('migration: a temporary failure keeps the old key for the next connect', async () => {
  let cleared = 0;
  const result = await migrateMappings({
    read: async () => stored([{ definition: definition('a'), privateContext: false }, { definition: definition('b'), privateContext: false }]),
    clear: async () => { cleared++; },
    put: async (rule) => { if (rule.id === 'b') throw new Error('mappings-unavailable'); },
  });
  assert.deepEqual(result, { moved: 1, dropped: 0, cleared: false });
  assert.equal(cleared, 0);
});

test('migration: an entry that the broker refuses for good is dropped, the rest moves', async () => {
  let cleared = 0;
  const result = await migrateMappings({
    read: async () => stored([{ definition: definition('a'), privateContext: false }, { definition: definition('b'), privateContext: false }, { definition: definition('c'), privateContext: true }]),
    clear: async () => { cleared++; },
    put: async (rule) => { if (rule.id === 'a') throw new Error('mappings-full'); },
  });
  assert.deepEqual(result, { moved: 1, dropped: 2, cleared: true });
  assert.equal(cleared, 1);
});

test('migration: a stored value that does not parse is left alone', async () => {
  let cleared = 0;
  await assert.rejects(migrateMappings({ read: async () => 'junk', clear: async () => { cleared++; }, put: async () => {} }));
  assert.equal(cleared, 0);
});
