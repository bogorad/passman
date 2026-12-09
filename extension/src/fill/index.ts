import {
  parseFillGrant, parseFillPlan,
  type BrowserContext, type FieldObservation, type FillAssignment,
  type FillGrant, type FillOutcome, type FillPlan, type GroupAssessment,
} from "../contracts/index.js";
import { exposureFailure, frameExposureFailure, mutableControl, readValue, setNativeValue } from "./dom.js";

/** All callbacks are extension-owned. A syntactically valid grant is not authority. */
export interface FillAdapter {
  currentContext(): BrowserContext | null;
  /** Drain mutation records and return the current assessment, never a cached role. */
  resolve(handle: string): { element: Element; observation: FieldObservation; group: GroupAssessment } | null;
  /** Consult the local registry populated by direct host-approved delivery. */
  isGrantActive(grant: FillGrant): boolean;
  /** Required for a cross-origin recipient; both exact origins must be host-approved. */
  isFrameApproved?(binding: FillGrant["binding"]): boolean;
  /** Match retained object identity, never page tags, IDs or attributes. */
  isOwnedUI?(element: Element): boolean;
  /** Browser adapter proof of the full embedding chain when same-origin DOM access is unavailable. */
  isFrameExposed?(context: BrowserContext): boolean;
  now?(): number;
}

export type FillValues = Readonly<Partial<Record<FillAssignment["source"], string>>>;
export type HandleValues = Readonly<Record<string, string>>;
export interface PreparedFill { readonly plan: FillPlan; readonly token: object }
export type PrepareResult = { status: "prepared"; prepared: PreparedFill } | { status: "abstained"; reason: string };
export type RevalidateResult = { status: "prepared" } | { status: "abstained"; reason: string };

/** Narrow native handle payload into source values only after exact assignment validation. */
export function valuesForPlan(plan: FillPlan, payload: HandleValues): FillValues | null {
  if (Object.keys(payload).length !== plan.assignments.length || Object.keys(payload).some(handle => !plan.assignments.some(a => a.handle === handle))) return null;
  const values: Partial<Record<FillAssignment["source"], string>> = {};
  const slots = plan.assignments.filter(a => a.role === "otp-slot");
  for (const assignment of plan.assignments) {
    const value = payload[assignment.handle];
    if (typeof value !== "string" || !value.length || value.length > 4096) return null;
    if (assignment.role === "otp-slot") { if (!/^[0-9]$/.test(value)) return null; continue; }
    if (values[assignment.source] !== undefined && values[assignment.source] !== value) return null;
    values[assignment.source] = value;
  }
  if (slots.length) values.otp = slots.map(a => payload[a.handle]).join("");
  return values;
}

interface Target {
  assignment: FillAssignment;
  element: Element;
  root: Node;
  nativeForm: HTMLFormElement | null;
  observation: FieldObservation;
  baseline: string;
  expected: string;
  written: boolean;
  action: string | null;
  submitters: readonly { element: Element; action: string | null; method: string | null; target: string | null }[];
}
interface Pending { plan: FillPlan; targets: Target[]; expiresAt: number; timer: ReturnType<typeof setTimeout> | null }

export function exactOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value ? value : null;
  } catch { return null; }
}

export function sameDocument(a: BrowserContext | FillPlan["document"], b: FillPlan["document"]): boolean {
  return a.documentId === b.documentId && a.registeredNonce === b.registeredNonce &&
    a.navigationEpoch === b.navigationEpoch && a.topOrigin === b.topOrigin &&
    a.frameOrigin === b.frameOrigin && a.privateContext === b.privateContext;
}

/** Shared by planners and the commit guard; manual mode cannot reverse roles. */
export function assignmentAllowed(assignment: FillAssignment): boolean {
  switch (assignment.source) {
    case "username": return assignment.role === "username" || assignment.role === "email-identifier";
    case "saved-password": return assignment.role === "current-password";
    case "generated-password": return assignment.role === "new-password" || assignment.role === "confirm-new-password";
    case "otp": return assignment.role === "otp" || assignment.role === "otp-slot";
  }
}

