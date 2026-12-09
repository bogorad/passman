import { CONTRACT_VERSION, parseBrowserContext, parseFillGrant, parseFillPlan, type BrowserContext, type FillGrant, type FillPlan, type LockStateMessage, type OperationIdentity } from './index.js';
import { canonicalWebOrigin, frameUrlWithoutFragment } from '../chrome/frames.js';

/** One saved login offered for the current site. `name` is the host display
 * string only. It is never a password and the browser never persists it.
 * `hasTotp` is true when the item has a one-time code secret. */
export interface MatchItem { readonly id: string; readonly name: string; readonly hasTotp?: boolean }
export const MAX_MATCH_ITEMS = 64;
/** The status of a fill that the extension reports with native-filled. */
export type FillReportStatus = 'filled' | 'partial' | 'cancelled' | 'abstained';
export const MAX_REPORT_HANDLES = 32;
/** Upper bound of a native-count answer. The host sends a number only. */
export const MAX_MATCH_COUNT = 10_000;
/** Codes the host adds for the pick-then-approve flow. Other codes stay opaque. */
export const MATCH_ERROR_CODES = ['vault-locked', 'item-not-found', 'dux-unavailable'] as const;
export type MatchErrorCode = typeof MATCH_ERROR_CODES[number];
/** The native-approve error code when a one-time code fill targets an item
 * without a TOTP secret. */
export const NO_TOTP_ERROR = 'no-totp' as const;
/** The vault PIN state shown next to the lock state. */
export type PinState = 'needed' | 'given';
export function pinString(value: unknown): PinState {
  if (value !== 'needed' && value !== 'given') throw new TypeError('invalid pin state');
  return value;
}

/** One visible, editable input of the Ask Jev payload. It has no value. */
export interface JevInput {
  readonly index: number;
  readonly tag: 'input';
  readonly type: string;
  readonly name: string;
  readonly id: string;
  readonly autocomplete: string;
  readonly placeholder: string;
  readonly ariaLabel: string;
  readonly label: string;
  readonly inContainer: boolean;
  readonly flags: readonly ('search' | 'captcha' | 'hidden' | 'disabled')[];
}
/** The Ask Jev payload. At most 32 inputs. No value, URL or site name. */
export interface JevForm { readonly title: string; readonly submit: string; readonly inputs: readonly JevInput[] }
/** The accepted Jev answer: input numbers, or null. `signIn` is shown only. */
export interface JevAnswer { readonly username: number | null; readonly password: number | null; readonly signIn: number }
export const MAX_JEV_INPUTS = 32;
const JEV_TYPES = ['text', 'email', 'password', 'search', 'tel', 'url', 'number'];
const JEV_FLAGS = ['search', 'captcha', 'hidden', 'disabled'];
/** Field mapping definitions are the rule definitions of the extension. The
 * broker stores them. This layer checks the envelope only; the rules layer
 * checks the content. */
export const MAX_MAPPING_BYTES = 12_000;
export const MAX_MAPPING_PAGES = 64;
export type MappingObject = Readonly<Record<string, unknown>>;

/** Diagnostic events. The host writes one journal line for each, only when its
 * config turns diagnostics on. An event has origins and fixed codes. It never has a
 * label, a name, an id, a value, a URL path, an item name or a key. */
