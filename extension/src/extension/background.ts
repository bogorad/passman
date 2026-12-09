import { ChromeFrameRegistry, canonicalWebOrigin, frameUrlWithoutFragment, sameContext } from '../chrome/index.js';
import { parseBrowserContext, type BrowserContext, type FillGrant, type FillOutcome, type FillPlan } from '../contracts/index.js';
import { parseJevForm, type NativeState } from '../contracts/broker.js';
import { MappingRepository, type MappingStore, type RuleDefinition } from '../rules/index.js';
import { isJevRule, persistable } from '../jev/roles.js';
import { BrokerMappings } from './broker-mappings.js';
import { migrateMappings } from './mapping-migration.js';
import { FocusTracker, answerActiveOrigin } from './active-origin.js';
import { BADGE_COUNT_COLOR, BADGE_LOCKED, BADGE_LOCKED_COLOR, BADGE_OTP_COLOR, BADGE_TEXT_COLOR, BadgeScheduler, badgeText } from './badge.js';
import { NativeClient, token } from './native.js';
import { Reconnector, startKeepAlive } from './reconnect.js';
import { decideAutoFill } from './auto-fill.js';
import {
  EXTENSION_VERSION, UNAVAILABLE, assertFillable, assertListed, parseOutcome, parsePopupActivate, parsePopupAskJev, parsePopupMatches, parsePopupOtpMatches, planReply, popupGroup, record, reportFill, shouldReportFailure, text,
  type CountReply, type FrameSummary,type GroupSummary, type JevReply, type MatchesReply, type PopupSnapshot, type Status,
} from './protocol.js';

let status: Status = UNAVAILABLE;
let associated = false;
let statusRequest: Promise<Status> | null = null;
/** The last approved login fill in each tab, used to put that item first in OTP
 * mode. It lives in memory for 10 minutes and is dropped when the tab closes. */
const lastLoginFill = new Map<number, { itemId: string; time: number }>();
const LAST_FILL_MS = 10 * 60 * 1000;
/** Flows that can open the toolbar list. OTP challenge is listed in OTP mode. */
const LIST_FLOWS = new Set(['login', 'identifier-first', 'reauthentication', 'otp-challenge']);
const contexts = new Map<string, BrowserContext>();
interface ActiveOperation { context: BrowserContext; operationId: string; grantId: string | null; approved: boolean; flowPlan?: FillPlan }
const active = new Map<string, ActiveOperation>();
const key = (context: BrowserContext): string => `${context.tabId}:${context.frameId}`;
const MAPPING_KEY = 'passsman-mappings';
// A private context keeps its mappings in session storage and never persists them.
// A normal profile keeps them in the broker. The old mapping storage key is moved
// there once, on the first connect (see onConnected).
const sessionMappings = new MappingRepository({
  read: async () => (await chrome.storage.session.get(MAPPING_KEY))[MAPPING_KEY],
  write: async (items) => chrome.storage.session.set({ [MAPPING_KEY]: items }),
});
const brokerMappings = new BrokerMappings((body) => native.request(body));
const mappings: MappingStore = chrome.extension.inIncognitoContext ? sessionMappings : brokerMappings;
/** The rules of one site for one document. A store failure gives no rules. The
 * page then has the heuristics only, never a guess from old data. */
async function rulesFor(context: BrowserContext): Promise<readonly unknown[]> {
  try { return (await mappings.inspect(context.privateContext, context.topOrigin)).map((item) => item.definition); } catch { return []; }
}
let connecting: Promise<void> | null = null;
/** After the host connects: move the old mappings, then send the rules to all documents. */
function onConnected(): Promise<void> {
  connecting ??= connect().finally(() => { connecting = null; });
  return connecting;
}
async function connect(): Promise<void> {
  if (!chrome.extension.inIncognitoContext) {
    try {
      await migrateMappings({
        read: async () => (await chrome.storage.local.get(MAPPING_KEY))[MAPPING_KEY],
        clear: () => chrome.storage.local.remove(MAPPING_KEY),
        put: (definition) => brokerMappings.save(definition, false),
      });
    } catch { /* The old key stays. The next connect tries again. */ }
  }
  await updateRules();
}

// Site hint for the host explorer. Only a window ID and a time are kept.
const focus = new FocusTracker({
  incognitoContext: chrome.extension.inIncognitoContext,
  getWindow: (windowId) => chrome.windows.get(windowId, { windowTypes: ['normal'] }),
  activeTabs: (windowId) => chrome.tabs.query({ active: true, windowId }),
});
if (!chrome.extension.inIncognitoContext) {
  chrome.windows.onFocusChanged.addListener((windowId) => { void focus.focusChanged(windowId); });
  chrome.windows.onRemoved.addListener((windowId) => focus.windowClosed(windowId));
  void chrome.windows.getLastFocused({ windowTypes: ['normal'] }).then((win) => (win.id === undefined ? undefined : focus.seed(win.id))).catch(() => {});
}

