import { parseSiteRule, type AuthFlow, type DocumentIdentity, type FieldObservation, type FieldRole, type GroupAssessment, type RuleState, type SiteRule } from "../contracts/index.js";

/** Selectors locate candidates. They never identify an already approved target
 * and never authorize an origin. The browser adapter owns context identity. */
export interface RuleDefinition {
  readonly id: string;
  readonly rule: SiteRule;
  readonly selector: string;
  readonly ownerSelector: string | null;
  readonly expectedFlow: AuthFlow | null;
  readonly fixtures: { readonly positive: string; readonly negative: string };
  readonly reviewedAt: number;
  readonly enabled: boolean;
}

export interface RuleContext {
  readonly document: Document;
  readonly identity: DocumentIdentity;
  /** The browser adapter must supply the live frame URL path. */
  readonly pathname: string;
  readonly now: number;
  readonly observe: (element: Element) => FieldObservation | undefined;
  readonly group: (field: FieldObservation) => GroupAssessment | undefined;
  readonly shadowRoot: (host: Element) => ShadowRoot | null;
}

export type RuleResolution =
  | { readonly state: "targeted"; readonly ruleId: string; readonly field: FieldObservation; readonly element: Element }
  | { readonly state: Exclude<RuleState, "targeted">; readonly reason: string };

const FLOWS: readonly AuthFlow[] = ["login", "identifier-first", "reauthentication", "registration", "password-change", "password-reset", "otp-challenge", "recovery-challenge", "non-authentication", "ambiguous"];

function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError("invalid rule object");
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((key) => !allowed.includes(key))) throw new TypeError("unknown rule field");
  return v;
}

function text(value: unknown, maximum = 512): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum || /[\u0000-\u001f]/u.test(value)) throw new TypeError("invalid rule text");
  return value;
}

export function exactOrigin(value: string): string {
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new TypeError("expected HTTP(S) origin");
  return url.origin;
}

function pathPrefix(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//") || /[?#\\]/u.test(value)) throw new TypeError("invalid rule path");
  const normalized = new URL(value, "https://scope.invalid").pathname;
  if (normalized !== value) throw new TypeError("rule path must be normalized");
  return value;
}

export function parseRuleDefinition(value: unknown): RuleDefinition {
  const v = record(value, ["id", "rule", "selector", "ownerSelector", "expectedFlow", "fixtures", "reviewedAt", "enabled"]);
  if (new TextEncoder().encode(JSON.stringify(v)).byteLength > 12_000) throw new RangeError("rule exceeds limit");
  const rule = parseSiteRule(v.rule);
  exactOrigin(rule.exactOrigin);
  if (rule.frameOrigin !== undefined) exactOrigin(rule.frameOrigin);
  if (rule.pathPrefix !== undefined) pathPrefix(rule.pathPrefix);
  if ((rule.shadowHostChain?.length ?? 0) > 8) throw new RangeError("too many shadow hosts");
  if (rule.expiresAt === undefined) throw new TypeError("rule needs a review expiry");
  if (rule.expectedRole === "unknown" || rule.expectedRole === "other") throw new TypeError("rule needs an explicit role");
  if (!Number.isSafeInteger(v.reviewedAt) || (v.reviewedAt as number) < 0 || rule.expiresAt <= (v.reviewedAt as number)) throw new TypeError("invalid rule review period");
  if (typeof v.enabled !== "boolean") throw new TypeError("invalid rule enabled state");
  if (v.expectedFlow !== null && !FLOWS.includes(v.expectedFlow as AuthFlow)) throw new TypeError("invalid expected flow");
  const fixtures = record(v.fixtures, ["positive", "negative"]);
  return {
    id: text(v.id, 96), rule,
    selector: text(v.selector, 256), ownerSelector: v.ownerSelector === null ? null : text(v.ownerSelector, 256),
    expectedFlow: v.expectedFlow as AuthFlow | null,
    fixtures: { positive: text(fixtures.positive, 160), negative: text(fixtures.negative, 160) },
    reviewedAt: v.reviewedAt as number, enabled: v.enabled,
  };
}

/** Deliberately value-free and explainable; this is a freshness check, not a
 * cryptographic assertion that page metadata is truthful. */
export function fieldFingerprint(field: FieldObservation): string {
  return JSON.stringify([field.elementKind, field.inputType, field.semanticRole,
    field.autocomplete.valid, field.autocomplete.detail, field.autocomplete.section,
    field.nativeFormHandle !== null]);
}

export function roleCompatible(observed: FieldRole | null, selected: FieldRole): boolean {
  return observed === null || observed === "unknown" || observed === selected ||
    ((observed === "username" || observed === "email-identifier") &&
      (selected === "username" || selected === "email-identifier"));
}