export const MAX_DIAG_FIELDS = 32;
export const MAX_DIAG_GROUPS = 8;
export const MAX_DIAG_CANDIDATES = 3;
export const MAX_DIAG_BLOCKERS = 8;
export const MAX_DIAG_SCORE = 10_000;
export const DIAG_PER_MINUTE = 20;
const DIAG_CODE = /^[a-z0-9][a-z0-9:_.-]{0,47}$/;
const DIAG_TAG = /^[a-z][a-z0-9-]{0,31}$/;
const DIAG_ATTRIBUTE = /^[a-z][a-z0-9:_-]{0,47}$/;
const DIAG_FLOWS = ['none', 'login', 'identifier-first', 'reauthentication', 'registration', 'password-change', 'password-reset', 'otp-challenge', 'recovery-challenge', 'non-authentication', 'ambiguous'];
export const DIAG_GROUP_FLOWS = ['login', 'identifier-first', 'reauthentication', 'registration', 'password-change', 'password-reset', 'otp-challenge', 'recovery-challenge', 'non-authentication', 'ambiguous'];
export const DIAG_CONTEXT_FLAGS = ['login', 'register', 'reset', 'change', 'challenge', 'negative', 'mixed'];
const DIAG_ROLES = ['username', 'email-identifier', 'current-password', 'new-password', 'confirm-new-password', 'otp', 'otp-slot', 'pin', 'recovery-code', 'other'];
const DIAG_STATUSES = ['filled', 'partial', 'cancelled', 'abstained'];
const DIAG_MUTATIONS = ['attributes', 'childList', 'characterData'];
export interface DiagField { readonly index: number; readonly type: string; readonly role: string | null; readonly features: readonly string[] }
export interface DiagCandidate { readonly flow: string; readonly score: number }
export interface DiagGroupField { readonly index: number; readonly type: string; readonly role: string | null; readonly features: readonly string[]; readonly visible: boolean; readonly editable: boolean }
export interface DiagGroup { readonly flow: string; readonly candidates: readonly DiagCandidate[]; readonly blockers: readonly string[]; readonly context: readonly string[]; readonly fields: readonly DiagGroupField[] }
export interface DiagMutation { readonly type: string; readonly tag: string; readonly attribute: string | null; readonly added: number; readonly removed: number; readonly relevant: boolean }
/** The part of an event that a document or the worker supplies. Origins are added by the worker. */
export type DiagBody =
  | { readonly kind: 'detect'; readonly flow: string; readonly groups: number; readonly fields: readonly DiagField[]; readonly allGroups: readonly DiagGroup[] }
  | { readonly kind: 'fill'; readonly status: FillReportStatus; readonly reason: string | null; readonly phase: string; readonly roles: readonly string[]; readonly targets: number }
  | { readonly kind: 'invalidate'; readonly why: string; readonly pending: boolean; readonly mutation: DiagMutation | null };
export type DiagEvent = DiagBody & { readonly origin: string; readonly top: string };