export function planFailure(plan: FillPlan): string | null {
  if (!exactOrigin(plan.document.topOrigin) || !exactOrigin(plan.document.frameOrigin)) return "unverified-origin";
  if (!plan.assignments.length || new Set(plan.assignments.map(a => a.handle)).size !== plan.assignments.length) return "invalid-assignments";
  if (!plan.assignments.every(assignmentAllowed)) return "forbidden-role";
  const count = (source: FillAssignment["source"]) => plan.assignments.filter(a => a.source === source).length;
  if (count("username") > 1 || count("saved-password") > 1) return "duplicate-source-target";
  if (plan.operation === "manual-single-field") return plan.assignments.length === 1 && plan.assignments[0]?.role !== "otp-slot" ? null : "invalid-manual-target";
  const sources = new Set(plan.assignments.map(a => a.source));
  switch (plan.operation) {
    case "identifier": return sources.size === 1 && sources.has("username") ? null : "operation-role-mismatch";
    case "login": return sources.has("saved-password") && [...sources].every(s => s === "username" || s === "saved-password") ? null : "operation-role-mismatch";
    case "generate-new-password":
      if (!sources.has("generated-password") || [...sources].some(s => s !== "generated-password" && s !== "username")) return "operation-role-mismatch";
      break;
    case "change-password":
      if (!sources.has("saved-password") || !sources.has("generated-password") || sources.has("otp")) return "operation-role-mismatch";
      break;
    case "otp":
      if (sources.size !== 1 || !sources.has("otp")) return "operation-role-mismatch";
      return plan.assignments.every(a => a.role === "otp-slot") || (plan.assignments.length === 1 && plan.assignments[0]?.role === "otp") ? null : "mixed-otp-targets";
  }
  return plan.assignments.filter(a => a.role === "new-password").length === 1 &&
    plan.assignments.filter(a => a.role === "confirm-new-password").length <= 1 ? null : "invalid-new-password-pair";
}

/** A list fill replaces the current field values. The Dux warning is set only
 * when at least one target field already holds a value; the content script
 * reads the values and sends only this decision. */
export function overwriteForTargets(values: readonly string[]): FillPlan["overwrite"] {
  return values.some(value => value !== "") ? "explicitly-approved" : "empty-only";
}