// The normal instance keeps the native port open so the host can ask for the active origin.
const keepOpen = !chrome.extension.inIncognitoContext;
function connectNow(): void {
  void refreshStatus().then((state) => { if (!state.available) reconnector.schedule(); });
}
const reconnector = new Reconnector(connectNow);
const native = new NativeClient(() => {
  associated = false; status = UNAVAILABLE;
  active.clear();
  void broadcastStatus();
  if (keepOpen) reconnector.schedule();
}, (query) => answerActiveOrigin(query, focus), (state) => applyNativeState(state));
const registry = new ChromeFrameRegistry(chrome, (context, reason) => {
  contexts.delete(key(context));
  if (context.frameId === 0) badges.schedule(context.tabId);
  const operation = active.get(key(context));
  if (operation?.grantId) void cancelOperation(operation);
  active.delete(key(context));
  void send(context, { type: 'invalidate', reason }).catch(() => {});
});
// All event listeners register during worker initialization.
registry.install();
chrome.runtime.onConnect.addListener((port) => {
  const sender = port.sender;
  if (port.name !== 'passsman-document' || !sender || sender.id !== chrome.runtime.id || sender.tab?.id === undefined) { port.disconnect(); return; }
  let nonce: string | null = null;
  port.onMessage.addListener((raw: unknown) => {
    try {
      if (nonce !== null) throw new Error('duplicate-registration');
      nonce = text(record(raw, ['nonce']).nonce, 128);
    } catch { port.disconnect(); }
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (!nonce) return;
    registry.cancelRegistration(sender, nonce);
    const context = sender.frameId === undefined ? null : registry.get(sender.tab!.id!, sender.frameId);
    if (context?.registeredNonce === nonce && context.documentId === sender.documentId) registry.unregister(context);
  });
});

async function send(context: BrowserContext, body: Record<string, unknown>): Promise<unknown> {
  if (!context.documentId) throw new Error('stale-document');
  return chrome.tabs.sendMessage(context.tabId, { version: EXTENSION_VERSION, context, ...body }, { documentId: context.documentId });
}
async function broadcastStatus(): Promise<void> {
  await Promise.allSettled([...contexts.values()].map((context) => send(context, { type: 'status', status })));
  // Tell an open popup at once, but only on a real change so a popup refresh
  // that asks for status again does not loop.
  const popupKey = `${status.available}:${status.locked}:${status.pin ?? ''}`;
  if (popupKey !== popupStateKey) {
    popupStateKey = popupKey;
    void chrome.runtime.sendMessage({ version: EXTENSION_VERSION, type: 'state', status }).catch(() => { /* No popup is open. */ });
  }
  // Only a real change re-badges. Badge refresh itself asks for status.
  const next = `${status.available}:${status.locked}`;
  if (next === badgeStatus) return;
  badgeStatus = next;
  for (const context of contexts.values()) if (context.frameId === 0) badges.schedule(context.tabId);
}
let badgeStatus = '';
let popupStateKey = '';
/** The badge shows a number only for the top frame of each tab. Per-tab text
 * is set on the browser badge and nowhere else. */
const badgeColors = new Map<number, string>();
const badges = new BadgeScheduler(
  async (tabId) => {
    const context = registry.get(tabId, 0);
    if (!context) return '';
    const { reply, otp } = await count(context);
    const text = badgeText(reply);
    badgeColors.set(tabId, text === BADGE_LOCKED ? BADGE_LOCKED_COLOR : otp && text !== '' ? BADGE_OTP_COLOR : BADGE_COUNT_COLOR);
    return text;
  },
  // All three calls are awaited, so BadgeScheduler catches "No tab with id"
  // when the tab closes before the update.
  async (tabId, text) => {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: badgeColors.get(tabId) ?? BADGE_COUNT_COLOR });
    if (typeof chrome.action.setBadgeTextColor === 'function') await chrome.action.setBadgeTextColor({ tabId, color: BADGE_TEXT_COLOR });
    await chrome.action.setBadgeText({ tabId, text });
  },
);
chrome.tabs.onActivated.addListener(({ tabId }) => badges.schedule(tabId));
chrome.tabs.onRemoved.addListener((tabId) => { badges.forget(tabId); badgeColors.delete(tabId); lastLoginFill.delete(tabId); forgetAutoFill(tabId); });
/** Apply a broker-initiated vault state push. The lock change re-badges and the
 * popup shows the new state at once. */