/** Make a code from any text: the text becomes a safe code, or the fallback. */
export function diagCode(value: unknown, fallback = 'other'): string {
  return typeof value === 'string' && DIAG_CODE.test(value) ? value : fallback;
}
function code(value: unknown): string {
  if (typeof value !== 'string' || !DIAG_CODE.test(value)) throw new TypeError('invalid diag code');
  return value;
}
function count(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) throw new TypeError('invalid diag count');
  return value;
}
export function parseDiagBody(value: unknown): DiagBody {
  const base = record(value, ['kind', 'flow', 'groups', 'fields', 'allGroups', 'status', 'reason', 'phase', 'roles', 'targets', 'why', 'pending', 'mutation', 'origin', 'top']);
  const only = (...keys: string[]): void => { record(value, ['kind', 'origin', 'top', ...keys]); };
  if (base.kind === 'detect') {
    only('flow', 'groups', 'fields', 'allGroups');
    if (typeof base.flow !== 'string' || !DIAG_FLOWS.includes(base.flow) || !Array.isArray(base.fields) || base.fields.length > MAX_DIAG_FIELDS) throw new TypeError('invalid diag detect');
    if (!Array.isArray(base.allGroups) || base.allGroups.length > MAX_DIAG_GROUPS) throw new TypeError('invalid diag groups');
    const seen = new Set<number>();
    const fields = base.fields.map((entry): DiagField => {
      const field = record(entry, ['index', 'type', 'role', 'features']);
      const index = count(field.index, MAX_DIAG_FIELDS);
      if (index < 1 || seen.has(index) || !Array.isArray(field.features) || field.features.length > 16) throw new TypeError('invalid diag field');
      seen.add(index);
      if (field.role !== null && (typeof field.role !== 'string' || !(DIAG_ROLES.includes(field.role) || field.role === 'unknown'))) throw new TypeError('invalid diag role');
      return { index, type: code(field.type), role: field.role as string | null, features: field.features.map(code) };
    });
    const allGroups = base.allGroups.map((entry): DiagGroup => {
      const group = record(entry, ['flow', 'candidates', 'blockers', 'context', 'fields']);
      if (typeof group.flow !== 'string' || !DIAG_GROUP_FLOWS.includes(group.flow)) throw new TypeError('invalid diag group flow');
      if (!Array.isArray(group.candidates) || group.candidates.length > MAX_DIAG_CANDIDATES) throw new TypeError('invalid diag candidates');
      const candidates = group.candidates.map((item): DiagCandidate => {
        const cand = record(item, ['flow', 'score']);
        if (typeof cand.flow !== 'string' || !DIAG_GROUP_FLOWS.includes(cand.flow)) throw new TypeError('invalid diag candidate flow');
        return { flow: cand.flow, score: count(cand.score, MAX_DIAG_SCORE) };
      });
      if (!Array.isArray(group.blockers) || group.blockers.length > MAX_DIAG_BLOCKERS) throw new TypeError('invalid diag blockers');
      if (!Array.isArray(group.context) || group.context.length > DIAG_CONTEXT_FLAGS.length) throw new TypeError('invalid diag context');
      const context = group.context.map((flag): string => {
        if (typeof flag !== 'string' || !DIAG_CONTEXT_FLAGS.includes(flag)) throw new TypeError('invalid diag context flag');
        return flag;
      });
      if (new Set(context).size !== context.length) throw new TypeError('duplicate diag context flag');
      if (!Array.isArray(group.fields) || group.fields.length > MAX_DIAG_FIELDS) throw new TypeError('invalid diag group fields');
      const seenGroup = new Set<number>();
      const groupFields = (group.fields as unknown[]).map((item): DiagGroupField => {
        const field = record(item, ['index', 'type', 'role', 'features', 'visible', 'editable']);
        const index = count(field.index, MAX_DIAG_FIELDS);
        if (index < 1 || seenGroup.has(index) || !Array.isArray(field.features) || field.features.length > 16) throw new TypeError('invalid diag group field');
        seenGroup.add(index);
        if (typeof field.visible !== 'boolean' || typeof field.editable !== 'boolean') throw new TypeError('invalid diag visibility');
        if (field.role !== null && (typeof field.role !== 'string' || !(DIAG_ROLES.includes(field.role) || field.role === 'unknown'))) throw new TypeError('invalid diag role');
        return { index, type: code(field.type), role: field.role as string | null, features: (field.features as unknown[]).map(code), visible: field.visible, editable: field.editable };
      });
      return { flow: group.flow, candidates, blockers: (group.blockers as unknown[]).map(code), context, fields: groupFields };
    });
    return { kind: 'detect', flow: base.flow, groups: count(base.groups, 64), fields, allGroups };
  }
  if (base.kind === 'fill') {
    only('status', 'reason', 'phase', 'roles', 'targets');
    if (typeof base.status !== 'string' || !DIAG_STATUSES.includes(base.status) || !Array.isArray(base.roles) || base.roles.length > 32 || base.roles.some((role) => typeof role !== 'string' || !DIAG_ROLES.includes(role))) throw new TypeError('invalid diag fill');
    return { kind: 'fill', status: base.status as FillReportStatus, reason: base.reason === null ? null : code(base.reason), phase: code(base.phase), roles: base.roles as string[], targets: count(base.targets, 32) };
  }
  if (base.kind === 'invalidate') {
    only('why', 'pending', 'mutation');
    if (typeof base.pending !== 'boolean') throw new TypeError('invalid diag invalidate');
    let mutation: DiagMutation | null = null;
    if (base.mutation !== null) {
      const m = record(base.mutation, ['type', 'tag', 'attribute', 'added', 'removed', 'relevant']);
      if (typeof m.type !== 'string' || !DIAG_MUTATIONS.includes(m.type) || typeof m.tag !== 'string' || !DIAG_TAG.test(m.tag) || typeof m.relevant !== 'boolean'
        || !(m.attribute === null || (typeof m.attribute === 'string' && DIAG_ATTRIBUTE.test(m.attribute)))) throw new TypeError('invalid diag mutation');
      mutation = { type: m.type, tag: m.tag, attribute: m.attribute as string | null, added: count(m.added, 100_000), removed: count(m.removed, 100_000), relevant: m.relevant };
    }
    return { kind: 'invalidate', why: code(base.why), pending: base.pending, mutation };
  }
  throw new TypeError('invalid diag kind');
}
/** A full event: the body and the two origins. Both are exact web origins. */
export function parseDiagEvent(value: unknown): DiagEvent {
  const v = record(value, ['kind', 'flow', 'groups', 'fields', 'allGroups', 'status', 'reason', 'phase', 'roles', 'targets', 'why', 'pending', 'mutation', 'origin', 'top']);
  const origin = text(v.origin, 512), top = text(v.top, 512);
  if (canonicalWebOrigin(origin) !== origin || canonicalWebOrigin(top) !== top) throw new TypeError('invalid diag origin');
  return { ...parseDiagBody(value), origin, top };
}
/** At most DIAG_PER_MINUTE events in any minute. The host enforces the same limit. */
export class DiagLimiter {
  private times: number[] = [];
  constructor(private readonly limit = DIAG_PER_MINUTE - 2, private readonly windowMs = 60_000) {}
  allow(now: number): boolean {
    this.times = this.times.filter((time) => now - time < this.windowMs);
    if (this.times.length >= this.limit) return false;
    this.times.push(now);
    return true;
  }
}