export function createFiller(adapter: FillAdapter) {
  const pending = new Map<object, Pending>();
  const used = new Map<string, number>();
  const now = () => adapter.now?.() ?? Date.now();
  const prune = () => {
    const time = now();
    for (const [token, operation] of pending) if (operation.expiresAt <= time) retire(token, operation);
    for (const [id, expiry] of used) if (expiry <= time) used.delete(id);
  };
  const retire = (token: object, operation: Pending) => {
    if (operation.timer !== null) clearTimeout(operation.timer);
    operation.timer = null;
    for (const target of operation.targets) { target.baseline = ""; target.expected = ""; }
    operation.targets.length = 0;
    pending.delete(token);
  };

  function prepare(input: FillPlan): PrepareResult {
    prune();
    let plan: FillPlan;
    try { plan = parseFillPlan(input); } catch { return { status: "abstained", reason: "invalid-plan" }; }
    const failure = planFailure(plan);
    if (failure) return { status: "abstained", reason: failure };
    const context = adapter.currentContext();
    if (!context || !sameDocument(context, plan.document)) return { status: "abstained", reason: "stale-document" };
    if (used.has(plan.operationId) || [...pending.values()].some(p => p.plan.operationId === plan.operationId)) return { status: "abstained", reason: "replayed-operation" };
    if (pending.size >= 16 || used.size >= 256) return { status: "abstained", reason: "operation-limit" };
    const targets: Target[] = [];
    for (const assignment of plan.assignments) {
      const resolved = adapter.resolve(assignment.handle);
      if (!resolved) return { status: "abstained", reason: "changed-target" };
      const { element, observation } = resolved;
      const control = mutableControl(element, assignment);
      if (!control) return { status: "abstained", reason: "unsupported-control" };
      const failure = groupFailure(plan, resolved.group) ?? fieldFailure(plan, assignment, observation) ?? frameFailure(element) ?? exposureFailure(element, adapter.isOwnedUI, { allowLabelReveal: true });
      if (failure) return { status: "abstained", reason: failure };
      const baseline = readValue(control);
      if (plan.overwrite === "empty-only" && baseline !== "") return { status: "abstained", reason: "nonempty-field" };
      targets.push({ assignment, element, observation, root: element.getRootNode(), nativeForm: control.form,
        baseline, expected: baseline, written: false, action: control.form?.action ?? null,
        submitters: submitterState(control.form) });
    }
    const token = Object.freeze({});
    // Preparation contains no credentials and must cover the host dialog's
    // two-minute interaction window. The later grant keeps its short expiry.
    const operation: Pending = { plan, targets, expiresAt: now() + 120_000, timer: null };
    pending.set(token, operation);
    operation.timer = setTimeout(() => retire(token, operation), 120_000);
    const liveFailure = validateTargets(operation);
    if (liveFailure) { retire(token, operation); return { status: "abstained", reason: liveFailure }; }
    // Separate projection prevents the caller from mutating the retained approval plan.
    return { status: "prepared", prepared: { token, plan: parseFillPlan(plan) } };
  }

  function validateTargets(operation: Pending): string | null {
    const context = adapter.currentContext();
    if (!context || !sameDocument(context, operation.plan.document)) return "stale-document";
    for (const target of operation.targets) {
      const resolved = adapter.resolve(target.assignment.handle);
      if (!resolved || resolved.element !== target.element) return "changed-target";
      const control = mutableControl(target.element, target.assignment);
      if (!control || control.form !== target.nativeForm || target.element.getRootNode() !== target.root || (control.form?.action ?? null) !== target.action) return "changed-owner";
      const submitters = submitterState(control.form);
      if (submitters.length !== target.submitters.length || submitters.some((s, i) => {
        const initial = target.submitters[i];
        return !initial || s.element !== initial.element || s.action !== initial.action || s.method !== initial.method || s.target !== initial.target;
      })) return "changed-submitter";
      if (resolved.observation.rootHandle !== target.observation.rootHandle || resolved.observation.nativeFormHandle !== target.observation.nativeFormHandle) return "changed-owner";
      const failure = groupFailure(operation.plan, resolved.group) ?? fieldFailure(operation.plan, target.assignment, resolved.observation) ?? frameFailure(target.element) ?? exposureFailure(target.element, adapter.isOwnedUI, { allowLabelReveal: true });
      if (failure) return failure;
      if (readValue(control) !== target.expected) return target.written ? "value-rejected" : "user-edit";
    }
    return null;
  }

  function frameFailure(element: Element): string | null {
    return frameExposureFailure(element, adapter.isOwnedUI, () => {
      const context = adapter.currentContext();
      return context !== null && adapter.isFrameExposed?.(context) === true;
    });
  }

  /** Value-free readiness after host approval. Keep the original overwrite baseline. */
  function revalidate(prepared: PreparedFill): RevalidateResult {
    prune();
    const operation = pending.get(prepared.token);
    if (!operation) return { status: "abstained", reason: "expired-or-retired-plan" };
    let failure: string | null;
    try {
      failure = validateTargets(operation);
      if (!failure && (pending.get(prepared.token) !== operation || operation.expiresAt <= now())) failure = "expired-or-retired-plan";
    } catch { failure = "dom-operation-failed"; }
    if (failure) { retire(prepared.token, operation); return { status: "abstained", reason: failure }; }
    return { status: "prepared" };
  }

  function commit(prepared: PreparedFill, input: FillGrant, payload: HandleValues): FillOutcome {
    prune();
    const operation = pending.get(prepared.token);
    if (!operation) return { status: "cancelled", reason: "expired-or-retired-plan" };
    let grant: FillGrant;
    try { grant = parseFillGrant(input); } catch { retire(prepared.token, operation); return { status: "cancelled", reason: "invalid-grant" }; }
    const completedHandles: string[] = [];
    const fail = (reason: string): FillOutcome => completedHandles.length ? { status: "partial", completedHandles: [...completedHandles], reason } : { status: "cancelled", reason };
    const authorized = (): string | null => {
      if (pending.get(prepared.token) !== operation || operation.expiresAt <= now()) return "expired-or-retired-plan";
      const context = adapter.currentContext();
      if (!context || !sameDocument(context, grant.binding) || context.tabId !== grant.binding.tabId || context.frameId !== grant.binding.frameId) return "stale-document";
      if (grant.state !== "reserved" || grant.expiresAt <= now()) return "expired-or-consumed-grant";
      if (grant.operationId !== operation.plan.operationId || grant.planDigest !== operation.plan.planDigest ||
          grant.binding.groupHandle !== operation.plan.groupHandle || grant.binding.revision !== operation.plan.revision) return "grant-plan-mismatch";
      if (!adapter.isGrantActive(grant)) return "grant-revoked";
      if (grant.binding.topOrigin !== grant.binding.frameOrigin && !adapter.isFrameApproved?.(grant.binding)) return "unauthorized-frame";
      return null;
    };
    try {
      const failure = authorized() ?? validateTargets(operation);
      if (failure) return fail(failure);
      const values = valuesForPlan(operation.plan, payload);
      if (!values) return fail("invalid-handle-values");
      const sources = new Set(operation.plan.assignments.map(a => a.source));
      if (Object.keys(values).some(key => !sources.has(key as FillAssignment["source"]))) return fail("unexpected-secret-source");
      for (const source of sources) if (typeof values[source] !== "string" || !values[source]?.length || values[source]!.length > 4096) return fail("missing-or-invalid-value");
      const otpSlots = operation.targets.filter(t => t.assignment.role === "otp-slot");
      if (otpSlots.length && (values.otp?.length !== otpSlots.length || !/^[0-9]+$/.test(values.otp))) return fail("otp-slot-count-mismatch");
      // Reserve locally before the first focus/write/event. The host already reserved before release.
      if (used.has(grant.operationId)) return fail("replayed-operation");
      used.set(grant.operationId, grant.expiresAt);
      let slot = 0;
      for (const target of operation.targets) {
        const value = target.assignment.role === "otp-slot" ? values.otp![slot++]! : values[target.assignment.source]!;
        const control = mutableControl(target.element, target.assignment)!;
        if (control.maxLength >= 0 && value.length > control.maxLength) return fail("value-exceeds-maxlength");
        if (target.assignment.role === "otp-slot" && control.maxLength !== 1) return fail("invalid-otp-slot");
      }
      slot = 0;
      for (const target of operation.targets) {
        const value = target.assignment.role === "otp-slot" ? values.otp![slot++]! : values[target.assignment.source]!;
        let failure = authorized() ?? validateTargets(operation);
        if (failure) return fail(failure);
        const control = mutableControl(target.element, target.assignment)!;
        const previousFocus = control.ownerDocument.activeElement;
        control.focus({ preventScroll: true });
        // A visible-on-focus field (a floating label) must actually reveal after
        // focus. Check only this target in strict mode; other floating targets
        // are still hidden until their own turn.
        const strict = exposureFailure(target.element, adapter.isOwnedUI);
        if (strict) {
          if (previousFocus instanceof control.ownerDocument.defaultView!.HTMLElement && previousFocus !== control) previousFocus.focus({ preventScroll: true });
          return fail(strict);
        }
        failure = authorized() ?? validateTargets(operation);
        if (failure) return fail(failure);
        if (control.maxLength >= 0 && value.length > control.maxLength) return fail("value-exceeds-maxlength");
        setNativeValue(control, value);
        target.expected = value;
        target.written = true;
        completedHandles.push(target.assignment.handle);
        failure = authorized() ?? validateTargets(operation);
        if (failure) return fail(failure);
        const realm = control.ownerDocument.defaultView!;
        for (const name of ["input", "change"] as const) {
          // A preceding setter or event can synchronously replace/reclassify any target.
          failure = authorized() ?? validateTargets(operation);
          if (failure) return fail(failure);
          control.dispatchEvent(new realm.Event(name, { bubbles: true, composed: true }));
          failure = authorized() ?? validateTargets(operation);
          if (failure) return fail(failure);
        }
      }
      return { status: "filled", completedHandles };
    } catch { return fail("dom-operation-failed"); }
    finally { retire(prepared.token, operation); }
  }

  function cancel(prepared: PreparedFill): void {
    const operation = pending.get(prepared.token);
    if (operation) retire(prepared.token, operation);
  }
  function destroy(): void { for (const [token, operation] of pending) retire(token, operation); }
  return { prepare, revalidate, commit, cancel, destroy };
}