function applyNativeState(next: NativeState): void {
  const locked = next.lock.locked;
  const becameLocked = !status.locked && locked;
  status = { ...status, available: true, locked, code: locked ? 'vault-locked' : 'unlocked', pin: next.pin };
  if (locked) {
    for (const [id, operation] of active) if (becameLocked || operation.approved) active.delete(id);
  }
  void broadcastStatus();
}
async function refreshStatus(): Promise<Status> {
  if (statusRequest) return statusRequest;
  statusRequest = (async () => {
    try {
      const result = await native.request({ type: associated ? 'native-status' : 'native-associate' });
      if (result.type !== 'native-status') throw new Error('native-unavailable');
      associated = true;
      const wasAvailable = status.available;
      reconnector.success();
      const locked = result.lock.locked || (result.lock.expiresAt !== null && result.lock.expiresAt <= Date.now());
      const becameLocked = !status.locked && locked;
      status = { available: true, locked, expiresAt: result.lock.expiresAt, code: locked ? 'vault-locked' : 'unlocked',
        ...(result.pin === undefined ? {} : { pin: result.pin }) };
      if (status.locked) {
        for (const [id, operation] of active) if (becameLocked || operation.approved) active.delete(id);
      }
      if (!wasAvailable) void onConnected();
    } catch { status = UNAVAILABLE; associated = false; }
    await broadcastStatus();
    return status;
  })();
  try { return await statusRequest; } finally { statusRequest = null; }
}
function registered(sender: chrome.runtime.MessageSender): BrowserContext {
  if (sender.id !== chrome.runtime.id || sender.tab?.id === undefined || sender.frameId === undefined) throw new Error('untrusted-sender');
  const context = registry.get(sender.tab.id, sender.frameId);
  if (!context || context.documentId !== sender.documentId || context.privateContext !== sender.tab.incognito) throw new Error('stale-document');
  return context;
}
function isPopup(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && sender.tab === undefined && sender.url === chrome.runtime.getURL('popup.html');
}
async function currentTab(): Promise<chrome.tabs.Tab> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tabs[0]?.id === undefined) throw new Error('missing-permission');
  return tabs[0];
}
async function selectedContext(raw: unknown): Promise<BrowserContext> {
  const context = parseBrowserContext(raw);
  const tab = await currentTab();
  if (tab.id !== context.tabId || tab.incognito !== context.privateContext || !registry.matches(context)) throw new Error('stale-document');
  return context;
}
function grantMatches(grant: FillGrant, context: BrowserContext, plan: FillPlan): boolean {
  return sameContext(grant.binding, context) && grant.operationId === plan.operationId && grant.planDigest === plan.planDigest
    && grant.binding.groupHandle === plan.groupHandle && grant.binding.revision === plan.revision && grant.expiresAt > Date.now();
}
async function digest(plan: FillPlan): Promise<string> {
  const { planDigest: _digest, ...unsigned } = plan;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(unsigned)));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
function identity(plan: FillPlan) { return { operationId: plan.operationId, planDigest: plan.planDigest }; }
async function approvalState(): Promise<void> {
  // Drain a status query sent before approval, then ask the host again.
  if (statusRequest) await statusRequest;
  const unlocked = await refreshStatus();
  if (!unlocked.available) throw new Error('native-unavailable');
  if (unlocked.locked) throw new Error('vault-locked');
}
async function cancelOperation(operation: ActiveOperation): Promise<void> {
  if (!operation.grantId) return;
  await native.request({ type: 'native-cancel', grantId: operation.grantId }).catch(() => {});
}
const SAFE_CODE = /^[a-z][a-z0-9-]{0,95}$/;
/** The URL of the recipient frame without the fragment. Chrome supplies it for this
 * exact document. The host uses it for one request only; the worker never keeps it. */
async function frameUrl(context: BrowserContext): Promise<string> {
  const frame = await chrome.webNavigation.getFrame({ tabId: context.tabId, frameId: context.frameId });
  if (!frame || frame.documentId !== context.documentId || canonicalWebOrigin(frame.url) !== context.frameOrigin) throw new Error('stale-document');
  const url = frameUrlWithoutFragment(frame.url);
  if (url === null) throw new Error('stale-document');
  return url;
}
/** Ask the host for the item names whose saved URIs match this frame URL. The list is
 * returned to the caller and dropped. The worker keeps no names and no IDs. */
