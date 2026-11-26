import { DocumentLifecycle, newDocumentNonce, sameContext, chromeShadowRoot } from '../chrome/index.js';
import { collectDocument, assignFields, selectGroup } from '../detector/index.js';
import { createFiller, type PreparedFill } from '../fill/index.js';
import { SelectedFlow } from '../flows/index.js';
import { createDOMCapturePort } from '../flows/dom.js';
import { parseBrowserContext, parseFillGrant, parseFillPlan, type BrowserContext, type FillGrant, type FillOperation, type GroupAssessment } from '../contracts/index.js';
import { EXTENSION_VERSION, UNAVAILABLE, accountFlow, parseContextResponse, parseMatchesReply, parseStatus, record, text, type Status } from './protocol.js';
import { InlineControl } from './inline.js';
import { ManualSelectionSession, parseRuleDefinition, applyRuleToAssessment, resolveRule, type RuleDefinition } from '../rules/index.js';

let context: BrowserContext | null = null;
let status: Status = UNAVAILABLE;
let groups: readonly GroupAssessment[] = [];
let activeGrant: FillGrant | null = null;
let stopped = false;
let reconnecting: Promise<void> | null = null;
let bridge: chrome.runtime.Port | null = null;
const prepared = new Map<string, PreparedFill>();
const captures = new Map<string, SelectedFlow>();
const nonce = newDocumentNonce();
let rules: readonly RuleDefinition[] = [];
const manual = new ManualSelectionSession();
let manualPlan: import('../contracts/index.js').FillPlan | null = null;
const control = new InlineControl(document, () => { void openList(); }, (itemId) => { void activate(itemId); });
const lifecycle = new DocumentLifecycle({
  document,
  onChange: () => { collect(); render(); },
  onInvalidate: (reason) => {
    cancel();
    if (reason === 'page-hidden' || reason === 'destroyed' || reason === 'disconnected') {
      context = null;
      void request({ type: 'unregister' }).catch(() => {});
    }
  },
  probeShadowRoot: (element) => element === control.host ? null : chromeShadowRoot(element),
});

function resolve(handle: string) {
  collect();
  const element = lifecycle.resolve(handle);
  const group = groups.find((group) => group.fields.some((field) => field.handle === handle));
  let observation = group?.fields.find((field) => field.handle === handle);
  if (observation && manualPlan && context) observation = manual.project(manualPlan, context, observation, Date.now()) ?? undefined;
  const selectedGroup = group && manualPlan && context ? manual.projectGroup(manualPlan, context, group, Date.now(),
    (mapped) => collectDocument(document, { ...lifecycle.flush(),
      mapField: (field) => field.handle === mapped.handle ? mapped : field,
    }).find((item) => item.groupHandle === group.groupHandle)) ?? undefined : group;
  return element && observation && selectedGroup ? { element, observation, group: selectedGroup } : null;
}
const filler = createFiller({
  currentContext: () => context,
  resolve,
  isGrantActive: (grant) => activeGrant !== null && !status.locked && activeGrant.operationId === grant.operationId && activeGrant.planDigest === grant.planDigest,
  isFrameApproved: (binding) => activeGrant !== null && sameContext(activeGrant.binding, binding),
  isOwnedUI: (element) => element === control.host,
});

