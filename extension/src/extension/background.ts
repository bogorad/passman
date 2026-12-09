import { ChromeFrameRegistry, canonicalWebOrigin, frameUrlWithoutFragment, sameContext } from '../chrome/index.js';
import { parseBrowserContext, parseFieldObservation, type BrowserContext, type FillGrant, type FillOutcome, type FillPlan } from '../contracts/index.js';
import { DiagLimiter, diagCode, parseJevForm, type NativeState } from '../contracts/broker.js';
import { ManualSelectionSession, MappingRepository, parseRuleDefinition, type MappingStore, type RuleDefinition } from '../rules/index.js';
import { isJevRule, persistable } from '../jev/roles.js';
import { BrokerMappings } from './broker-mappings.js';
import { workerEvent } from './diag.js';
import { migrateMappings } from './mapping-migration.js';
import { FocusTracker, answerActiveOrigin } from './active-origin.js';
import { BADGE_COLOR, BadgeScheduler, badgeText } from './badge.js';
import { NativeClient, token } from './native.js';
import { Reconnector, startKeepAlive } from './reconnect.js';
import {
  EXTENSION_VERSION, UNAVAILABLE, assertFillable, assertListed, parseOutcome, parseManualConfirm, parseManualPreview, parsePopupActivate, parsePopupAskJev, parsePopupMatches, parsePopupOtpMatches, planReply, popupGroup, record, reportFill, text,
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
const manual = new ManualSelectionSession();
const selections = new Map<string, BrowserContext>();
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
  manual.clear(); selections.clear();
  void broadcastStatus();
  if (keepOpen) reconnector.schedule();
}, (query) => answerActiveOrigin(query, focus), (state) => applyNativeState(state));
const registry = new ChromeFrameRegistry(chrome, (context, reason) => {
  contexts.delete(key(context));
  if (context.frameId === 0) badges.schedule(context.tabId);
  const operation = active.get(key(context));
  // The browser ended this document while a fill was pending: say why, if diagnostics are on.
  if (operation) reportDiag(context, { kind: 'invalidate', why: diagCode(String(reason)), pending: true, mutation: null });
  if (operation?.grantId) void cancelOperation(operation);
  active.delete(key(context));
  for (const [id, selected] of selections) if (sameContext(context, selected)) { manual.cancel(id); selections.delete(id); }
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
const badges = new BadgeScheduler(
  async (tabId) => {
    const context = registry.get(tabId, 0);
    return context ? badgeText(await count(context)) : '';
  },
  (tabId, text) => chrome.action.setBadgeText({ tabId, text }),
);
void chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
chrome.tabs.onActivated.addListener(({ tabId }) => badges.schedule(tabId));
chrome.tabs.onRemoved.addListener((tabId) => { badges.forget(tabId); lastLoginFill.delete(tabId); });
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
        ...(result.diagnostics ? { diagnostics: true } : {}), ...(result.pin === undefined ? {} : { pin: result.pin }) };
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
async function count(context: BrowserContext): Promise<CountReply> {
  try {
    const state = await refreshStatus();
    if (!state.available) return { code: 'native-unavailable' };
    if (!registry.matches(context)) return { code: 'stale-document' };
    if (state.locked) return { code: 'vault-locked' };
    // OTP mode counts only the items with a one-time code.
    const frame = await collectFrame(context);
    const group = frame ? popupGroup({ context, groups: frame.groups, inputs: frame.inputs }, LIST_FLOWS) : null;
    if (group?.flow === 'otp-challenge') {
      const response = await native.request({ type: 'native-match', context, frameUrl: await frameUrl(context) });
      if (!registry.matches(context)) return { code: 'stale-document' };
      if (response.type === 'native-matches') return { count: response.items.filter((item) => item.hasTotp === true).length };
      if (response.type === 'native-error' && SAFE_CODE.test(response.code)) return { code: response.code };
      return { code: 'native-unavailable' };
    }
    const response = await native.request({ type: 'native-count', context, frameUrl: await frameUrl(context) });
    if (!registry.matches(context)) return { code: 'stale-document' };
    if (response.type === 'native-count') return { count: response.count };
    if (response.type === 'native-error' && SAFE_CODE.test(response.code)) return { code: response.code };
  } catch { /* Fall through to the fixed unavailable code. */ }
  return { code: 'native-unavailable' };
}
/** Fill once for the item the user picked. The item must be in a fresh host
 * list for this exact context. The page never chooses the item or the context. */
async function activate(context: BrowserContext, groupHandle: string, itemId: string, manualPlan?: FillPlan): Promise<FillOutcome> {
  if (active.has(key(context))) return { status: 'abstained', reason: 'operation-in-progress' };
  const operation: ActiveOperation = { context, operationId: manualPlan?.operationId ?? token(), grantId: null, approved: false };
  active.set(key(context), operation);
  const fresh = (): void => {
    if (active.get(key(context)) !== operation || !registry.matches(context)) throw new Error('stale-document');
  };
  let phase = 'status';
  let used: FillPlan | null = null;
  let result: FillOutcome | null = null;
  try {
    const state = await refreshStatus();
    if (!state.available) throw new Error('native-unavailable');
    fresh();
    phase = 'list';
    const listed = await matches(context);
    assertListed(listed, itemId);
    fresh();
    phase = 'plan';
    const selected = manualPlan ? null : planReply(await send(context, { type: 'plan', groupHandle, operationId: operation.operationId }));
    let plan = manualPlan ?? selected!.plan;
    // True when an assigned field got its role from Jev. Dux then says so.
    const jev = selected?.jev ?? { used: false, save: [] };
    if (plan.operationId !== operation.operationId || plan.groupHandle !== groupHandle || !sameContext(context, { ...plan.document, tabId: context.tabId, frameId: context.frameId })) throw new Error('stale-document');
    // Version 1 fills saved logins and manual single fields. Password creation and change are not offered.
    assertFillable(plan.operation);
    plan = { ...plan, planDigest: await digest(plan) };
    used = plan;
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
    // Roles from Jev are saved after a complete fill, with no extra confirmation.
    if (jev.used && outcome.status === 'filled') await saveJevRules(context, jev.save);
    return outcome;
  } catch (error) {
    result = { status: 'abstained', reason: error instanceof Error && SAFE_CODE.test(error.message) ? error.message : 'native-unavailable' };
    return result;
  } finally {
    // One event for every fill: how it ended and where it stopped. Roles, not handles.
    if (result) diagFill(context, used, result, phase === 'report' ? 'commit' : phase);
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
const diagLimiter = new DiagLimiter();
/** Send one diagnostic event, if the host asked for them. A private window sends none: its
 * origins stay out of the host journal. A bad or late event is dropped. */
function reportDiag(context: BrowserContext, body: unknown): void {
  const event = workerEvent({ state: status, incognitoContext: chrome.extension.inIncognitoContext, context, body, limiter: diagLimiter, now: Date.now() });
  if (event) void native.request({ type: 'native-diag', diag: event }).catch(() => {});
}
function diagFill(context: BrowserContext, plan: FillPlan | null, outcome: FillOutcome, phase: string): void {
  const written = outcome.status === 'filled' || outcome.status === 'partial' ? new Set(outcome.completedHandles) : new Set<string>();
  reportDiag(context, { kind: 'fill', status: outcome.status, reason: outcome.status === 'filled' ? null : diagCode(outcome.reason),
    phase, roles: (plan?.assignments ?? []).filter((assignment) => written.has(assignment.handle)).map((assignment) => assignment.role), targets: plan?.assignments.length ?? 0 });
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
      const group = record(input, ['groupHandle', 'flow', 'fieldCount', 'identifier', 'password', 'focused', 'delivered']);
      if (typeof group.identifier !== 'boolean' || typeof group.password !== 'boolean' || typeof group.focused !== 'boolean') throw new Error('invalid-summary');
      if (group.delivered !== undefined && typeof group.delivered !== 'boolean') throw new Error('invalid-summary');
      const flow = text(group.flow, 64);
      if (!['login', 'identifier-first', 'reauthentication', 'registration', 'password-change', 'password-reset', 'otp-challenge', 'recovery-challenge', 'non-authentication', 'ambiguous'].includes(flow) || !Number.isSafeInteger(group.fieldCount)) throw new Error('invalid-summary');
      return { groupHandle: text(group.groupHandle), flow: flow as GroupSummary['flow'], fieldCount: group.fieldCount as number, identifier: group.identifier, password: group.password, focused: group.focused,
        ...(group.delivered === true ? { delivered: true } : {}) };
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
    const v = record(raw, ['version', 'type', 'nonce', 'groupHandle', 'context', 'definition', 'id', 'itemId', 'role', 'selectionId', 'overwrite', 'event']);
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
      if (v.type === 'manual-preview') {
        const request = parseManualPreview(raw);
        const context = await selectedContext(request.context);
        const data = record(await send(context, { type: 'manual-field' }), ['field']);
        const field = parseFieldObservation(data.field);
        const { tabId: _tab, frameId: _frame, ...document } = context;
        const preview = manual.prepare({ document, field, role: request.role, source: request.source, overwrite: request.overwrite, now: Date.now() });
        selections.set(preview.selectionId, context);
        return preview;
      }
      if (v.type === 'manual-confirm') {
        // The item ID is required. Parse it before the selection is used up.
        const confirm = parseManualConfirm(raw);
        const context = selections.get(confirm.selectionId);
        selections.delete(confirm.selectionId);
        if (!context) throw new Error('selection-unavailable');
        await selectedContext(context);
        const data = record(await send(context, { type: 'manual-field' }), ['field']);
        const { tabId: _tab, frameId: _frame, ...document } = context;
        const plan = manual.confirm(confirm.selectionId, { document, field: parseFieldObservation(data.field), now: Date.now() }, { operationId: token(), planDigest: 'pending' });
        return activate(context, plan.groupHandle, confirm.itemId, plan);
      }
      if (v.type === 'mappings-inspect') return { mappings: await mappings.inspect((await currentTab()).incognito) };
      if (v.type === 'mapping-save') {
        const tab = await currentTab();
        const definition = parseRuleDefinition(v.definition);
        const top = await chrome.webNavigation.getFrame({ tabId: tab.id!, frameId: 0 });
        if (!top || new URL(top.url).origin !== definition.rule.exactOrigin) throw new Error('mapping-origin-mismatch');
        const recipients = [...contexts.values()].filter((context) => context.tabId === tab.id && context.privateContext === tab.incognito
          && context.topOrigin === definition.rule.exactOrigin && context.frameOrigin === (definition.rule.frameOrigin ?? definition.rule.exactOrigin));
        if (recipients.length !== 1) throw new Error('mapping-frame-not-unique');
        const preview = record(await send(recipients[0]!, { type: 'preview-rule', definition }), ['state']);
        if (preview.state !== 'targeted' || !registry.matches(recipients[0]!)) throw new Error('mapping-target-not-unique');
        await mappings.save(definition, tab.incognito); await updateRules(); return { ok: true };
      }
      if (v.type === 'mapping-delete' || v.type === 'mapping-disable') {
        const privateContext = (await currentTab()).incognito;
        if (v.type === 'mapping-delete') await mappings.remove(text(v.id), privateContext);
        else await mappings.disable(text(v.id), privateContext);
        await updateRules(); return { ok: true };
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
      void refreshStatus();
      return { context, status, rules: await rulesFor(context) };
    }
    const context = registered(sender);
    if (v.type === 'diag') { record(raw, ['version', 'type', 'event']); reportDiag(context, v.event); return { ok: true }; }
    record(raw, ['version', 'type']);
    if (v.type === 'unregister') { registry.unregister(context); return { ok: true }; }
    if (v.type === 'status') return refreshStatus();
    throw new Error('unsupported-message');
  })().then(respond, () => respond({ status: 'abstained', reason: 'missing-permission' }));
  return true;
});
void broadcastStatus();
startKeepAlive(chrome.extension.inIncognitoContext, connectNow);