async function matches(context: BrowserContext): Promise<MatchesReply> {
  try {
    const state = await refreshStatus();
    if (!state.available) return { code: 'native-unavailable' };
    if (!registry.matches(context)) return { code: 'stale-document' };
    if (state.locked) return { code: 'vault-locked' };
    const response = await native.request({ type: 'native-match', context, frameUrl: await frameUrl(context) });
    if (!registry.matches(context)) return { code: 'stale-document' };
    if (response.type === 'native-matches') return { items: response.items };
    if (response.type === 'native-error' && SAFE_CODE.test(response.code)) return { code: response.code };
  } catch { /* Fall through to the fixed unavailable code. */ }
  return { code: 'native-unavailable' };
}
/** The OTP-mode list: only items with a one-time code, with the item of the
 * last approved login fill in this tab first. */
async function otpMatches(context: BrowserContext): Promise<MatchesReply> {
  const listed = await matches(context);
  if ('code' in listed) return listed;
  const items = listed.items.filter((item) => item.hasTotp === true);
  const last = lastLoginFill.get(context.tabId);
  if (last && Date.now() - last.time < LAST_FILL_MS) {
    const index = items.findIndex((item) => item.id === last.itemId);
    if (index > 0) items.unshift(items.splice(index, 1)[0]!);
  }
  return { items };
}
/** Ask the host how many saved logins match this frame URL. Only a number
 * comes back. It is never stored or logged. */
async function count(context: BrowserContext): Promise<{ reply: CountReply; otp: boolean }> {
  try {
    const state = await refreshStatus();
    if (!state.available) return { reply: { code: 'native-unavailable' }, otp: false };
    if (!registry.matches(context)) return { reply: { code: 'stale-document' }, otp: false };
    if (state.locked) return { reply: { code: 'vault-locked' }, otp: false };
    // OTP mode counts only the items with a one-time code.
    const frame = await collectFrame(context);
    const group = frame ? popupGroup({ context, groups: frame.groups, inputs: frame.inputs }, LIST_FLOWS) : null;
    if (group?.flow === 'otp-challenge') {
      const response = await native.request({ type: 'native-match', context, frameUrl: await frameUrl(context) });
      if (!registry.matches(context)) return { reply: { code: 'stale-document' }, otp: false };
      if (response.type === 'native-matches') return { reply: { count: response.items.filter((item) => item.hasTotp === true).length }, otp: true };
      if (response.type === 'native-error' && SAFE_CODE.test(response.code)) return { reply: { code: response.code }, otp: false };
      return { reply: { code: 'native-unavailable' }, otp: false };
    }
    const response = await native.request({ type: 'native-count', context, frameUrl: await frameUrl(context) });
    if (!registry.matches(context)) return { reply: { code: 'stale-document' }, otp: false };
    if (response.type === 'native-count') return { reply: { count: response.count }, otp: false };
    if (response.type === 'native-error' && SAFE_CODE.test(response.code)) return { reply: { code: response.code }, otp: false };
  } catch { /* Fall through to the fixed unavailable code. */ }
  return { reply: { code: 'native-unavailable' }, otp: false };
}
/** Fill only the identifier field of an identifier-only step. The host releases
 * only the username of a matching item, with no Dux prompt and no PIN. It never
 * fills a password or a code. */
async function activateIdentifier(context: BrowserContext, groupHandle: string, itemId: string): Promise<FillOutcome> {
  try {
    const state = await refreshStatus();
    if (!state.available) return { status: 'abstained', reason: 'native-unavailable' };
    if (!registry.matches(context)) return { status: 'abstained', reason: 'stale-document' };
    if (state.locked) return { status: 'abstained', reason: 'vault-locked' };
    const listed = await matches(context);
    if ('code' in listed) return { status: 'abstained', reason: listed.code };
    if (!listed.items.some((item) => item.id === itemId)) return { status: 'abstained', reason: 'item-not-found' };
    const released = await native.request({ type: 'native-release-identifier', context, itemId, frameUrl: await frameUrl(context) });
    if (!registry.matches(context)) return { status: 'abstained', reason: 'stale-document' };
    if (released.type !== 'native-identifier') return { status: 'abstained', reason: released.type === 'native-error' && SAFE_CODE.test(released.code) ? released.code : 'native-unavailable' };
    const filled = record(await send(context, { type: 'fill-identifier', groupHandle, value: released.value, overwrite: true }), ['status', 'completedHandles', 'reason']);
    if (filled.status === 'filled') {
      const handles = Array.isArray(filled.completedHandles) ? filled.completedHandles.map((handle) => text(handle)) : [];
      return { status: 'filled', completedHandles: handles };
    }
    return { status: 'abstained', reason: typeof filled.reason === 'string' && SAFE_CODE.test(filled.reason) ? filled.reason : 'native-unavailable' };
  } catch (error) {
    return { status: 'abstained', reason: error instanceof Error && SAFE_CODE.test(error.message) ? error.message : 'native-unavailable' };
  }
}