/** This is the native transport, not a page-facing authority interface.
 * Unlock and approval invoke host UI; the browser cannot submit a PIN. */
export type BrokerRequest = {
  readonly version: typeof CONTRACT_VERSION;
  readonly requestId: string;
} & (
  | { readonly type: 'native-associate' | 'native-status' | 'native-lock' | 'native-unlock' }
  | { readonly type: 'native-match' | 'native-count'; readonly context: BrowserContext; readonly frameUrl: string }
  | { readonly type: 'native-approve'; readonly context: BrowserContext; readonly plan: FillPlan; readonly itemId: string; readonly frameUrl: string; readonly jevRoles?: true }
  /** Ask Jev for the roles of the inputs of one frame. Sent only after a click in the toolbar popup. */
  /** One diagnostic event. Sent only when the host said that diagnostics are on. */
  | { readonly type: 'native-diag'; readonly diag: DiagEvent }
  | { readonly type: 'native-ask-jev'; readonly context: BrowserContext; readonly form: JevForm }
  | { readonly type: 'native-mappings-list'; readonly origin?: string; readonly after?: string }
  | { readonly type: 'native-mapping-put'; readonly mapping: MappingObject }
  | { readonly type: 'native-mapping-delete'; readonly mappingId: string }
  | { readonly type: 'native-release'; readonly context: BrowserContext; readonly operation: OperationIdentity; readonly grantId: string; readonly frameUrl: string }
  | { readonly type: 'native-cancel'; readonly grantId: string }
  /** The final fill result. The host copies the one-time code only when the password was written. */
  | { readonly type: 'native-filled'; readonly grantId: string; readonly status: FillReportStatus; readonly completedHandles: readonly string[] }
);

export type BrokerResponse = {
  readonly version: typeof CONTRACT_VERSION;
  readonly requestId: string;
} & (
  | { readonly type: 'native-matches'; readonly items: readonly MatchItem[] }
  | { readonly type: 'native-count'; readonly count: number }
  | { readonly type: 'native-approved'; readonly grantId: string; readonly grant: FillGrant }
  | { readonly type: 'native-jev'; readonly jev: JevAnswer }
  | { readonly type: 'native-mappings'; readonly items: readonly MappingObject[]; readonly next: string | null }
  | { readonly type: 'native-mapping-saved' | 'native-mapping-deleted' }
  | { readonly type: 'native-released'; readonly grant: FillGrant; readonly values: Readonly<Record<string, string>> }
  | { readonly type: 'native-status'; readonly lock: LockStateMessage; readonly diagnostics: boolean; readonly pin?: 'needed' | 'given' }
  | { readonly type: 'native-diagnosed' }
  | { readonly type: 'native-cancelled' }
  | { readonly type: 'native-filled' }
  | { readonly type: 'native-error'; readonly code: string }
);

function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('invalid native object');
  if (new TextEncoder().encode(JSON.stringify(value)).length > 64_000) throw new RangeError('native message too large');
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new TypeError('unknown native field');
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 512): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) throw new TypeError('invalid native string');
  return value;
}
/** Mirrors the Go validText rule: non-empty, at most 512 UTF-8 bytes, well
 * formed, and no NUL, CR or LF. */
export function itemText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || /[\u0000\r\n]/.test(value)) throw new TypeError('invalid native item text');
  try { encodeURIComponent(value); } catch { throw new TypeError('invalid native item text'); }
  if (new TextEncoder().encode(value).length > 512) throw new TypeError('invalid native item text');
  return value;
}
export function parseMatchItems(value: unknown): readonly MatchItem[] {
  if (!Array.isArray(value) || value.length > MAX_MATCH_ITEMS) throw new TypeError('invalid native items');
  return value.map((entry): MatchItem => {
    const item = record(entry, ['id', 'name', 'hasTotp']);
    if (typeof item.hasTotp !== 'boolean') throw new TypeError('invalid native item hasTotp');
    return { id: itemText(item.id), name: itemText(item.name), hasTotp: item.hasTotp };
  });
}
/** The frame URL the host matches against saved URIs. Fragment-free, http or https,
 * no user info, and of the origin of this context. The host uses it for one request
 * only. */
