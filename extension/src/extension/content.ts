import { DocumentLifecycle, newDocumentNonce, sameContext, chromeShadowRoot } from '../chrome/index.js';
import { collectDocument, assignFields, selectGroup } from '../detector/index.js';
import { createFiller, overwriteForTargets, type PreparedFill } from '../fill/index.js';
import { exposureFailure, mutableControl, readValue, setNativeValue } from '../fill/dom.js';
import { parseBrowserContext, parseFillGrant, parseFillPlan, type BrowserContext, type FillGrant, type FillOperation, type GroupAssessment } from '../contracts/index.js';
import { EXTENSION_VERSION, UNAVAILABLE, parseContextResponse, parseStatus, record, text, type Status } from './protocol.js';
import { parseRuleDefinition, applyRuleToAssessment, resolveRule, type RuleContext, type RuleDefinition } from '../rules/index.js';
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
/** True when the worker says saved logins match this page. It lets a lone
 * identifier step count as identifier-first without identifier evidence. */
let savedLoginMatches = false;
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
const lifecycle = new DocumentLifecycle({
  document,
  onChange: () => { collect(); },
  onInvalidate: (reason) => {
    cancel();
    if (reason === 'page-hidden' || reason === 'destroyed' || reason === 'disconnected') {
      context = null;
      void request({ type: 'unregister' }).catch(() => {});
    }
  },
  probeShadowRoot: (element) => element === marks.host ? null : chromeShadowRoot(element),
});

function resolve(handle: string) {
  collect();
  const element = lifecycle.resolve(handle);
  const group = groups.find((group) => group.fields.some((field) => field.handle === handle));
  const observation = group?.fields.find((field) => field.handle === handle);
  return element && observation && group ? { element, observation, group } : null;
}
const filler = createFiller({
  currentContext: () => context,
  resolve,
  isGrantActive: (grant) => activeGrant !== null && !status.locked && activeGrant.operationId === grant.operationId && activeGrant.planDigest === grant.planDigest,
  isFrameApproved: (binding) => activeGrant !== null && sameContext(activeGrant.binding, binding),
  isOwnedUI: (element) => element === marks.host,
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
  groups = collectDocument(document, { ...snapshot, savedLoginMatches });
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
    notifyCollected();
  }
}

/** Tell the worker that the detector ran again. Debounced so a mutation storm
 * causes one planning pass, not one per mutation. */