/** Auto-fill waits a short moment for the detector to settle. */
const AUTO_FILL_DEBOUNCE_MS = 600;
const autoFillDone = new Set<string>();
const autoFillTimers = new Map<string, ReturnType<typeof setTimeout>>();
const matchFactSent = new Set<string>();
const autoFillKey = (context: BrowserContext): string => `${context.tabId}:${context.frameId}:${context.registeredNonce}:${context.navigationEpoch}`;

/** Drop the auto-fill state of a closed tab. */
function forgetAutoFill(tabId: number): void {
  const prefix = `${tabId}:`;
  for (const [id, timer] of autoFillTimers) {
    if (id.startsWith(prefix)) { clearTimeout(timer); autoFillTimers.delete(id); }
  }
  for (const id of autoFillDone) if (id.startsWith(prefix)) autoFillDone.delete(id);
  for (const id of matchFactSent) if (id.startsWith(prefix)) matchFactSent.delete(id);
}

/** Send the lone-identifier rule the fact that saved logins match this page
 * whenever the count is at least one, so two matches or a private window still
 * give the popup offer. Once per document. */
async function refreshMatchFact(context: BrowserContext): Promise<void> {
  const id = autoFillKey(context);
  if (matchFactSent.has(id) || !registry.matches(context)) return;
  try {
    const state = await refreshStatus();
    if (!state.available || state.locked) return;
    const counted = await native.request({ type: 'native-count', context, frameUrl: await frameUrl(context) });
    if (counted.type === 'native-count' && counted.count >= 1) {
      matchFactSent.add(id);
      await send(context, { type: 'identifier-matches', matches: true });
    }
  } catch { /* A later collection retries. */ }
}

/** After each detector collection, plan an auto-fill check (debounced) and
 * refresh the saved-login fact. Auto-fill stays at most once per document. */
function onCollected(context: BrowserContext): void {
  scheduleAutoFill(context);
  void refreshMatchFact(context);
}

/** When exactly one saved login matches and the identifier field is empty, fill
 * only the username, once per document, with no click. Never in a private
 * window. Never a password, never a non-empty field. */
function scheduleAutoFill(context: BrowserContext): void {
  if (context.privateContext) return;
  if (context.frameOrigin !== context.topOrigin) return;
  const id = autoFillKey(context);
  if (autoFillDone.has(id)) return;
  const existing = autoFillTimers.get(id);
  if (existing) clearTimeout(existing);
  autoFillTimers.set(id, setTimeout(() => { void runAutoFill(context, id); }, AUTO_FILL_DEBOUNCE_MS));
}

async function runAutoFill(context: BrowserContext, id: string): Promise<void> {
  autoFillTimers.delete(id);
  if (autoFillDone.has(id) || context.privateContext || !registry.matches(context)) return;
  if (active.has(key(context)) || asking.has(key(context))) return;
  try {
    const state = await refreshStatus();
    if (!state.available || state.locked) return;
    const counted = await native.request({ type: 'native-count', context, frameUrl: await frameUrl(context) });
    if (counted.type !== 'native-count' || counted.count !== 1) return;
    await send(context, { type: 'identifier-matches', matches: true });
    const frame = await collectFrame(context);
    if (!frame) return;
    const group = popupGroup({ context, groups: frame.groups, inputs: frame.inputs }, LIST_FLOWS);
    const listed = await matches(context);
    const decision = decideAutoFill({ privateContext: context.privateContext, done: autoFillDone.has(id), available: state.available, locked: state.locked,
      sameOrigin: context.frameOrigin === context.topOrigin, matchCount: counted.count, group, listedItems: 'code' in listed ? 0 : listed.items.length });
    // The popup list uses the lone-identifier rule alone; an automatic fill
    // needs real login evidence, which the detector reports as `autoFill`.
    if (!decision || !group || 'code' in listed) return;
    // One attempt per document. A non-empty field or a host refusal does not retry.
    autoFillDone.add(id);
    const released = await native.request({ type: 'native-release-identifier', context, itemId: listed.items[0]!.id, frameUrl: await frameUrl(context) });
    if (released.type !== 'native-identifier') return;
    await send(context, { type: 'fill-identifier', groupHandle: group.groupHandle, value: released.value, overwrite: false });
  } catch { /* Auto-fill is best effort. */ }
}