export const MAX_FRAME_URL = 2048;
export function frameUrl(context: BrowserContext, value: unknown): string {
  const raw = text(value, MAX_FRAME_URL);
  if (/[\u0000-\u0020#]/.test(raw) || canonicalWebOrigin(raw) !== context.frameOrigin) throw new TypeError('invalid native frame URL');
  return raw;
}
function operation(value: unknown): OperationIdentity {
  const item = record(value, ['operationId', 'planDigest']);
  return { operationId: text(item.operationId), planDigest: text(item.planDigest, 128) };
}

/** Mirrors the Go validFillReport rule. A fill that wrote something (filled,
 * partial) lists the written handles, each once. A fill that wrote nothing
 * (cancelled, abstained) lists none. The report holds no value and no code. */
export function parseFillReport(status: unknown, handles: unknown): { readonly status: FillReportStatus; readonly completedHandles: readonly string[] } {
  if (status !== 'filled' && status !== 'partial' && status !== 'cancelled' && status !== 'abstained') throw new TypeError('invalid fill status');
  if (!Array.isArray(handles) || handles.length > MAX_REPORT_HANDLES) throw new TypeError('invalid completed handles');
  const completedHandles = handles.map((handle) => itemText(handle));
  if (new Set(completedHandles).size !== completedHandles.length) throw new TypeError('duplicate completed handle');
  const wrote = status === 'filled' || status === 'partial';
  if (wrote !== (completedHandles.length > 0)) throw new TypeError('invalid completed handles');
  return { status, completedHandles };
}

/** Mirrors the Go JevForm.Valid rule. */
export function parseJevForm(value: unknown): JevForm {
  const form = record(value, ['title', 'submit', 'inputs']);
  const bytes = (v: unknown, max: number): string => {
    if (typeof v !== 'string' || /[\u0000\r\n]/.test(v)) throw new TypeError('invalid jev text');
    try { encodeURIComponent(v); } catch { throw new TypeError('invalid jev text'); }
    if (new TextEncoder().encode(v).length > max) throw new TypeError('invalid jev text');
    return v;
  };
  if (!Array.isArray(form.inputs) || form.inputs.length === 0 || form.inputs.length > MAX_JEV_INPUTS) throw new TypeError('invalid jev inputs');
  const seen = new Set<number>();
  const inputs = form.inputs.map((entry): JevInput => {
    const input = record(entry, ['index', 'tag', 'type', 'name', 'id', 'autocomplete', 'placeholder', 'ariaLabel', 'label', 'inContainer', 'flags']);
    if (typeof input.index !== 'number' || !Number.isInteger(input.index) || input.index < 1 || input.index > MAX_JEV_INPUTS || seen.has(input.index)) throw new TypeError('invalid jev index');
    seen.add(input.index);
    if (input.tag !== 'input' || typeof input.type !== 'string' || !JEV_TYPES.includes(input.type) || typeof input.inContainer !== 'boolean') throw new TypeError('invalid jev input');
    if (!Array.isArray(input.flags) || input.flags.length > JEV_FLAGS.length || new Set(input.flags).size !== input.flags.length || input.flags.some((flag) => typeof flag !== 'string' || !JEV_FLAGS.includes(flag))) throw new TypeError('invalid jev flags');
    return { index: input.index, tag: 'input', type: input.type, name: bytes(input.name, 128), id: bytes(input.id, 128), autocomplete: bytes(input.autocomplete, 128),
      placeholder: bytes(input.placeholder, 160), ariaLabel: bytes(input.ariaLabel, 160), label: bytes(input.label, 200), inContainer: input.inContainer,
      flags: input.flags as JevInput['flags'] };
  });
  return { title: bytes(form.title, 200), submit: bytes(form.submit, 100), inputs };
}
function mappingObject(value: unknown): MappingObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('invalid mapping');
  if (new TextEncoder().encode(JSON.stringify(value)).length > MAX_MAPPING_BYTES) throw new RangeError('mapping too large');
  return value as MappingObject;
}
function jevNumber(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_JEV_INPUTS) throw new TypeError('invalid jev number');
  return value;
}
function jevCode(value: unknown, max = 96): string {
  return text(value, max);
}

