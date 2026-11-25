import { ChromeFrameRegistry, sameContext } from '../chrome/index.js';
import { parseBrowserContext, parseFieldObservation, type BrowserContext, type FillAssignment, type FieldRole, type FillGrant, type FillOutcome, type FillPlan } from '../contracts/index.js';
import { ManualSelectionSession, MappingRepository, parseRuleDefinition } from '../rules/index.js';
import { validFlowPlan, type AccountFlow, type FlowReply } from '../contracts/flow-wire.js';
import { NativeClient, token } from './native.js';
import { EXTENSION_VERSION, UNAVAILABLE, accountFlow, planReply, parseOutcome, record, text, type FrameSummary, type GroupSummary, type Status, type PendingSummary } from './protocol.js';

let status: Status = UNAVAILABLE;
let associated = false;
let statusRequest: Promise<Status> | null = null;
const contexts = new Map<string, BrowserContext>();
interface ActiveOperation { context: BrowserContext; operationId: string; grantId: string | null; approved: boolean; flowPlan?: FillPlan }
interface PendingFlow { context: BrowserContext; plan: FillPlan; authFlow: AccountFlow; grantId: string; grant: FillGrant; expiresAt: number; state: 'approved' | 'generated' | 'captured'; pendingId?: string; busy: boolean; captureAuthorized: boolean }
const active = new Map<string, ActiveOperation>();
const pendingFlows = new Map<string, PendingFlow>();
const key = (context: BrowserContext): string => `${context.tabId}:${context.frameId}`;
const manual = new ManualSelectionSession();
const selections = new Map<string, BrowserContext>();
const mappingStorage = chrome.extension.inIncognitoContext ? chrome.storage.session : chrome.storage.local;
const mappings = new MappingRepository({
  read: async () => (await mappingStorage.get('passsman-mappings'))['passsman-mappings'],
  write: async (items) => mappingStorage.set({ 'passsman-mappings': items }),
});