/** Fill once for the item the user picked. The item must be in a fresh host
 * list for this exact context. The page never chooses the item or the context. */
async function activate(context: BrowserContext, groupHandle: string, itemId: string): Promise<FillOutcome> {
  if (active.has(key(context))) return { status: 'abstained', reason: 'operation-in-progress' };
  const operation: ActiveOperation = { context, operationId: token(), grantId: null, approved: false };
  active.set(key(context), operation);
  const fresh = (): void => {
    if (active.get(key(context)) !== operation || !registry.matches(context)) throw new Error('stale-document');
  };
  let phase = 'status';
  let result: FillOutcome | null = null;
  let reported = false;
  try {
    const state = await refreshStatus();
    if (!state.available) throw new Error('native-unavailable');
    fresh();
    phase = 'list';
    const listed = await matches(context);
    assertListed(listed, itemId);
    fresh();
    phase = 'plan';
    const selected = planReply(await send(context, { type: 'plan', groupHandle, operationId: operation.operationId }));
    let plan = selected.plan;
    // True when an assigned field got its role from Jev. Dux then says so.
    const jev = selected.jev;
    if (plan.operationId !== operation.operationId || plan.groupHandle !== groupHandle || !sameContext(context, { ...plan.document, tabId: context.tabId, frameId: context.frameId })) throw new Error('stale-document');
    // Version 1 fills saved logins only. Password creation and change are not offered.
    assertFillable(plan.operation);
    plan = { ...plan, planDigest: await digest(plan) };
    fresh();
    phase = 'prepare';
    const prepared = record(await send(context, { type: 'prepare', plan }), ['status', 'reason']);
    if (prepared.status !== 'prepared') throw new Error(typeof prepared.reason === 'string' ? prepared.reason : 'changed-target');
    fresh();
    // The host asks Dux Shell outside Chrome. Nothing is filled before it answers.
    phase = 'approve';
    const approval = await native.request({ type: 'native-approve', context, plan, itemId, frameUrl: await frameUrl(context), ...(jev.used ? { jevRoles: true as const } : {}) });
    if (approval.type !== 'native-approved') throw new Error(approval.type === 'native-error' ? approval.code : 'approval-declined');
    operation.grantId = approval.grantId;
    await approvalState();
    operation.approved = true;
    fresh();
    if (!grantMatches(approval.grant, context, plan)) throw new Error('stale-document');
    phase = 'ready';
    const ready = record(await send(context, { type: 'ready', operationId: plan.operationId }), ['status', 'reason']);
    if (ready.status !== 'prepared') throw new Error(typeof ready.reason === 'string' ? ready.reason : 'changed-target');
    fresh();
    phase = 'release';
    const released = await native.request({ type: 'native-release', context, frameUrl: await frameUrl(context),
      operation: { operationId: plan.operationId, planDigest: plan.planDigest }, grantId: approval.grantId });
    fresh();
    if (released.type !== 'native-released') throw new Error(released.type === 'native-error' ? released.code : 'approval-declined');
    if (!grantMatches(released.grant, context, plan) || released.grant.state !== 'reserved') throw new Error('stale-document');
    // The only secret-bearing browser message has one exact document target.
    phase = 'commit';
    const outcome = parseOutcome(await send(context, { type: 'commit', grant: released.grant, values: released.values }));
    result = outcome;
    // Remember the item of an approved login fill that wrote the password, so
    // OTP mode can list it first in this tab. A partial fill still counts.
    if (outcome.status === 'filled' || outcome.status === 'partial') {
      const written = new Set(outcome.completedHandles);
      if (plan.assignments.some((assignment) => assignment.source === 'saved-password' && written.has(assignment.handle))) {
        lastLoginFill.set(context.tabId, { itemId, time: Date.now() });
      }
    }
    phase = 'report';
    // Tell the host what was written. It copies the one-time code only after a
    // written password. The report is sent before the grant is cancelled below.
    await reportFill((body) => native.request(body), approval.grantId, outcome);
    reported = true;
    // Roles from Jev are saved after a complete fill, with no extra confirmation.
    if (jev.used && outcome.status === 'filled') await saveJevRules(context, jev.save);
    return outcome;
  } catch (error) {
    result = { status: 'abstained', reason: error instanceof Error && SAFE_CODE.test(error.message) ? error.message : 'native-unavailable' };
    // Before the commit is sent nothing was written, so report the failure and
    // Dux shows its existing fill-failed notice. After the commit the outcome is
    // unknown, so it is not reported. Do not await: the finally block clears
    // `active` first, and a hung host must not block the next activation. The
    // report may race the native-cancel below (the frame-registry drop path can
    // also cancel first); the grant still accepts one report either way.
    if (shouldReportFailure(operation.grantId, reported, phase)) {
      void reportFill((body) => native.request(body), operation.grantId!, result).catch(() => {});
    }
    return result;
  } finally {
    if (active.get(key(context)) === operation) active.delete(key(context));
    if (operation.grantId) void cancelOperation(operation);
    void send(context, { type: 'cancel', operationId: operation.operationId }).catch(() => {});
  }
}
/** Save the rules that Jev made, as field mappings. Each rule must belong to this exact
 * page and frame. A failure is ignored: the fill is done, and the next visit asks Jev again. */