export function parseBrokerRequest(value: unknown): BrokerRequest {
  const header = record(value, ['version', 'requestId', 'type', 'context', 'operation', 'plan', 'grantId', 'itemId', 'frameUrl', 'status', 'completedHandles', 'jevRoles', 'form', 'origin', 'after', 'mapping', 'mappingId', 'diag']);
  if (header.version !== CONTRACT_VERSION) throw new TypeError('invalid native version');
  const base = { version: CONTRACT_VERSION, requestId: text(header.requestId) };
  const simple = ['native-associate', 'native-status', 'native-lock', 'native-unlock'] as const;
  if (simple.some((type) => type === header.type)) {
    record(value, ['version', 'requestId', 'type']);
    return { ...base, type: header.type as typeof simple[number] };
  }
  switch (header.type) {
    case 'native-match': case 'native-count':
      record(value, ['version', 'requestId', 'type', 'context', 'frameUrl']);
      { const context = parseBrowserContext(header.context); return { ...base, type: header.type, context, frameUrl: frameUrl(context, header.frameUrl) }; }
    case 'native-approve':
      record(value, ['version', 'requestId', 'type', 'context', 'plan', 'itemId', 'frameUrl', 'jevRoles']);
      if (header.jevRoles !== undefined && header.jevRoles !== true) throw new TypeError('invalid jev flag');
      { const context = parseBrowserContext(header.context); return { ...base, type: header.type, context, plan: parseFillPlan(header.plan), itemId: itemText(header.itemId), frameUrl: frameUrl(context, header.frameUrl), ...(header.jevRoles === true ? { jevRoles: true as const } : {}) }; }
    case 'native-diag':
      record(value, ['version', 'requestId', 'type', 'diag']);
      return { ...base, type: header.type, diag: parseDiagEvent(header.diag) };
    case 'native-ask-jev':
      record(value, ['version', 'requestId', 'type', 'context', 'form']);
      return { ...base, type: header.type, context: parseBrowserContext(header.context), form: parseJevForm(header.form) };
    case 'native-mappings-list': {
      record(value, ['version', 'requestId', 'type', 'origin', 'after']);
      const origin = header.origin === undefined ? undefined : text(header.origin, 512);
      if (origin !== undefined && canonicalWebOrigin(origin) !== origin) throw new TypeError('invalid mapping origin');
      return { ...base, type: header.type, ...(origin === undefined ? {} : { origin }), ...(header.after === undefined ? {} : { after: text(header.after, 96) }) };
    }
    case 'native-mapping-put':
      record(value, ['version', 'requestId', 'type', 'mapping']);
      return { ...base, type: header.type, mapping: mappingObject(header.mapping) };
    case 'native-mapping-delete':
      record(value, ['version', 'requestId', 'type', 'mappingId']);
      return { ...base, type: header.type, mappingId: text(header.mappingId, 96) };
    case 'native-release':
      record(value, ['version', 'requestId', 'type', 'context', 'operation', 'grantId', 'frameUrl']);
      { const context = parseBrowserContext(header.context); return { ...base, type: header.type, context, operation: operation(header.operation), grantId: text(header.grantId), frameUrl: frameUrl(context, header.frameUrl) }; }
    case 'native-cancel':
      record(value, ['version', 'requestId', 'type', 'grantId']);
      return { ...base, type: header.type, grantId: text(header.grantId) };
    case 'native-filled': {
      record(value, ['version', 'requestId', 'type', 'grantId', 'status', 'completedHandles']);
      const { status, completedHandles } = parseFillReport(header.status, header.completedHandles);
      return { ...base, type: header.type, grantId: text(header.grantId), status, completedHandles };
    }
    default: throw new TypeError('unknown native operation');
  }
}