let collectNotify: ReturnType<typeof setTimeout> | null = null;
function notifyCollected(): void {
  if (collectNotify) clearTimeout(collectNotify);
  collectNotify = setTimeout(() => { collectNotify = null; void request({ type: 'collected' }).catch(() => {}); }, 200);
}
function selection() {
  const focused = lifecycle.snapshot().focusedElement;
  return selectGroup(groups, focused ? lifecycle.snapshot().handleFor(focused) : undefined);
}
function cancel(): void {
  activeGrant = null;
  for (const pending of prepared.values()) filler.cancel(pending);
  prepared.clear();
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
      stopped = true; clearInterval(poll); lifecycle.destroy(); filler.destroy(); marks.destroy(); clearJev();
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
    } catch { unavailable(); }
  })();
  try { await reconnecting; } finally { reconnecting = null; }
}
function unavailable(): void { status = UNAVAILABLE; context = null; cancel(); clearJev(); if (collectNotify) { clearTimeout(collectNotify); collectNotify = null; } }
function updateStatus(next: Status): void {
  const becameLocked = !status.locked && next.locked;
  status = next;
  // Repeated locked state may accompany a pending, value-free first request.
  if (!next.available || becameLocked) cancel();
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
    const v = record(raw, ['version', 'type', 'context', 'groupHandle', 'operationId', 'plan', 'grant', 'values', 'status', 'reason', 'rules', 'handle', 'definition', 'payloadId', 'username', 'password', 'matches', 'value', 'overwrite']);
    if (v.version !== EXTENSION_VERSION) throw new Error('invalid-version');
    if (v.type === 'status') {
      updateStatus(parseStatus(v.status));
      return { ok: true };
    }
    if (v.type === 'invalidate') {
      context = null; cancel(); clearJev(); lifecycle.routeChanged();
      void register(); return { ok: true };
    }
    if (v.type === 'register-again') { await register(); return { ok: context !== null }; }
    if (!context || !sameContext(context, parseBrowserContext(v.context))) throw new Error('stale-document');
    if (v.type === 'identifier-matches') {
      const matches = v.matches === true;
      if (matches !== savedLoginMatches) { savedLoginMatches = matches; collect(); }
      return { ok: true };
    }
    if (v.type === 'fill-identifier') {
      // Public value only: write the username into the lone identifier field.
      const value = text(v.value, 4096);
      const overwrite = v.overwrite === true;
      collect();
      const selected = selectGroup(groups, text(v.groupHandle));
      if (!selected.group) throw new Error('ambiguous-group');
      const fieldShown = (field: { readonly visibleAtCollection: boolean; readonly visibleOnFocus?: boolean }): boolean =>
        field.visibleAtCollection || field.visibleOnFocus === true;
      if (selected.group.fields.some((field) => field.editable && fieldShown(field) && field.semanticRole === 'current-password')) throw new Error('not-identifier-only');
      // A user pick (overwrite) may use a visible-on-focus field after a focus
      // probe. Auto-fill (no overwrite) never moves focus, so it needs a field
      // that is already visible.
      const field = selected.group.fields.find((candidate) => candidate.editable && (overwrite ? fieldShown(candidate) : candidate.visibleAtCollection)
        && (candidate.semanticRole === 'username' || candidate.semanticRole === 'email-identifier'));
      if (!field) throw new Error('missing-required-role');
      const element = lifecycle.resolve(field.handle);
      if (!element) throw new Error('stale-document');
      const assignment = { handle: field.handle, role: field.semanticRole!, source: 'username' as const };
      const control = mutableControl(element, assignment);
      if (!control) throw new Error('ineligible-control');
      if (!overwrite && readValue(control) !== '') throw new Error('nonempty-field');
      if (overwrite) {
        // A pick may reveal a floating label. Focus, then re-check strict
        // exposure; restore the previous focus when it stays hidden.
        const previousFocus = document.activeElement;
        control.focus({ preventScroll: true });
        const failure = exposureFailure(element, (candidate) => candidate === marks.host);
        if (failure) {
          if (previousFocus instanceof HTMLElement && previousFocus !== control) previousFocus.focus({ preventScroll: true });
          throw new Error(failure);
        }
      } else {
        // Auto-fill never steals focus. The field is already visible.
        const failure = exposureFailure(element, (candidate) => candidate === marks.host);
        if (failure) throw new Error(failure);
      }
      setNativeValue(control, value);
      const realm = control.ownerDocument.defaultView!;
      for (const name of ['input', 'change'] as const) control.dispatchEvent(new realm.Event(name, { bubbles: true, composed: true }));
      return { status: 'filled', completedHandles: [field.handle] };
    }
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
      cancel(); collect();
      return { ok: true };
    }
    if (v.type === 'collect') {
      collect();
      // `identifier` tells the popup whether the group has a username field. `inputs` counts the
      // inputs that an Ask Jev request would send. Both are numbers and flags only.
      const candidates = buildJevPayload(document, (element) => element === marks.host);
      const shown = (field: { readonly visibleAtCollection: boolean; readonly visibleOnFocus?: boolean }): boolean =>
        field.visibleAtCollection || field.visibleOnFocus === true;
      return { groups: groups.filter((group) => group.selectedFlow !== 'non-authentication').slice(0, 32).map((group) => ({ groupHandle: group.groupHandle, flow: group.selectedFlow, fieldCount: group.fields.length,
        identifier: group.fields.some((field) => (field.semanticRole === 'username' || field.semanticRole === 'email-identifier') && field.editable && shown(field)),
        password: group.fields.some((field) => field.semanticRole === 'current-password' && field.editable && shown(field)),
        delivered: group.delivered === true,
        autoFill: group.autoFill === true,
        focused: (() => { const focused = lifecycle.snapshot().focusedElement; const handle = focused ? lifecycle.snapshot().handleFor(focused) : null; return handle !== null && group.fields.some((field) => field.handle === handle); })() })),
        inputs: candidates?.form.inputs.length ?? 0 };
    }
    if (v.type === 'jev-payload') {
      // One payload for this frame. The element handles stay in this script.
      collect();
      const payload = buildJevPayload(document, (element) => element === marks.host);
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
      jevTimer = setTimeout(() => { clearJev(); collect(); }, JEV_LIFETIME_MS);
      cancel(); collect();
      return { marked: accepted.map((rule) => ({ index: numbered(rule.element), role: rule.role as JevRole })) };
    }
    if (v.type === 'jev-clear') { clearJev(); collect(); return { ok: true }; }
    if (v.type === 'plan') {
      collect();
      const selected = selectGroup(groups, text(v.groupHandle));
      if (!selected.group) throw new Error('ambiguous-group');
      const operation = operationFor(selected.group);
      if (!operation) throw new Error('operation-unavailable');
      const assigned = assignFields(selected.group, operation);
      if (assigned.reason) throw new Error(assigned.reason);
      const { tabId: _tab, frameId: _frame, ...documentIdentity } = context;
      // Read the target values here and keep them in this script. The plan and
      // the Dux prompt carry only the boolean overwrite decision.
      const overwrite = overwriteForTargets(assigned.assignments.map((assignment) => {
        const resolved = resolve(assignment.handle);
        const control = resolved ? mutableControl(resolved.element, assignment) : null;
        return control ? readValue(control) : '';
      }));
      const plan = parseFillPlan({ groupHandle: selected.group.groupHandle, revision: selected.group.revision,
        operationId: text(v.operationId), planDigest: 'pending', document: documentIdentity,
        operation, assignments: assigned.assignments, overwrite, submit: false });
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
      const result = filler.prepare(plan);
      if (result.status === 'prepared') { prepared.set(plan.operationId, result.prepared); return { status: 'prepared' }; }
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
        marks.clear();
        return outcome;
      } finally {
        activeGrant = null; prepared.delete(grant.operationId);
        for (const handle of Object.keys(values)) delete values[handle];
      }
    }
    if (v.type === 'cancel') {
      const pending = prepared.get(text(v.operationId));
      if (pending) { filler.cancel(pending); prepared.delete(pending.plan.operationId); }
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
  void request({ type: 'status' }).then((value) => { updateStatus(parseStatus(value)); }).catch(unavailable);
}, 5_000);
window.addEventListener('pagehide', (event) => {
  cancel();
  if (!event.persisted) { stopped = true; clearInterval(poll); bridge?.disconnect(); bridge = null; lifecycle.destroy(); filler.destroy(); marks.destroy(); clearJev(); }
});
lifecycle.own(marks.host);
marks.mount();
lifecycle.start();
void register();
