import { ChromeFrameRegistry, canonicalWebOrigin, frameUrlWithoutFragment, sameContext } from '../chrome/index.js';
import { parseBrowserContext, parseFieldObservation, type BrowserContext, type FillGrant, type FillOutcome, type FillPlan } from '../contracts/index.js';
import { ManualSelectionSession, MappingRepository, parseRuleDefinition } from '../rules/index.js';
import { FocusTracker, answerActiveOrigin } from './active-origin.js';
import { BADGE_COLOR, BadgeScheduler, badgeText } from './badge.js';
import { NativeClient, token } from './native.js';
import { Reconnector, startKeepAlive } from './reconnect.js';
import {
  EXTENSION_VERSION, UNAVAILABLE, assertFillable, assertListed, parseContentActivate, parseContentCount, parseContentMatches, parseOutcome, parseManualConfirm, parseManualPreview, parsePopupActivate, parsePopupMatches, planReply, record, reportFill, text,
  type CountReply, type FrameSummary,type GroupSummary, type MatchesReply, type PopupSnapshot, type Status,
} from './protocol.js';

let status: Status = UNAVAILABLE;
let associated = false;
let statusRequest: Promise<Status> | null = null;
const contexts = new Map<string, BrowserContext>();
interface ActiveOperation { context: BrowserContext; operationId: string; grantId: string | null; approved: boolean; flowPlan?: FillPlan }
const active = new Map<string, ActiveOperation>();
const manual = new ManualSelectionSession();
const selections = new Map<string, BrowserContext>();
const key = (context: BrowserContext): string => `${context.tabId}:${context.frameId}`;
const mappingStorage = chrome.extension.inIncognitoContext ? chrome.storage.session : chrome.storage.local;
const mappings = new MappingRepository({
  read: async () => (await mappingStorage.get('passsman-mappings'))['passsman-mappings'],
  write: async (items) => mappingStorage.set({ 'passsman-mappings': items }),
});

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
}, (query) => answerActiveOrigin(query, focus));
const registry = new ChromeFrameRegistry(chrome, (context, reason) => {
  contexts.delete(key(context));
  if (context.frameId === 0) badges.schedule(context.tabId);
  const operation = active.get(key(context));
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
  // Only a real change re-badges. Badge refresh itself asks for status.
  const next = `${status.available}:${status.locked}`;
  if (next === badgeStatus) return;
  badgeStatus = next;
  for (const context of contexts.values()) if (context.frameId === 0) badges.schedule(context.tabId);
}
let badgeStatus = '';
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
chrome.tabs.onRemoved.addListener((tabId) => badges.forget(tabId));
async function refreshStatus(): Promise<Status> {
  if (statusRequest) return statusRequest;
  statusRequest = (async () => {
    try {
      const result = await native.request({ type: associated ? 'native-status' : 'native-associate' });
      if (result.type !== 'native-status') throw new Error('native-unavailable');
      associated = true;
      reconnector.success();
      const locked = result.lock.locked || (result.lock.expiresAt !== null && result.lock.expiresAt <= Date.now());
      const becameLocked = !status.locked && locked;
      status = { available: true, locked, expiresAt: result.lock.expiresAt, code: locked ? 'vault-locked' : 'unlocked' };
      if (status.locked) {
        for (const [id, operation] of active) if (becameLocked || operation.approved) active.delete(id);
      }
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
/** Ask the host how many saved logins match this frame URL. Only a number
 * comes back. It is never stored or logged. */
async function count(context: BrowserContext): Promise<CountReply> {
  try {
    const state = await refreshStatus();
    if (!state.available) return { code: 'native-unavailable' };
    if (!registry.matches(context)) return { code: 'stale-document' };
    if (state.locked) return { code: 'vault-locked' };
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
  try {
    const state = await refreshStatus();
    if (!state.available) throw new Error('native-unavailable');
    fresh();
    const listed = await matches(context);
    assertListed(listed, itemId);
    fresh();
    const selected = manualPlan ? null : planReply(await send(context, { type: 'plan', groupHandle, operationId: operation.operationId }));
    let plan = manualPlan ?? selected!.plan;
    if (plan.operationId !== operation.operationId || plan.groupHandle !== groupHandle || !sameContext(context, { ...plan.document, tabId: context.tabId, frameId: context.frameId })) throw new Error('stale-document');
    // Version 1 fills saved logins and manual single fields. Password creation and change are not offered.
    assertFillable(plan.operation);
    plan = { ...plan, planDigest: await digest(plan) };
    fresh();
    const prepared = record(await send(context, { type: 'prepare', plan }), ['status', 'reason']);
    if (prepared.status !== 'prepared') throw new Error(typeof prepared.reason === 'string' ? prepared.reason : 'changed-target');
    fresh();
    // The host asks Dux Shell outside Chrome. Nothing is filled before it answers.
    const approval = await native.request({ type: 'native-approve', context, plan, itemId, frameUrl: await frameUrl(context) });
    if (approval.type !== 'native-approved') throw new Error(approval.type === 'native-error' ? approval.code : 'approval-declined');
    operation.grantId = approval.grantId;
    await approvalState();
    operation.approved = true;
    fresh();
    if (!grantMatches(approval.grant, context, plan)) throw new Error('stale-document');
    const ready = record(await send(context, { type: 'ready', operationId: plan.operationId }), ['status', 'reason']);
    if (ready.status !== 'prepared') throw new Error(typeof ready.reason === 'string' ? ready.reason : 'changed-target');
    fresh();
    const released = await native.request({ type: 'native-release', context, frameUrl: await frameUrl(context),
      operation: { operationId: plan.operationId, planDigest: plan.planDigest }, grantId: approval.grantId });
    fresh();
    if (released.type !== 'native-released') throw new Error(released.type === 'native-error' ? released.code : 'approval-declined');
    if (!grantMatches(released.grant, context, plan) || released.grant.state !== 'reserved') throw new Error('stale-document');
    // The only secret-bearing browser message has one exact document target.
    const outcome = parseOutcome(await send(context, { type: 'commit', grant: released.grant, values: released.values }));
    // Tell the host what was written. It copies the one-time code only after a
    // written password. The report is sent before the grant is cancelled below.
    await reportFill((body) => native.request(body), approval.grantId, outcome);
    return outcome;
  } catch (error) {
    return { status: 'abstained', reason: error instanceof Error && SAFE_CODE.test(error.message) ? error.message : 'native-unavailable' };
  } finally {
    if (active.get(key(context)) === operation) active.delete(key(context));
    if (operation.grantId) void cancelOperation(operation);
    void send(context, { type: 'cancel', operationId: operation.operationId }).catch(() => {});
  }
}
async function sendRules(context: BrowserContext): Promise<void> {
  const items = await mappings.inspect(context.privateContext);
  if (registry.matches(context)) await send(context, { type: 'rules', rules: items.map((item) => item.definition) });
}
async function updateRules(): Promise<void> {
  await Promise.allSettled([...contexts.values()].map(sendRules));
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
    try {
      const data = record(await send(context, { type: 'collect' }), ['groups']);
      if (!Array.isArray(data.groups) || data.groups.length > 32) continue;
      const groups: GroupSummary[] = data.groups.map((input) => {
        const group = record(input, ['groupHandle', 'flow', 'fieldCount']);
        const flow = text(group.flow, 64);
        if (!['login', 'identifier-first', 'reauthentication', 'registration', 'password-change', 'password-reset', 'otp-challenge', 'recovery-challenge', 'non-authentication', 'ambiguous'].includes(flow) || !Number.isSafeInteger(group.fieldCount)) throw new Error('invalid-summary');
        return { groupHandle: text(group.groupHandle), flow: flow as GroupSummary['flow'], fieldCount: group.fieldCount as number };
      });
      result.push({ context, groups });
    } catch { /* A disappearing frame is omitted; it cannot receive a fill. */ }
  }
  return { status, frames: result };
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false;
  void (async () => {
    const v = record(raw, ['version', 'type', 'nonce', 'groupHandle', 'context', 'definition', 'id', 'itemId', 'role', 'selectionId', 'overwrite']);
    if (v.version !== EXTENSION_VERSION) throw new Error('invalid-version');
    if (isPopup(sender)) {
      if (v.type === 'snapshot') return snapshot();
      if (v.type === 'matches') return matches(await selectedContext(parsePopupMatches(raw)));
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
      if (previous && previous.documentId === sender.documentId && previous.registeredNonce === v.nonce && previous.privateContext === sender.tab?.incognito) return { context: previous, status, rules: (await mappings.inspect(previous.privateContext)).map((item) => item.definition) };
      const context = await registry.registerSender(sender, text(v.nonce, 128));
      contexts.set(key(context), context);
      if (context.frameId === 0) badges.schedule(context.tabId);
      void refreshStatus();
      return { context, status, rules: (await mappings.inspect(context.privateContext)).map((item) => item.definition) };
    }
    const context = registered(sender);
    // A content script never supplies a context. The worker uses the one it
    // registered for this sender frame and document.
    if (v.type === 'matches') { parseContentMatches(raw); return matches(context); }
    if (v.type === 'count') { parseContentCount(raw); return count(context); }
    if (v.type === 'activate') {
      const picked = parseContentActivate(raw);
      return activate(context, picked.groupHandle, picked.itemId);
    }
    record(raw, ['version', 'type']);
    if (v.type === 'unregister') { registry.unregister(context); return { ok: true }; }
    if (v.type === 'status') return refreshStatus();
    throw new Error('unsupported-message');
  })().then(respond, () => respond({ status: 'abstained', reason: 'missing-permission' }));
  return true;
});
void broadcastStatus();
startKeepAlive(chrome.extension.inIncognitoContext, connectNow);
