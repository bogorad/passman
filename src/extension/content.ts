import { DocumentLifecycle, newDocumentNonce, sameContext, chromeShadowRoot } from '../chrome/index.js';
import { collectDocument, assignFields, selectGroup } from '../detector/index.js';
import { createFiller, type PreparedFill } from '../fill/index.js';
import type { DiagBody } from '../contracts/broker.js';
import type { MutationDetail } from '../chrome/index.js';
import { detectionBody, diagnosing, invalidationBody } from './diag.js';
import { parseBrowserContext, parseFillGrant, parseFillPlan, type BrowserContext, type FillGrant, type FillOperation, type GroupAssessment } from '../contracts/index.js';
import { EXTENSION_VERSION, UNAVAILABLE, parseContextResponse, parseCountReply, parseMatchesReply, parseStatus, record, text, type Status } from './protocol.js';
import { InlineControl } from './inline.js';
import { ManualSelectionSession, parseRuleDefinition, applyRuleToAssessment, resolveRule, type RuleContext, type RuleDefinition } from '../rules/index.js';
import { buildJevPayload } from '../jev/payload.js';
import { buildJevRules, isJevRule, persistable, type JevRole } from '../jev/roles.js';
import { JevMarks } from './jev-marks.js';

let context: BrowserContext | null = null;
let status: Status = UNAVAILABLE;
let groups: readonly GroupAssessment[] = [];
let activeGrant: FillGrant | null = null;
let stopped = false;
let reconnecting: Promise<void> | null = null;
let bridge: chrome.runtime.Port | null = null;
const prepared = new Map<string, PreparedFill>();
const nonce = newDocumentNonce();
let rules: readonly RuleDefinition[] = [];
const manual = new ManualSelectionSession();
let manualPlan: import('../contracts/index.js').FillPlan | null = null;
/** Field roles that Jev chose after a click. They live in this document only, until
 * a fill uses them and the worker saves them (see the plan reply). */
let jevRules: readonly RuleDefinition[] = [];
let jevPending: { readonly id: string; readonly elements: ReadonlyMap<number, HTMLInputElement> } | null = null;
let jevTimer: ReturnType<typeof setTimeout> | null = null;
const JEV_LIFETIME_MS = 300_000;
const marks = new JevMarks(document);
function clearJev(): void {
  jevRules = []; jevPending = null; marks.clear();
  if (jevTimer) { clearTimeout(jevTimer); jevTimer = null; }
}
const control = new InlineControl(document, () => { void openList(); }, (itemId) => { void activate(itemId); });
const lifecycle = new DocumentLifecycle({
  document,
  onChange: () => { collect(); render(); reportDetection(); },
  onMutation: (detail) => reportInvalidation('ignored', detail),
  onInvalidate: (reason, detail) => {
    reportInvalidation(reason, detail);
    cancel();
    if (reason === 'page-hidden' || reason === 'destroyed' || reason === 'disconnected') {
      context = null;
      void request({ type: 'unregister' }).catch(() => {});
    }
  },
  probeShadowRoot: (element) => element === control.host || element === marks.host ? null : chromeShadowRoot(element),
});

// ---- Diagnostics. The host turns them on in its config and tells us in the status.
// A report has fixed codes, counts and tag names. It has no label, name, id, value or URL.
let lastDetection = '';
let lastDetectionAt = 0;
let lastIgnoredAt = 0;
function sendDiag(body: DiagBody): void {
  if (!diagnosing(status, context !== null)) return;
  void request({ type: 'diag', event: body }).catch(() => {});
}
/** One summary of the selected group. Sent again only when it changes, at most every 3 s. */
function reportDetection(): void {
  if (!diagnosing(status, context !== null) || groups.length === 0) return;
  const body = detectionBody(groups, selection().group ?? groups.find((item) => item.selectedFlow !== 'non-authentication'));
  const key = JSON.stringify(body);
  const now = Date.now();
  if (key === lastDetection || now - lastDetectionAt < 3_000) return;
  lastDetection = key; lastDetectionAt = now;
  sendDiag(body);
}
const fillPending = (): boolean => prepared.size > 0 || activeGrant !== null;
/** Page changes and invalidations while a fill waits. An ignored change is reported at most every 5 s. */
function reportInvalidation(why: string, detail?: MutationDetail): void {
  if (!diagnosing(status, context !== null) || !fillPending()) return;
  const now = Date.now();
  if (why === 'ignored') { if (now - lastIgnoredAt < 5_000) return; lastIgnoredAt = now; }
  sendDiag(invalidationBody(why, detail));
}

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