async function saveJevRules(context: BrowserContext, definitions: readonly RuleDefinition[]): Promise<void> {
  try {
    for (const definition of definitions) {
      if (!isJevRule(definition) || !persistable(definition) || definition.rule.exactOrigin !== context.topOrigin
        || (definition.rule.frameOrigin ?? definition.rule.exactOrigin) !== context.frameOrigin) continue;
      await mappings.save(definition, context.privateContext);
    }
    await updateRules();
  } catch { /* No mapping is saved. */ }
}
const asking = new Set<string>();
/** Ask Jev about the inputs of one frame. This runs only after a click in the toolbar popup.
 * The page text goes to the broker, which holds the key. Chrome never sees the key. The reply
 * has input numbers only. The fields are marked in the page and used for the next fill. */
async function askJev(context: BrowserContext): Promise<JevReply> {
  const id = key(context);
  if (asking.has(id) || active.has(id)) return { code: 'jev-unavailable' };
  asking.add(id);
  try {
    const state = await refreshStatus();
    if (!state.available) return { code: 'jev-unavailable' };
    if (!registry.matches(context)) return { code: 'stale-document' };
    const payload = record(await send(context, { type: 'jev-payload' }), ['form', 'payloadId', 'status', 'reason']);
    if (payload.status === 'abstained') return { code: payload.reason === 'jev-no-fields' ? 'jev-no-fields' : 'jev-unavailable' };
    const form = parseJevForm(payload.form);
    const payloadId = text(payload.payloadId, 128);
    const response = await native.request({ type: 'native-ask-jev', context, form });
    if (!registry.matches(context)) return { code: 'stale-document' };
    if (response.type === 'native-error') return { code: response.code === 'jev-no-fields' ? 'jev-no-fields' : 'jev-unavailable' };
    if (response.type !== 'native-jev') return { code: 'jev-unavailable' };
    const sent = new Set(form.inputs.map((input) => input.index));
    const { username, password, signIn } = response.jev;
    if ((username !== null && !sent.has(username)) || (password !== null && !sent.has(password))) return { code: 'jev-no-fields' };
    const applied = record(await send(context, { type: 'jev-apply', payloadId, username, password }), ['marked', 'status', 'reason']);
    if (applied.status === 'abstained' || !Array.isArray(applied.marked)) return { code: 'jev-no-fields' };
    // Report what the page accepted, not what the broker sent.
    let user: number | null = null, pass: number | null = null;
    for (const entry of applied.marked) {
      const mark = record(entry, ['index', 'role']);
      if (!Number.isSafeInteger(mark.index) || !sent.has(mark.index as number)) throw new Error('invalid-mark');
      if (mark.role === 'current-password') pass = mark.index as number; else user = mark.index as number;
    }
    if (user === null && pass === null) return { code: 'jev-no-fields' };
    return { username: user, password: pass, signIn };
  } catch { return { code: 'jev-unavailable' }; }
  finally { asking.delete(id); }
}
async function sendRules(context: BrowserContext): Promise<void> {
  const rules = await rulesFor(context);
  if (registry.matches(context)) await send(context, { type: 'rules', rules });
}
async function updateRules(): Promise<void> {
  await Promise.allSettled([...contexts.values()].map(sendRules));
}
/** Collect one frame's group summaries for the toolbar list. The reply has
 * counts and flags only: no label, value or URL. */