const native = new NativeClient(() => {
  associated = false; status = UNAVAILABLE;
  active.clear();
  pendingFlows.clear();
  manual.clear(); selections.clear();
  void broadcastStatus();
});
const registry = new ChromeFrameRegistry(chrome, (context, reason) => {
  contexts.delete(key(context));
  const operation = active.get(key(context));
  if (operation?.grantId) void cancelOperation(operation);
  active.delete(key(context));
  const pending = pendingFlows.get(key(context));
  if (pending) { pendingFlows.delete(key(context)); void cancelFlow(pending); }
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
  await chrome.action.setBadgeText({ text: status.available ? (status.locked ? 'L' : '') : '!' });
  await chrome.action.setBadgeBackgroundColor({ color: status.locked ? '#8f3030' : '#205b31' });
}
async function refreshStatus(): Promise<Status> {
  if (statusRequest) return statusRequest;
  statusRequest = (async () => {
    try {
      const result = await native.request({ type: associated ? 'native-status' : 'native-associate' });
      if (result.type !== 'native-status') throw new Error('native-unavailable');
      associated = true;
      const locked = result.lock.locked || (result.lock.expiresAt !== null && result.lock.expiresAt <= Date.now());
      const becameLocked = !status.locked && locked;
      status = { available: true, locked, expiresAt: result.lock.expiresAt, code: locked ? 'vault-locked' : 'unlocked' };
      if (status.locked) {
        pendingFlows.clear();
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
async function cancelFlow(flow: PendingFlow): Promise<void> {
  await native.requestFlow({ action: 'cancel', context: flow.context, operation: identity(flow.plan), grantId: flow.grantId }).catch(() => {});
}
async function cancelOperation(operation: ActiveOperation): Promise<void> {
  if (!operation.grantId) return;
  if (operation.flowPlan) await native.requestFlow({ action: 'cancel', context: operation.context, operation: identity(operation.flowPlan), grantId: operation.grantId }).catch(() => {});
  else await native.request({ type: 'native-cancel', grantId: operation.grantId }).catch(() => {});
}
function acceptPending(flow: PendingFlow, reply: FlowReply): void {
  if (reply.authFlow !== flow.authFlow || reply.state !== 'pending' || !reply.pendingId || reply.expiresAt <= Date.now() ||
      (flow.pendingId !== undefined && flow.pendingId !== reply.pendingId)) throw new Error('invalid-pending-receipt');
  flow.pendingId = reply.pendingId;
  flow.expiresAt = Math.min(flow.expiresAt, reply.expiresAt);
}
function liveFlow(flow: PendingFlow): void {
  if (pendingFlows.get(key(flow.context)) !== flow || !registry.matches(flow.context) || status.locked || !status.available) throw new Error('stale-document');
  if (flow.expiresAt <= Date.now()) throw new Error('pending-flow-expired');
}
async function activate(context: BrowserContext, groupHandle: string, manualPlan?: FillPlan): Promise<FillOutcome> {
  if (active.has(key(context))) return { status: 'abstained', reason: 'operation-in-progress' };
  if (pendingFlows.has(key(context))) return { status: 'abstained', reason: 'pending-flow-exists' };
  const operation: ActiveOperation = { context, operationId: manualPlan?.operationId ?? token(), grantId: null, approved: false };
  let retained = false;
  active.set(key(context), operation);
  const fresh = (): void => {
    if (active.get(key(context)) !== operation || !registry.matches(context)) throw new Error('stale-document');
  };
  try {
    const state = await refreshStatus();
    if (!state.available) throw new Error('native-unavailable');
    fresh();
    const selected = manualPlan ? null : planReply(await send(context, { type: 'plan', groupHandle, operationId: operation.operationId }));
    let plan = manualPlan ?? selected!.plan;
    if (plan.operationId !== operation.operationId || plan.groupHandle !== groupHandle || !sameContext(context, { ...plan.document, tabId: context.tabId, frameId: context.frameId })) throw new Error('stale-document');
    plan = { ...plan, planDigest: await digest(plan) };
    fresh();
    const prepared = record(await send(context, { type: 'prepare', plan }), ['status', 'reason']);
    if (prepared.status !== 'prepared') throw new Error(typeof prepared.reason === 'string' ? prepared.reason : 'changed-target');
    fresh();
    if (plan.operation === 'generate-new-password' || plan.operation === 'change-password') {
      const authFlow = accountFlow(selected?.authFlow);
      if (!validFlowPlan(plan, authFlow, 'generate')) throw new Error('unsupported-flow');
      operation.flowPlan = plan;
      const approval = await native.requestFlow({ action: 'prepare', context, plan, authFlow, purpose: 'generate' });
      if (approval.type !== 'native-flow-approved') throw new Error(approval.type === 'native-error' ? approval.code : 'approval-declined');
      operation.grantId = approval.grantId;
      await approvalState();
      operation.approved = true;
      fresh();
      if (!grantMatches(approval.grant, context, plan) || approval.flow.authFlow !== authFlow || approval.flow.expiresAt <= Date.now()) throw new Error('stale-document');
      const ready = record(await send(context, { type: 'ready', operationId: plan.operationId }), ['status', 'reason']);
      if (ready.status !== 'prepared') throw new Error(typeof ready.reason === 'string' ? ready.reason : 'changed-target');
      fresh();
      const generated = await native.requestFlow({ action: 'generate', context, operation: identity(plan), grantId: approval.grantId });
      fresh();
      if (generated.type !== 'native-flow-generated') throw new Error(generated.type === 'native-error' ? generated.code : 'generation-unavailable');
      if (!grantMatches(generated.grant, context, plan) || generated.grant.state !== 'reserved') throw new Error('stale-document');
      const pending: PendingFlow = { context, plan, authFlow, grantId: approval.grantId, grant: generated.grant,
        expiresAt: approval.flow.expiresAt, state: 'generated', busy: false, captureAuthorized: false };
      acceptPending(pending, generated.flow);
      // Host confirms encrypted pending storage before this exact-document delivery.
      pendingFlows.set(key(context), pending); retained = true;
      return parseOutcome(await send(context, { type: 'commit', grant: generated.grant, values: generated.values }));
    }
    const approval = await native.request({ type: 'native-approve', context, plan });
    if (approval.type !== 'native-approved') throw new Error(approval.type === 'native-error' ? approval.code : 'approval-declined');
    operation.grantId = approval.grantId;
    await approvalState();
    operation.approved = true;
    fresh();
    if (!grantMatches(approval.grant, context, plan)) throw new Error('stale-document');
    const ready = record(await send(context, { type: 'ready', operationId: plan.operationId }), ['status', 'reason']);
    if (ready.status !== 'prepared') throw new Error(typeof ready.reason === 'string' ? ready.reason : 'changed-target');
    fresh();
    const released = await native.request({ type: 'native-release', context,
      operation: { operationId: plan.operationId, planDigest: plan.planDigest }, grantId: approval.grantId });
    fresh();
    if (released.type !== 'native-released') throw new Error(released.type === 'native-error' ? released.code : 'approval-declined');
    if (!grantMatches(released.grant, context, plan) || released.grant.state !== 'reserved') throw new Error('stale-document');
    // The only secret-bearing browser message has one exact document target.
    return parseOutcome(await send(context, { type: 'commit', grant: released.grant, values: released.values }));
  } catch (error) {
    return { status: 'abstained', reason: error instanceof Error && /^[a-z][a-z0-9-]{0,95}$/.test(error.message) ? error.message : 'native-unavailable' };
  } finally {
    if (active.get(key(context)) === operation) active.delete(key(context));
    if (operation.grantId && !retained) void cancelOperation(operation);
    void send(context, { type: 'cancel', operationId: operation.operationId }).catch(() => {});
  }
}
async function capture(context: BrowserContext, groupHandle: string): Promise<{ status: string; reason?: string }> {
  if (active.has(key(context))) return { status: 'abstained', reason: 'operation-in-progress' };
  const operation: ActiveOperation = { context, operationId: token(), grantId: null, approved: false };
  active.set(key(context), operation);
  let flow = pendingFlows.get(key(context));
  let ownsFlow = false;
  try {
    await refreshStatus();
    if (!status.available) throw new Error('native-unavailable');
    if (active.get(key(context)) !== operation || !registry.matches(context)) throw new Error('stale-document');
    if (flow) {
      liveFlow(flow);
      if (flow.busy || flow.state !== 'generated' || flow.plan.groupHandle !== groupHandle) throw new Error('pending-flow-exists');
    } else {
      const selected = planReply(await send(context, { type: 'plan', groupHandle, operationId: operation.operationId }));
      let plan = selected.plan;
      const authFlow = accountFlow(selected.authFlow);
      if (plan.operationId !== operation.operationId || plan.groupHandle !== groupHandle ||
          !sameContext(context, { ...plan.document, tabId: context.tabId, frameId: context.frameId }) || !validFlowPlan(plan, authFlow, 'capture')) throw new Error('stale-document');
      plan = { ...plan, planDigest: await digest(plan) };
      operation.flowPlan = plan;
      const approval = await native.requestFlow({ action: 'prepare', context, plan, authFlow, purpose: 'capture' });
      if (approval.type !== 'native-flow-approved') throw new Error(approval.type === 'native-error' ? approval.code : 'approval-declined');
      operation.grantId = approval.grantId;
      await approvalState();
      operation.approved = true;
      if (active.get(key(context)) !== operation || !registry.matches(context) || !grantMatches(approval.grant, context, plan) ||
          approval.flow.authFlow !== authFlow || approval.flow.expiresAt <= Date.now()) throw new Error('stale-document');
      flow = { context, plan, authFlow, grantId: approval.grantId, grant: approval.grant, expiresAt: approval.flow.expiresAt,
        state: 'approved', busy: false, captureAuthorized: false };
      pendingFlows.set(key(context), flow);
    }
    flow.busy = true; flow.captureAuthorized = true; ownsFlow = true;
    const result = record(await send(context, { type: 'capture', plan: flow.plan, authFlow: flow.authFlow, grant: flow.grant, expiresAt: flow.expiresAt }), ['status', 'pendingId', 'reason']);
    liveFlow(flow);
    if (result.status !== 'candidate' || result.pendingId !== flow.pendingId || pendingFlows.get(key(context))?.state !== 'captured') throw new Error(typeof result.reason === 'string' ? result.reason : 'capture-transfer-failed');
    return { status: 'flow-pending' };
  } catch (error) {
    if (flow && ownsFlow) {
      if (pendingFlows.get(key(context)) === flow) pendingFlows.delete(key(context));
      void cancelFlow(flow);
    }
    else if (operation.grantId) void cancelOperation(operation);
    return { status: 'abstained', reason: error instanceof Error && /^[a-z][a-z0-9-]{0,95}$/.test(error.message) ? error.message : 'capture-transfer-failed' };
  } finally {
    if (flow && ownsFlow) { flow.captureAuthorized = false; flow.busy = false; }
    if (active.get(key(context)) === operation) active.delete(key(context));
  }
}

async function captureTransfer(context: BrowserContext, operationId: string, input: unknown): Promise<Record<string, string>> {
  const flow = pendingFlows.get(key(context));
  if (!flow || flow.plan.operationId !== operationId || !flow.busy || !flow.captureAuthorized) throw new Error('capture-not-approved');
  liveFlow(flow);
  // The approval permits one extraction and one immediate transfer only.
  flow.captureAuthorized = false;
  const raw = record(input, flow.plan.assignments.map((assignment) => assignment.handle));
  const values: Record<string, string> = Object.create(null) as Record<string, string>;
  try {
    for (const assignment of flow.plan.assignments) values[assignment.handle] = text(raw[assignment.handle], 4096);
    const response = await native.requestFlow({ action: 'capture', context, operation: identity(flow.plan), grantId: flow.grantId, values });
    liveFlow(flow);
    if (response.type !== 'native-flow-captured') throw new Error(response.type === 'native-error' ? response.code : 'capture-transfer-failed');
    acceptPending(flow, response.flow); flow.state = 'captured';
    return { ...identity(flow.plan), pendingId: flow.pendingId! };
  } finally { for (const handle of Object.keys(values)) delete values[handle]; }
}

async function decide(context: BrowserContext, groupHandle: string, decision: unknown, outcome: unknown): Promise<{ status: string; reason?: string }> {
  const flow = pendingFlows.get(key(context));
  if (!flow || flow.plan.groupHandle !== groupHandle) return { status: 'abstained', reason: 'pending-flow-expired' };
  let ownsFlow = false;
  try {
    await refreshStatus(); liveFlow(flow);
    if (flow.busy || active.has(key(context))) throw new Error('operation-in-progress');
    if ((decision !== 'save' && decision !== 'update' && decision !== 'discard') || outcome !== 'outcome-unknown') throw new Error('invalid-decision');
    if (decision !== 'discard' && (flow.state !== 'captured' || (decision === 'save') !== (flow.authFlow === 'registration'))) throw new Error('invalid-decision');
    flow.busy = true; ownsFlow = true;
    const response = await native.requestFlow({ action: 'decide', context, operation: identity(flow.plan), grantId: flow.grantId, decision, outcome });
    liveFlow(flow);
    if (response.type !== 'native-flow-decided') throw new Error(response.type === 'native-error' ? response.code : 'save-rejected-or-unknown');
    if (response.flow.pendingId !== flow.pendingId || response.flow.authFlow !== flow.authFlow ||
        (response.flow.state !== 'discarded' && (decision === 'discard' || response.flow.state !== 'committed'))) throw new Error('invalid-pending-receipt');
    return { status: response.flow.state === 'discarded' ? 'flow-discarded' : 'flow-saved' };
  } catch (error) {
    return { status: 'abstained', reason: error instanceof Error && /^[a-z][a-z0-9-]{0,95}$/.test(error.message) ? error.message : 'save-rejected-or-unknown' };
  } finally {
    if (ownsFlow) {
      if (pendingFlows.get(key(context)) === flow) pendingFlows.delete(key(context));
      void cancelFlow(flow);
    }
  }
}

async function sendRules(context: BrowserContext): Promise<void> {
  const items = await mappings.inspect(context.privateContext);
  if (registry.matches(context)) await send(context, { type: 'rules', rules: items.map((item) => item.definition) });
}
async function updateRules(): Promise<void> {
  await Promise.allSettled([...contexts.values()].map(sendRules));
}
async function snapshot(): Promise<{ status: Status; frames: readonly FrameSummary[]; pending: readonly PendingSummary[] }> {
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
  const pending: PendingSummary[] = [];
  for (const [id, flow] of pendingFlows) {
    if (flow.expiresAt <= Date.now() || !registry.matches(flow.context)) { pendingFlows.delete(id); void cancelFlow(flow); continue; }
    if (flow.context.tabId === tab.id && flow.context.privateContext === tab.incognito && flow.state !== 'approved') pending.push({
      context: flow.context, operationId: flow.plan.operationId, groupHandle: flow.plan.groupHandle, authFlow: flow.authFlow, state: flow.state, expiresAt: flow.expiresAt,
    });
  }
  return { status, frames: result, pending };
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false;
  void (async () => {
    const v = record(raw, ['version', 'type', 'nonce', 'groupHandle', 'context', 'role', 'selectionId', 'definition', 'id', 'overwrite', 'operationId', 'values', 'decision', 'outcome']);
    if (v.version !== EXTENSION_VERSION) throw new Error('invalid-version');
    if (isPopup(sender)) {
      if (v.type === 'snapshot') return snapshot();
      if (v.type === 'activate') return activate(await selectedContext(v.context), text(v.groupHandle));
      if (v.type === 'capture') return capture(await selectedContext(v.context), text(v.groupHandle));
      if (v.type === 'flow-decide') return decide(await selectedContext(v.context), text(v.groupHandle), v.decision, v.outcome);
      if (v.type === 'manual-preview') {
        const context = await selectedContext(v.context);
        const role = text(v.role) as FieldRole;
        const sources: Partial<Record<FieldRole, FillAssignment['source']>> = { username: 'username', 'email-identifier': 'username', 'current-password': 'saved-password', otp: 'otp' };
        const source = sources[role];
        if (!source) throw new Error('unsupported-role');
        const overwrite = v.overwrite;
        if (overwrite !== 'empty-only' && overwrite !== 'explicitly-approved') throw new Error('invalid-overwrite');
        const data = record(await send(context, { type: 'manual-field' }), ['field']);
        const field = parseFieldObservation(data.field);
        const { tabId: _tab, frameId: _frame, ...document } = context;
        const preview = manual.prepare({ document, field, role, source, overwrite, now: Date.now() });
        selections.set(preview.selectionId, context);
        return preview;
      }
      if (v.type === 'manual-confirm') {
        const id = text(v.selectionId);
        const context = selections.get(id);
        selections.delete(id);
        if (!context) throw new Error('selection-unavailable');
        await selectedContext(context);
        const data = record(await send(context, { type: 'manual-field' }), ['field']);
        const { tabId: _tab, frameId: _frame, ...document } = context;
        const plan = manual.confirm(id, { document, field: parseFieldObservation(data.field), now: Date.now() }, { operationId: token(), planDigest: 'pending' });
        return activate(context, plan.groupHandle, plan);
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
      void refreshStatus();
      return { context, status, rules: (await mappings.inspect(context.privateContext)).map((item) => item.definition) };
    }
    const context = registered(sender);
    if (v.type === 'capture-transfer') {
      record(raw, ['version', 'type', 'operationId', 'values']);
      return captureTransfer(context, text(v.operationId), v.values);
    }
    record(raw, ['version', 'type', 'groupHandle']);
    if (v.type === 'unregister') { registry.unregister(context); return { ok: true }; }
    if (v.type === 'status') return refreshStatus();
    if (v.type === 'activate') return activate(context, text(v.groupHandle));
    throw new Error('unsupported-message');
  })().then(respond, () => respond({ status: 'abstained', reason: 'missing-permission' }));
  return true;
});
void broadcastStatus();