/** Saved rules, with the Jev rules of this document on top. A Jev rule replaces a
 * saved rule with the same ID. */
function activeRules(): readonly RuleDefinition[] {
  return [...rules.filter((rule) => !jevRules.some((jev) => jev.id === rule.id)), ...jevRules];
}
function ruleContext(identity: BrowserContext, snapshot: ReturnType<typeof lifecycle.flush>, observed: readonly GroupAssessment[]): RuleContext {
  return {
    document, identity, pathname: location.pathname, now: Date.now(),
    observe: (element) => observed.flatMap((item) => item.fields).find((field) => field.handle === snapshot.handleFor(element)),
    group: (field) => observed.find((item) => item.groupHandle === field.groupHandle),
    shadowRoot: chromeShadowRoot,
  };
}
function collect(): void {
  const snapshot = lifecycle.flush();
  groups = collectDocument(document, snapshot);
  if (context) {
    const observed = groups;
    const active = activeRules();
    for (const definition of active) {
      groups = groups.map((group) => applyRuleToAssessment(group, definition, ruleContext(context!, snapshot, observed)));
    }
    if (active.length) {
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
  const detected = groups.some((group) => group.selectedFlow !== 'non-authentication');
  if (detected && !countAsked) { countAsked = true; refreshCount(); }
  if (!detected) resetCount();
  control.render(detected, status, target ? lifecycle.resolve(target) : null, count);
}
/** The count only decides whether the button shows. It is held in memory,
 * never stored, logged, or put in the page. */
let count: number | null = null;
let countAsked = false;
let countEpoch = 0;
function resetCount(): void { count = null; countAsked = false; countEpoch++; }
/** Ask the worker for the count of this frame. This script sends no context. */
function refreshCount(): void {
  const epoch = ++countEpoch;
  if (!status.available) { count = null; return; }
  void request({ type: 'count' }).then((value) => {
    if (epoch !== countEpoch) return;
    const reply = parseCountReply(value);
    count = 'count' in reply ? reply.count : null;
    render();
  }).catch(() => { if (epoch === countEpoch) { count = null; render(); } });
}
function cancel(): void {
  activeGrant = null;
  for (const pending of prepared.values()) filler.cancel(pending);
  prepared.clear();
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
      stopped = true; clearInterval(poll); lifecycle.destroy(); filler.destroy(); control.destroy(); marks.destroy(); clearJev();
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
      reportDetection();
    } catch { unavailable(); }
  })();
  try { await reconnecting; } finally { reconnecting = null; }
}
function unavailable(): void { status = UNAVAILABLE; context = null; resetCount(); cancel(); clearJev(); render(); }
function updateStatus(next: Status): void {
  const becameLocked = !status.locked && next.locked;
  const changed = status.available !== next.available || status.locked !== next.locked;
  status = next;
  if (changed) { count = null; if (countAsked) refreshCount(); }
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
    control.result(result.status === 'partial' || result.status === 'filled' || typeof result.reason !== 'string' ? String(result.status) : result.reason,
      result.status === 'partial' && typeof result.reason === 'string' ? result.reason : undefined);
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
    const v = record(raw, ['version', 'type', 'context', 'groupHandle', 'operationId', 'plan', 'grant', 'values', 'status', 'reason', 'rules', 'handle', 'definition', 'payloadId', 'username', 'password']);
    if (v.version !== EXTENSION_VERSION) throw new Error('invalid-version');
    if (v.type === 'status') {
      updateStatus(parseStatus(v.status));
      render(); return { ok: true };
    }
    if (v.type === 'invalidate') {
      context = null; resetCount(); cancel(); clearJev(); lifecycle.routeChanged();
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
      rules = v.rules.map(parseRuleDefinition);
      // A saved rule takes the place of the Jev rule with the same ID.
      jevRules = jevRules.filter((jev) => !rules.some((rule) => rule.id === jev.id));
      if (!jevRules.length) marks.clear();
      cancel(); collect(); render();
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
      // `identifier` tells the popup whether the group has a username field. `inputs` counts the
      // inputs that an Ask Jev request would send. Both are numbers and flags only.
      const candidates = buildJevPayload(document, (element) => element === control.host || element === marks.host);
      return { groups: groups.filter((group) => group.selectedFlow !== 'non-authentication').slice(0, 32).map((group) => ({ groupHandle: group.groupHandle, flow: group.selectedFlow, fieldCount: group.fields.length,
        identifier: group.fields.some((field) => (field.semanticRole === 'username' || field.semanticRole === 'email-identifier') && field.editable && field.visibleAtCollection) })),
        inputs: candidates?.form.inputs.length ?? 0 };
    }
    if (v.type === 'jev-payload') {
      // One payload for this frame. The element handles stay in this script.
      collect();
      const payload = buildJevPayload(document, (element) => element === control.host || element === marks.host);
      if (!payload) throw new Error('jev-no-fields');
      const id = newDocumentNonce();
      jevPending = { id, elements: payload.elements };
      return { form: payload.form, payloadId: id };
    }
    if (v.type === 'jev-apply') {
      const pending = jevPending;
      jevPending = null;
      if (!pending || pending.id !== text(v.payloadId)) throw new Error('stale-document');
      const pick = (value: unknown): HTMLInputElement | null => {
        if (value === null) return null;
        const element = typeof value === 'number' ? pending.elements.get(value) : undefined;
        if (!element) throw new Error('jev-no-fields');
        return element;
      };
      // The worker has checked these numbers against the payload. Check the page again.
      const usernameElement = pick(v.username), passwordElement = pick(v.password);
      const password = passwordElement && passwordElement.isConnected && passwordElement.type === 'password' ? passwordElement : null;
      const username = usernameElement && usernameElement.isConnected && usernameElement !== password && usernameElement.type !== 'password' && usernameElement.type !== 'search' ? usernameElement : null;
      const snapshot = lifecycle.flush();
      const raw = collectDocument(document, snapshot);
      const built = buildJevRules({ document, topOrigin: context.topOrigin, frameOrigin: context.frameOrigin, pathname: location.pathname, now: Date.now(),
        observe: (element) => raw.flatMap((group) => group.fields).find((field) => field.handle === snapshot.handleFor(element)), username, password });
      // Keep a rule only when it finds exactly the element that Jev chose.
      const accepted = built.filter((rule) => {
        const resolution = resolveRule(rule.definition, ruleContext(context!, snapshot, raw));
        return resolution.state === 'targeted' && resolution.element === rule.element;
      });
      if (!accepted.length) throw new Error('jev-no-fields');
      jevRules = accepted.map((rule) => rule.definition);
      const numbered = (element: HTMLInputElement): number => [...pending.elements].find(([, candidate]) => candidate === element)![0];
      marks.show(accepted.map((rule) => ({ element: rule.element, text: `Jev: field ${numbered(rule.element)} = ${rule.role === 'current-password' ? 'password' : 'username'}` })));
      if (jevTimer) clearTimeout(jevTimer);
      jevTimer = setTimeout(() => { clearJev(); collect(); render(); }, JEV_LIFETIME_MS);
      cancel(); collect(); render();
      return { marked: accepted.map((rule) => ({ index: numbered(rule.element), role: rule.role as JevRole })) };
    }
    if (v.type === 'jev-clear') { clearJev(); collect(); render(); return { ok: true }; }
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
        operation, assignments: assigned.assignments, overwrite: 'explicitly-approved', submit: false });
      // The fill uses Jev roles when an assigned field got its role from a Jev rule.
      const snapshot = lifecycle.flush();
      const raw = collectDocument(document, snapshot);
      const jevHandles = new Set<string>();
      for (const definition of activeRules().filter(isJevRule)) {
        const resolution = resolveRule(definition, ruleContext(context, snapshot, raw));
        if (resolution.state === 'targeted') jevHandles.add(resolution.field.handle);
      }
      const used = assigned.assignments.some((assignment) => jevHandles.has(assignment.handle));
      return { plan, authFlow: selected.group.selectedFlow, jev: { used, save: used ? jevRules.filter(persistable) : [] } };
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
        control.result(outcome.status === 'filled' || outcome.status === 'partial' ? outcome.status : outcome.reason, outcome.status === 'partial' ? outcome.reason : undefined);
        marks.clear();
        return outcome;
      } finally {
        activeGrant = null; prepared.delete(grant.operationId);
        manual.retire(grant.operationId); manualPlan = null;
        for (const handle of Object.keys(values)) delete values[handle];
      }
    }
    if (v.type === 'cancel') {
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
  if (!event.persisted) { stopped = true; clearInterval(poll); bridge?.disconnect(); bridge = null; lifecycle.destroy(); filler.destroy(); control.destroy(); marks.destroy(); clearJev(); }
});
lifecycle.own(control.host);
lifecycle.own(marks.host);
control.mount();
marks.mount();
lifecycle.start();
void register();