async function collectFrame(context: BrowserContext): Promise<{ groups: GroupSummary[]; inputs: number } | null> {
  try {
    const data = record(await send(context, { type: 'collect' }), ['groups', 'inputs']);
    if (!Array.isArray(data.groups) || data.groups.length > 32 || !Number.isSafeInteger(data.inputs) || (data.inputs as number) < 0 || (data.inputs as number) > 32) return null;
    const groups: GroupSummary[] = data.groups.map((input) => {
      const group = record(input, ['groupHandle', 'flow', 'fieldCount', 'identifier', 'password', 'focused', 'delivered', 'autoFill']);
      if (typeof group.identifier !== 'boolean' || typeof group.password !== 'boolean' || typeof group.focused !== 'boolean') throw new Error('invalid-summary');
      if (group.delivered !== undefined && typeof group.delivered !== 'boolean') throw new Error('invalid-summary');
      if (group.autoFill !== undefined && typeof group.autoFill !== 'boolean') throw new Error('invalid-summary');
      const flow = text(group.flow, 64);
      if (!['login', 'identifier-first', 'reauthentication', 'registration', 'password-change', 'password-reset', 'otp-challenge', 'recovery-challenge', 'non-authentication', 'ambiguous'].includes(flow) || !Number.isSafeInteger(group.fieldCount)) throw new Error('invalid-summary');
      return { groupHandle: text(group.groupHandle), flow: flow as GroupSummary['flow'], fieldCount: group.fieldCount as number, identifier: group.identifier, password: group.password, focused: group.focused,
        ...(group.delivered === true ? { delivered: true } : {}), ...(group.autoFill === true ? { autoFill: true } : {}) };
    });
    return { groups, inputs: data.inputs as number };
  } catch { return null; }
}
async function snapshot(): Promise<PopupSnapshot> {
  const tab = await currentTab();
  await refreshStatus();
  // After a worker restart, content must register fresh browser identity.
  const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id! });
  await Promise.allSettled((frames ?? []).map((frame) => chrome.tabs.sendMessage(tab.id!, { version: EXTENSION_VERSION, type: 'register-again' }, { frameId: frame.frameId })));
  const result: FrameSummary[] = [];
  for (const context of contexts.values()) {
    if (context.tabId !== tab.id || context.privateContext !== tab.incognito) continue;
    const frame = await collectFrame(context);
    if (frame) result.push({ context, ...frame });
    // A disappearing frame is omitted; it cannot receive a fill.
  }
  return { status, frames: result };
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false;
  void (async () => {
    const v = record(raw, ['version', 'type', 'nonce', 'groupHandle', 'context', 'itemId']);
    if (v.version !== EXTENSION_VERSION) throw new Error('invalid-version');
    if (isPopup(sender)) {
      if (v.type === 'snapshot') return snapshot();
      if (v.type === 'matches') return matches(await selectedContext(parsePopupMatches(raw)));
      if (v.type === 'otp-matches') return otpMatches(await selectedContext(parsePopupOtpMatches(raw)));
      if (v.type === 'ask-jev') return askJev(await selectedContext(parsePopupAskJev(raw)));
      if (v.type === 'activate') {
        const picked = parsePopupActivate(raw);
        return activate(await selectedContext(picked.context), picked.groupHandle, picked.itemId);
      }
      if (v.type === 'activate-identifier') {
        const picked = parsePopupActivate(raw);
        return activateIdentifier(await selectedContext(picked.context), picked.groupHandle, picked.itemId);
      }
      if (v.type === 'lock') {
        await refreshStatus();
        if (!status.available) return status;
        const result = await native.request({ type: 'native-lock' });
        if (result.type !== 'native-status') throw new Error('native-unavailable');
        return refreshStatus();
      }
      throw new Error('unsupported-message');
    }
    if (v.type === 'register') {
      record(raw, ['version', 'type', 'nonce']);
      const previous = sender.tab?.id === undefined || sender.frameId === undefined ? null : registry.get(sender.tab.id, sender.frameId);
      if (previous && previous.documentId === sender.documentId && previous.registeredNonce === v.nonce && previous.privateContext === sender.tab?.incognito) return { context: previous, status, rules: await rulesFor(previous) };
      const context = await registry.registerSender(sender, text(v.nonce, 128));
      contexts.set(key(context), context);
      if (context.frameId === 0) badges.schedule(context.tabId);
      scheduleAutoFill(context);
      void refreshStatus();
      return { context, status, rules: await rulesFor(context) };
    }
    const context = registered(sender);
    record(raw, ['version', 'type']);
    if (v.type === 'unregister') { registry.unregister(context); return { ok: true }; }
    if (v.type === 'collected') { onCollected(context); return { ok: true }; }
    if (v.type === 'status') return refreshStatus();
    throw new Error('unsupported-message');
  })().then(respond, () => respond({ status: 'abstained', reason: 'missing-permission' }));
  return true;
});
void broadcastStatus();
startKeepAlive(chrome.extension.inIncognitoContext, connectNow);