function collect(): void {
  const snapshot = lifecycle.flush();
  groups = collectDocument(document, snapshot);
  if (context) {
    const observed = groups;
    for (const definition of rules) {
      groups = groups.map((group) => applyRuleToAssessment(group, definition, {
        document, identity: context!, pathname: location.pathname, now: Date.now(),
        observe: (element) => observed.flatMap((item) => item.fields).find((field) => field.handle === snapshot.handleFor(element)),
        group: (field) => observed.find((item) => item.groupHandle === field.groupHandle),
        shadowRoot: chromeShadowRoot,
      }));
    }
    if (rules.length) {
      const projected = groups;
      const fields = new Map(projected.flatMap((group) => group.fields).map((field) => [field.handle, field]));
      groups = collectDocument(document, { ...snapshot, mapField: (field) => fields.get(field.handle) ?? field }).map((group) => {
        const prior = projected.find((item) => item.groupHandle === group.groupHandle);
        const original = observed.find((item) => item.groupHandle === group.groupHandle);
        return prior ? { ...group, ruleState: prior.ruleState,
          blockers: [...new Set([...group.blockers, ...prior.blockers.filter((reason) => !original?.blockers.includes(reason))])] } : group;
      });
    }
  }
}
function selection() {
  const focused = lifecycle.snapshot().focusedElement;
  return selectGroup(groups, focused && focused !== control.host ? lifecycle.snapshot().handleFor(focused) : undefined);
}
function render(): void {
  const selected = selection().group;
  const target = selected?.fields.find((field) => field.editable && field.visibleAtCollection && field.semanticRole)?.handle;
  control.render(groups.some((group) => group.selectedFlow !== 'non-authentication'), status, target ? lifecycle.resolve(target) : null);
}
function cancel(): void {
  activeGrant = null;
  for (const pending of prepared.values()) filler.cancel(pending);
  prepared.clear();
  for (const capture of captures.values()) capture.cancel();
  captures.clear();
  manual.clear(); manualPlan = null;
  control.closeList();
}
async function request(body: Record<string, unknown>): Promise<unknown> {
  return chrome.runtime.sendMessage({ version: EXTENSION_VERSION, ...body });
}
function connectDocument(): void {
  if (bridge) return;
  const port = chrome.runtime.connect({ name: 'passsman-document' });
  bridge = port;
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (bridge !== port) return;
    bridge = null;
    if (!chrome.runtime.id) {
      stopped = true; clearInterval(poll); lifecycle.destroy(); filler.destroy(); control.destroy();
    } else unavailable();
  });
  port.postMessage({ nonce });
}
async function register(): Promise<void> {
  if (reconnecting || stopped) return reconnecting ?? Promise.resolve();
  reconnecting = (async () => {
    try {
      connectDocument();
      const response = parseContextResponse(await request({ type: 'register', nonce }));
      context = response.context;
      updateStatus(response.status);
      rules = response.rules.map(parseRuleDefinition);
      collect();
      render();
    } catch { unavailable(); }
  })();
  try { await reconnecting; } finally { reconnecting = null; }
}
function unavailable(): void { status = UNAVAILABLE; context = null; cancel(); render(); }
function updateStatus(next: Status): void {
  const becameLocked = !status.locked && next.locked;
  status = next;
  // Repeated locked state may accompany a pending, value-free first request.
  if (!next.available || becameLocked) cancel();
}
/** Ask the worker for the name list. The worker picks the context from its own
 * registration of this frame. This script sends no context. */