export function fieldRoleCompatible(field: FieldObservation, selected: FieldRole): boolean {
  if (field.featureIds.includes("contradictory-semantics")) return false;
  if (field.inputType === "search" && selected !== "other") return false;
  const detail = field.autocomplete.valid ? field.autocomplete.detail : null;
  const declared: FieldRole | null = detail === "current-password" ? "current-password"
    : detail === "new-password" ? "new-password" : detail === "one-time-code" ? "otp"
    : detail === "username" ? "username" : detail === "email" ? "email-identifier" : null;
  if (declared && !(declared === "new-password" && selected === "confirm-new-password") &&
      !(declared === "otp" && selected === "otp-slot") && !roleCompatible(declared, selected)) return false;
  return roleCompatible(field.semanticRole, selected);
}

function matchesScope(rule: SiteRule, context: RuleContext): boolean {
  if (exactOrigin(context.identity.topOrigin) !== exactOrigin(rule.exactOrigin)) return false;
  if (exactOrigin(context.identity.frameOrigin) !== exactOrigin(rule.frameOrigin ?? rule.exactOrigin)) return false;
  if (rule.pathPrefix === undefined) return true;
  const prefix = rule.pathPrefix.replace(/\/$/u, "");
  return context.pathname === prefix || context.pathname.startsWith(`${prefix}/`);
}

function unique(root: ParentNode, selector: string): Element | undefined {
  const matches = root.querySelectorAll(selector);
  return matches.length === 1 ? matches[0] : undefined;
}

export function resolveRule(value: RuleDefinition | null, context: RuleContext): RuleResolution {
  if (value === null) return { state: "unavailable", reason: "rules-unavailable" };
  let definition: RuleDefinition;
  try { definition = parseRuleDefinition(value); }
  catch { return { state: "blocked", reason: "invalid-rule" }; }
  const { rule } = definition;
  try {
    if (!matchesScope(rule, context)) return { state: "heuristic", reason: "rule-outside-scope" };
  } catch { return { state: "blocked", reason: "invalid-origin" }; }
  if (!definition.enabled) return { state: "blocked", reason: "rule-disabled" };
  if (context.now < definition.reviewedAt || context.now >= rule.expiresAt!) return { state: "blocked", reason: "rule-needs-review" };
  try {
    let root: Document | ShadowRoot = context.document;
    for (const selector of rule.shadowHostChain ?? []) {
      const host = unique(root, selector);
      if (!host) return { state: "blocked", reason: "shadow-host-not-unique" };
      const next = context.shadowRoot(host);
      if (!next) return { state: "unavailable", reason: "shadow-root-unavailable" };
      root = next;
    }
    const element = unique(root, definition.selector);
    if (!element) return { state: "blocked", reason: "rule-target-not-unique" };
    if (!element.isConnected || element.ownerDocument !== context.document) return { state: "blocked", reason: "stale-target" };
    const field = context.observe(element);
    if (!field || fieldFingerprint(field) !== rule.fieldFingerprint) return { state: "blocked", reason: "fingerprint-changed" };
    const group = context.group(field);
    if (!group || group.groupHandle !== field.groupHandle || group.revision !== field.revision || !group.fields.some((candidate) => candidate.handle === field.handle && candidate.rootHandle === field.rootHandle)) return { state: "blocked", reason: "group-changed" };
    if (definition.expectedFlow !== null && group.selectedFlow !== definition.expectedFlow) return { state: "blocked", reason: "flow-changed" };
    if (!fieldRoleCompatible(field, rule.expectedRole)) return { state: "blocked", reason: "role-conflict" };
    if (!field.editable || !field.visibleAtCollection) return { state: "blocked", reason: "target-ineligible" };
    const owner = "form" in element ? (element as HTMLInputElement).form : null;
    if (definition.ownerSelector === null) {
      if (owner !== null || field.nativeFormHandle !== null) return { state: "blocked", reason: "owner-changed" };
    } else {
      const expectedOwner = unique(root, definition.ownerSelector);
      if (!expectedOwner || owner !== expectedOwner || field.nativeFormHandle === null) return { state: "blocked", reason: "owner-changed" };
    }
    return { state: "targeted", ruleId: definition.id, field, element };
  } catch { return { state: "blocked", reason: "invalid-selector-or-root" }; }
}

/** Call after each fresh collection. Never retain this result across a group
 * revision, rule edit, disable, navigation, or target replacement. */
export function applyRuleToAssessment(group: GroupAssessment, definition: RuleDefinition, context: RuleContext): GroupAssessment {
  const resolution = resolveRule(definition, context);
  if (resolution.state !== "targeted") {
    return resolution.state === "heuristic" ? group : { ...group, ruleState: resolution.state, selectedFlow: "ambiguous", need: "unknown",
      blockers: [...group.blockers, resolution.reason] };
  }
  if (resolution.field.groupHandle !== group.groupHandle || resolution.field.revision !== group.revision) return group;
  return { ...group, ruleState: "targeted", fields: group.fields.map((field) =>
    field.handle === resolution.field.handle && field.rootHandle === resolution.field.rootHandle
      ? { ...field, semanticRole: definition.rule.expectedRole,
        featureIds: [...field.featureIds.filter((feature) => feature !== "rule:targeted"), "rule:targeted"] }
      : field) };
}