export function parseBrokerResponse(value: unknown): BrokerResponse {
  const header = record(value, ['version', 'requestId', 'type', 'grantId', 'grant', 'values', 'lock', 'code', 'items', 'count', 'jev', 'next', 'diagnostics', 'pin']);
  if (header.version !== CONTRACT_VERSION) throw new TypeError('invalid native version');
  const base = { version: CONTRACT_VERSION, requestId: text(header.requestId) };
  switch (header.type) {
    case 'native-jev': {
      record(value, ['version', 'requestId', 'type', 'jev']);
      const jev = record(header.jev, ['username', 'password', 'signIn']);
      if (typeof jev.signIn !== 'number' || !(jev.signIn >= 0 && jev.signIn <= 1)) throw new TypeError('invalid jev answer');
      const username = jevNumber(jev.username), password = jevNumber(jev.password);
      if (username === null && password === null) throw new TypeError('invalid jev answer');
      return { ...base, type: header.type, jev: { username, password, signIn: jev.signIn } };
    }
    case 'native-mappings': {
      record(value, ['version', 'requestId', 'type', 'items', 'next']);
      if (!Array.isArray(header.items) || header.items.length > 400 || !(header.next === null || typeof header.next === 'string')) throw new TypeError('invalid mappings');
      return { ...base, type: header.type, items: header.items.map(mappingObject), next: header.next === null ? null : jevCode(header.next) };
    }
    case 'native-mapping-saved':
    case 'native-mapping-deleted':
      record(value, ['version', 'requestId', 'type']);
      return { ...base, type: header.type };
    case 'native-matches':
      record(value, ['version', 'requestId', 'type', 'items']);
      return { ...base, type: header.type, items: parseMatchItems(header.items) };
    case 'native-count': {
      record(value, ['version', 'requestId', 'type', 'count']);
      if (typeof header.count !== 'number' || !Number.isInteger(header.count) || header.count < 0 || header.count > MAX_MATCH_COUNT) throw new TypeError('invalid native count');
      return { ...base, type: header.type, count: header.count };
    }
    case 'native-approved':
      record(value, ['version', 'requestId', 'type', 'grantId', 'grant']);
      return { ...base, type: header.type, grantId: text(header.grantId), grant: parseFillGrant(header.grant) };
    case 'native-released': {
      record(value, ['version', 'requestId', 'type', 'grant', 'values']);
      if (typeof header.values !== 'object' || header.values === null || Array.isArray(header.values)) throw new TypeError('invalid native values');
      const values: Record<string, string> = Object.create(null) as Record<string, string>;
      const entries = Object.entries(header.values);
      if (entries.length === 0 || entries.length > 32) throw new TypeError('invalid value count');
      for (const [handle, value] of entries) values[text(handle)] = text(value, 16_000);
      return { ...base, type: header.type, grant: parseFillGrant(header.grant), values };
    }
    case 'native-status': {
      record(value, ['version', 'requestId', 'type', 'lock', 'diagnostics', 'pin']);
      if (typeof header.diagnostics !== 'boolean') throw new TypeError('invalid diagnostics flag');
      const lock = record(header.lock, ['version', 'type', 'locked', 'expiresAt']);
      if (lock.version !== CONTRACT_VERSION || lock.type !== 'lock-state' || typeof lock.locked !== 'boolean' ||
          !(lock.expiresAt === null || (Number.isSafeInteger(lock.expiresAt) && (lock.expiresAt as number) >= 0))) throw new TypeError('invalid lock state');
      const pin = header.pin === undefined ? undefined : pinString(header.pin);
      return { ...base, type: header.type, lock: { version: CONTRACT_VERSION, type: 'lock-state', locked: lock.locked, expiresAt: lock.expiresAt as number | null }, diagnostics: header.diagnostics, ...(pin === undefined ? {} : { pin }) };
    }
    case 'native-cancelled':
    case 'native-diagnosed':
    case 'native-filled':
      record(value, ['version', 'requestId', 'type']);
      return { ...base, type: header.type };
    case 'native-error':
      record(value, ['version', 'requestId', 'type', 'code']);
      return { ...base, type: header.type, code: text(header.code, 96) };
    default: throw new TypeError('unknown native response');
  }
}

export function matchRequest(requestId: string, context: BrowserContext, frameUrl: string): BrokerRequest {
  return parseBrokerRequest({ version: CONTRACT_VERSION, type: 'native-match', requestId, context, frameUrl });
}
export function countRequest(requestId: string, context: BrowserContext, frameUrl: string): BrokerRequest {
  return parseBrokerRequest({ version: CONTRACT_VERSION, type: 'native-count', requestId, context, frameUrl });
}
export function countResponse(requestId: string, count: number): BrokerResponse {
  return parseBrokerResponse({ version: CONTRACT_VERSION, type: 'native-count', requestId, count });
}
export function approveRequest(requestId: string, context: BrowserContext, plan: FillPlan, itemId: string, frameUrl: string): BrokerRequest {
  return parseBrokerRequest({ version: CONTRACT_VERSION, type: 'native-approve', requestId, context, plan, itemId, frameUrl });
}
export function matchesResponse(requestId: string, items: readonly MatchItem[]): BrokerResponse {
  return parseBrokerResponse({ version: CONTRACT_VERSION, type: 'native-matches', requestId, items });
}