async function openList(): Promise<void> {
  if (!status.available) { render(); return; }
  try {
    control.showMatches(parseMatchesReply(await request({ type: 'matches' })));
  } catch { unavailable(); }
}
async function activate(itemId: string): Promise<void> {
  if (!status.available) { render(); return; }
  collect();
  const selected = selection();
  if (!selected.group) { control.result(selected.reason ?? 'ambiguous-group'); return; }
  try {
    const result = record(await request({ type: 'activate', groupHandle: selected.group.groupHandle, itemId }), ['status', 'reason', 'completedHandles']);
    control.result(typeof result.reason === 'string' ? result.reason : String(result.status));
  } catch { unavailable(); }
}
function operationFor(group: GroupAssessment): FillOperation | null {
  switch (group.selectedFlow) {
    case 'login': case 'reauthentication': return 'login';
    case 'identifier-first': return 'identifier';
    case 'registration': case 'password-reset': return 'generate-new-password';
    case 'password-change': return 'change-password';
    case 'otp-challenge': return 'otp';
    default: return null;
  }
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return false;
  void (async () => {
    const v = record(raw, ['version', 'type', 'context', 'groupHandle', 'operationId', 'plan', 'grant', 'values', 'status', 'reason', 'rules', 'handle', 'definition', 'authFlow', 'expiresAt']);
    if (v.version !== EXTENSION_VERSION) throw new Error('invalid-version');
    if (v.type === 'status') {
      updateStatus(parseStatus(v.status));
      render(); return { ok: true };
    }
    if (v.type === 'invalidate') {
      context = null; cancel(); lifecycle.routeChanged();
      void register(); return { ok: true };
    }
    if (v.type === 'register-again') { await register(); return { ok: context !== null }; }
    if (!context || !sameContext(context, parseBrowserContext(v.context))) throw new Error('stale-document');
    if (v.type === 'preview-rule') {
      const definition = parseRuleDefinition(v.definition);
      const snapshot = lifecycle.flush();
      const observed = collectDocument(document, snapshot);
      const resolution = resolveRule(definition, { document, identity: context, pathname: location.pathname, now: Date.now(),
        observe: (element) => observed.flatMap((group) => group.fields).find((field) => field.handle === snapshot.handleFor(element)),
        group: (field) => observed.find((group) => group.groupHandle === field.groupHandle), shadowRoot: chromeShadowRoot });
      return { state: resolution.state };
    }
    if (v.type === 'rules') {
      if (!Array.isArray(v.rules) || v.rules.length > 100) throw new Error('invalid-rules');
      rules = v.rules.map(parseRuleDefinition); cancel(); collect(); render();
      return { ok: true };
    }
    if (v.type === 'manual-field') {
      collect();
      const focused = lifecycle.snapshot().focusedElement;
      const handle = v.handle === undefined ? (focused ? lifecycle.snapshot().handleFor(focused) : null) : text(v.handle);
      const field = groups.flatMap((group) => group.fields).find((item) => item.handle === handle);
      if (!field) throw new Error('no-selected-field');
      return { field };
    }
    if (v.type === 'collect') {
      collect();
      return { groups: groups.filter((group) => group.selectedFlow !== 'non-authentication').slice(0, 32).map((group) => ({ groupHandle: group.groupHandle, flow: group.selectedFlow, fieldCount: group.fields.length })) };
    }
    if (v.type === 'plan') {
      collect();
      const selected = selectGroup(groups, text(v.groupHandle));
      if (!selected.group) throw new Error('ambiguous-group');
      const operation = operationFor(selected.group);
      if (!operation) throw new Error('operation-unavailable');
      const assigned = assignFields(selected.group, operation);
      if (assigned.reason) throw new Error(assigned.reason);
      const { tabId: _tab, frameId: _frame, ...documentIdentity } = context;
      const plan = parseFillPlan({ groupHandle: selected.group.groupHandle, revision: selected.group.revision,
        operationId: text(v.operationId), planDigest: 'pending', document: documentIdentity,
        operation, assignments: assigned.assignments, overwrite: 'empty-only', submit: false });
      return { plan, authFlow: selected.group.selectedFlow };
    }
    if (v.type === 'capture') {
      if (status.locked || !status.available) throw new Error('vault-locked');
      const plan = parseFillPlan(v.plan);
      const grant = parseFillGrant(v.grant);
      const authFlow = accountFlow(v.authFlow);
      const expiresAt = v.expiresAt;
      if (!Number.isSafeInteger(expiresAt) || (expiresAt as number) <= Date.now() || !sameContext(context, grant.binding) ||
          plan.operationId !== grant.operationId || plan.planDigest !== grant.planDigest || plan.groupHandle !== grant.binding.groupHandle ||
          plan.revision !== grant.binding.revision || captures.has(plan.operationId)) throw new Error('stale-document');
      const selectedContext = context;
      const flow = new SelectedFlow();
      flow.select({ context, plan, flow: authFlow, itemId: grant.itemId, expiresAt: expiresAt as number });
      captures.set(plan.operationId, flow);
      try {
        return await flow.capture(createDOMCapturePort({
          currentContext: () => context,
          resolve,
          isOwnedUI: (element) => element === control.host,
          isCaptureAuthorized: (request, itemId) => captures.get(plan.operationId) === flow && status.available && !status.locked &&
            context !== null && sameContext(context, selectedContext) && itemId === grant.itemId &&
            request.operation.operationId === plan.operationId && request.operation.planDigest === plan.planDigest && (expiresAt as number) > Date.now(),
          submitCapture: async (capture, result, itemId) => {
            const values: Record<string, string> = Object.create(null) as Record<string, string>;
            try {
              for (const assignment of plan.assignments) values[assignment.handle] = text(result.captured?.[assignment.role], 4096);
              const receipt = record(await request({ type: 'capture-transfer', operationId: plan.operationId, values }), ['operationId', 'planDigest', 'pendingId']);
              if (receipt.operationId !== capture.operation.operationId || receipt.planDigest !== capture.operation.planDigest) throw new Error('capture-receipt-mismatch');
              return { operation: capture.operation, itemId, pendingId: text(receipt.pendingId) };
            } finally { for (const handle of Object.keys(values)) delete values[handle]; }
          },
        }, plan));
      } finally { captures.delete(plan.operationId); flow.cancel(); }
    }
    if (v.type === 'prepare') {
      if (!status.available) throw new Error('native-unavailable');
      const plan = parseFillPlan(v.plan);
      if (plan.operation === 'manual-single-field') {
        collect();
        const assignment = plan.assignments[0];
        const field = groups.flatMap((group) => group.fields).find((item) => item.handle === assignment?.handle);
        if (!assignment || !field || plan.assignments.length !== 1) throw new Error('invalid-manual-target');
        const preview = manual.prepare({ document: plan.document, field, role: assignment.role, source: assignment.source, overwrite: plan.overwrite, now: Date.now() });
        manual.confirm(preview.selectionId, { document: plan.document, field, now: Date.now() }, plan);
        manualPlan = plan;
      }
      const result = filler.prepare(plan);
      if (result.status === 'prepared') { prepared.set(plan.operationId, result.prepared); return { status: 'prepared' }; }
      manual.retire(plan.operationId); manualPlan = null;
      return result;
    }
    if (v.type === 'ready') {
      if (status.locked) throw new Error('vault-locked');
      const pending = prepared.get(text(v.operationId));
      if (!pending) throw new Error('stale-document');
      return filler.revalidate(pending);
    }
    if (v.type === 'commit') {
      const grant = parseFillGrant(v.grant);
      const pending = prepared.get(grant.operationId);
      if (!pending) throw new Error('stale-document');
      const valuesObject = record(v.values, pending.plan.assignments.map((assignment) => assignment.handle));
      const values: Record<string, string> = Object.create(null) as Record<string, string>;
      for (const [handle, value] of Object.entries(valuesObject)) values[handle] = text(value, 4096);
      activeGrant = grant;
      try {
        const outcome = filler.commit(pending, grant, values);
        control.result(outcome.status === 'filled' || outcome.status === 'partial' ? outcome.status : outcome.reason);
        return outcome;
      } finally {
        activeGrant = null; prepared.delete(grant.operationId);
        manual.retire(grant.operationId); manualPlan = null;
        for (const handle of Object.keys(values)) delete values[handle];
      }
    }
    if (v.type === 'cancel') {
      captures.get(text(v.operationId))?.cancel(); captures.delete(text(v.operationId));
      const pending = prepared.get(text(v.operationId));
      if (pending) { filler.cancel(pending); prepared.delete(pending.plan.operationId); }
      manual.retire(text(v.operationId)); manualPlan = null;
      return { ok: true };
    }
    throw new Error('unsupported-message');
  })().then(respond, (error: unknown) => respond({ status: 'abstained', reason: error instanceof Error ? error.message : 'invalid-message' }));
  return true;
});

window.addEventListener('pageshow', () => { if (!context) void register(); });
const poll = window.setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  if (!context) { void register(); return; }
  void request({ type: 'status' }).then((value) => { updateStatus(parseStatus(value)); render(); }).catch(unavailable);
}, 5_000);
window.addEventListener('pagehide', (event) => {
  cancel();
  if (!event.persisted) { stopped = true; clearInterval(poll); bridge?.disconnect(); bridge = null; lifecycle.destroy(); filler.destroy(); control.destroy(); }
});
lifecycle.own(control.host);
control.mount();
lifecycle.start();
void register();