function fieldFailure(plan: FillPlan, assignment: FillAssignment, observation: FieldObservation): string | null {
  if (observation.groupHandle !== plan.groupHandle || observation.revision !== plan.revision) return "changed-group";
  if (observation.handle !== assignment.handle || observation.semanticRole !== assignment.role) return "changed-role";
  if (!observation.editable) return "ineligible-control";
  return null;
}

export function groupFailure(plan: FillPlan, group: GroupAssessment): string | null {
  if (group.groupHandle !== plan.groupHandle || group.revision !== plan.revision) return "changed-group";
  if (group.ruleState === "blocked" || group.blockers.length) return "blocked-group";
  if (plan.operation === "manual-single-field") return group.ruleState === "targeted" ? null : "manual-mapping-required";
  const compatible = {
    login: ["login", "reauthentication"], identifier: ["identifier-first", "login"],
    "generate-new-password": ["registration", "password-reset"],
    "change-password": ["password-change"], otp: ["otp-challenge", "login"],
  } as const;
  return (compatible[plan.operation] as readonly string[]).includes(group.selectedFlow) ? null : "changed-flow";
}

function submitterState(form: HTMLFormElement | null): Target["submitters"] {
  if (!form) return [];
  return [form, ...Array.from(form.elements).filter(element =>
    (element.localName === "button" && (element.getAttribute("type") ?? "submit").toLowerCase() === "submit") ||
    (element.localName === "input" && ["submit", "image"].includes((element.getAttribute("type") ?? "text").toLowerCase())))].map(element => ({
    element, action: element.getAttribute(element === form ? "action" : "formaction"),
    method: element.getAttribute(element === form ? "method" : "formmethod"),
    target: element.getAttribute(element === form ? "target" : "formtarget"),
  }));
}