/** Broker-initiated vault state push. It has no requestId and expects no reply.
 * The broker sends it to every associated session when the lock or PIN state
 * changes. */
export interface NativeState {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: 'native-state';
  readonly lock: { readonly locked: boolean };
  readonly pin: PinState;
}
/** Returns null for anything that is not an exact, well-formed native-state
 * message. It never throws: a bad push is ignored, not fatal. */
export function parseNativeState(value: unknown): NativeState | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 4 || !['version', 'type', 'lock', 'pin'].every((key) => keys.includes(key))) return null;
  const v = value as Record<string, unknown>;
  if (v.version !== CONTRACT_VERSION || v.type !== 'native-state') return null;
  const lock = v.lock;
  if (typeof lock !== 'object' || lock === null || Array.isArray(lock)) return null;
  const lockKeys = Object.keys(lock);
  if (lockKeys.length !== 1 || !lockKeys.includes('locked')) return null;
  const locked = (lock as Record<string, unknown>).locked;
  if (typeof locked !== 'boolean') return null;
  if (v.pin !== 'needed' && v.pin !== 'given') return null;
  return { version: CONTRACT_VERSION, type: 'native-state', lock: { locked }, pin: v.pin };
}

/** Broker-initiated site hint. The broker asks; the extension answers on the
 * same native port. The answer is only a filter hint and grants nothing. */
export interface ActiveOriginQuery {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: 'native-active-origin-query';
  readonly requestId: string;
}
export interface ActiveOriginAnswer {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: 'native-active-origin';
  readonly requestId: string;
  /** The active tab URL without its fragment. */
  readonly url: string | null;
  readonly focusedAt: number | null;
}
const HINT_REQUEST_ID = /^h-[A-Za-z0-9-]{1,64}$/;

/** Returns null for anything that is not an exact, well-formed query.
 * It never throws: a bad query is ignored, not fatal. */
export function parseActiveOriginQuery(value: unknown): ActiveOriginQuery | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 3 || !['version', 'type', 'requestId'].every((key) => keys.includes(key))) return null;
  const v = value as Record<string, unknown>;
  if (v.version !== CONTRACT_VERSION || v.type !== 'native-active-origin-query') return null;
  if (typeof v.requestId !== 'string' || !HINT_REQUEST_ID.test(v.requestId)) return null;
  return { version: CONTRACT_VERSION, type: 'native-active-origin-query', requestId: v.requestId };
}

export function parseActiveOriginAnswer(value: unknown): ActiveOriginAnswer {
  const v = record(value, ['version', 'type', 'requestId', 'url', 'focusedAt']);
  if (Object.keys(v).length !== 5 || v.version !== CONTRACT_VERSION || v.type !== 'native-active-origin') throw new TypeError('invalid active origin answer');
  if (typeof v.requestId !== 'string' || !HINT_REQUEST_ID.test(v.requestId)) throw new TypeError('invalid active origin request id');
  if (v.url === null && v.focusedAt === null) return { version: CONTRACT_VERSION, type: 'native-active-origin', requestId: v.requestId, url: null, focusedAt: null };
  if (typeof v.url !== 'string' || new TextEncoder().encode(v.url).length > MAX_FRAME_URL || frameUrlWithoutFragment(v.url) !== v.url) throw new TypeError('invalid active tab URL');
  if (typeof v.focusedAt !== 'number' || !Number.isSafeInteger(v.focusedAt) || v.focusedAt < 0) throw new TypeError('invalid active origin time');
  return { version: CONTRACT_VERSION, type: 'native-active-origin', requestId: v.requestId, url: v.url, focusedAt: v.focusedAt };
}

/** Answer with a URL and its focus time, or with null for both. Any
 * doubt must call this with null. */
export function activeOriginAnswer(requestId: string, hint: { readonly url: string; readonly focusedAt: number } | null): ActiveOriginAnswer {
  return parseActiveOriginAnswer({ version: CONTRACT_VERSION, type: 'native-active-origin', requestId, url: hint?.url ?? null, focusedAt: hint?.focusedAt ?? null });
}

export function filledRequest(requestId: string, grantId: string, status: FillReportStatus, completedHandles: readonly string[]): BrokerRequest {
  return parseBrokerRequest({ version: CONTRACT_VERSION, type: 'native-filled', requestId, grantId, status, completedHandles });
}
