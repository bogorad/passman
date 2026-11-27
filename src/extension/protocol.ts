import { parseBrowserContext, parseFillPlan, type AuthFlow, type BrowserContext, type FillOutcome, type FillPlan } from '../contracts/index.js';
import { diagCode, itemText, MAX_MATCH_COUNT, MAX_MATCH_ITEMS, type MatchItem } from '../contracts/broker.js';
import { parseRuleDefinition, type RuleDefinition } from '../rules/index.js';

export const EXTENSION_VERSION = 'passsman-extension/1';
/** Exact text for a locked vault. The em dash is U+2014. */
export const LOCKED_LINE = 'Vault locked — click the Passman icon in the Dux bar';
export const EMPTY_LINE = 'No saved logins for this site';
/** A name list for one site, or one fixed error code. Names live in memory only. */
export type MatchesReply = { readonly items: readonly MatchItem[] } | { readonly code: string };
/** `diagnostics` is true when the host asked for diagnostic events. Absent means off. */
export interface Status { readonly available: boolean; readonly locked: boolean; readonly expiresAt: number | null; readonly code: string; readonly diagnostics?: boolean }
export const UNAVAILABLE: Status = { available: false, locked: true, expiresAt: null, code: 'native-unavailable' };
/** `identifier` is true when the group has a visible username or email field. */
export interface GroupSummary { readonly groupHandle: string; readonly flow: AuthFlow; readonly fieldCount: number; readonly identifier: boolean }
/** `inputs` is the number of inputs that an Ask Jev request would send for this frame. */
export interface FrameSummary { readonly context: BrowserContext; readonly groups: readonly GroupSummary[]; readonly inputs: number }
export interface PopupSnapshot { readonly status: Status; readonly frames: readonly FrameSummary[] }

/** Field roles that Jev chose. `used` is true when the plan uses one of them. `save` lists the
 * new rules that the worker saves after a successful fill. */
export interface JevUse { readonly used: boolean; readonly save: readonly RuleDefinition[] }
export function planReply(value: unknown): { plan: FillPlan; authFlow: AuthFlow; jev: JevUse } {
  const data = record(value, ['plan', 'authFlow', 'jev']);
  const jev = record(data.jev, ['used', 'save']);
  if (typeof jev.used !== 'boolean' || !Array.isArray(jev.save) || jev.save.length > 2 || (!jev.used && jev.save.length > 0)) throw new TypeError('invalid-jev-use');
  if (typeof data.authFlow !== 'string' || !['login', 'identifier-first', 'reauthentication', 'registration', 'password-change', 'password-reset', 'otp-challenge', 'recovery-challenge', 'non-authentication', 'ambiguous'].includes(data.authFlow)) throw new TypeError('unsupported-flow');
  return { plan: parseFillPlan(data.plan), authFlow: data.authFlow as AuthFlow, jev: { used: jev.used, save: jev.save.map(parseRuleDefinition) } };
}

/** The popup shows the Ask Jev button for a frame with at least one input when
 * the frame has no fillable group, or a fillable group with no identifier field. */
export function jevOffered(frame: FrameSummary, fillable: ReadonlySet<string>): boolean {
  if (frame.inputs <= 0) return false;
  const groups = frame.groups.filter((group) => fillable.has(group.flow));
  return groups.length === 0 || groups.some((group) => !group.identifier);
}

/** What the worker tells the popup after Ask Jev: the roles and the sign-in
 * probability, or one fixed code. The roles are input numbers of the payload. */
export type JevReply = { readonly username: number | null; readonly password: number | null; readonly signIn: number } | { readonly code: string };
export function parseJevReply(value: unknown): JevReply {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'code' in value) return { code: text(record(value, ['code']).code, 96) };
  const v = record(value, ['username', 'password', 'signIn']);
  const index = (n: unknown): number | null => {
    if (n === null) return null;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 32) throw new TypeError('invalid-jev-reply');
    return n;
  };
  if (typeof v.signIn !== 'number' || !(v.signIn >= 0 && v.signIn <= 1)) throw new TypeError('invalid-jev-reply');
  return { username: index(v.username), password: index(v.password), signIn: v.signIn };
}
/** The popup line for an accepted answer. */
export function jevLine(reply: { readonly username: number | null; readonly password: number | null }): string {
  const parts: string[] = [];
  if (reply.username !== null) parts.push(`field ${reply.username} = username`);
  if (reply.password !== null) parts.push(`field ${reply.password} = password`);
  return `Jev: ${parts.join(', ')}`;
}
/** Shown only. It never decides anything. */
export function jevSignInLine(signIn: number): string { return `Jev: sign-in form ${Math.round(signIn * 100)} %`; }
export function parsePopupAskJev(raw: unknown): unknown {
  const v = record(raw, ['version', 'type', 'context']);
  if (v.version !== EXTENSION_VERSION || v.type !== 'ask-jev') throw new TypeError('invalid-message');
  return v.context;
}

export function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('invalid-message');
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 64_000) throw new TypeError('message-too-large');
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new TypeError('unknown-message-field');
  return value as Record<string, unknown>;
}
export function text(value: unknown, max = 512): string {
  if (typeof value !== 'string' || !value || value.length > max) throw new TypeError('invalid-message-text');
  return value;
}
export function parseStatus(value: unknown): Status {
  const v = record(value, ['available', 'locked', 'expiresAt', 'code', 'diagnostics']);
  if (v.diagnostics !== undefined && typeof v.diagnostics !== 'boolean') throw new TypeError('invalid-status');
  if (typeof v.available !== 'boolean' || typeof v.locked !== 'boolean' || !(v.expiresAt === null || Number.isSafeInteger(v.expiresAt))) throw new TypeError('invalid-status');
  if (!v.available && !v.locked) throw new TypeError('invalid-status');
  return { available: v.available, locked: v.locked, expiresAt: v.expiresAt as number | null, code: text(v.code, 96), ...(v.diagnostics === true ? { diagnostics: true } : {}) };
}
export function parseContextResponse(value: unknown): { context: BrowserContext; status: Status; rules: readonly unknown[] } {
  const v = record(value, ['context', 'status', 'rules']);
  if (!Array.isArray(v.rules) || v.rules.length > 100) throw new TypeError('invalid-rules');
  return { context: parseBrowserContext(v.context), status: parseStatus(v.status), rules: v.rules };
}
export function parseOutcome(value: unknown): FillOutcome {
  const v = record(value, ['status', 'reason', 'completedHandles']);
  if (v.status === 'cancelled' || v.status === 'abstained') return { status: v.status, reason: text(v.reason, 160) };
  if (v.status !== 'filled' && v.status !== 'partial') throw new TypeError('invalid-outcome');
  if (!Array.isArray(v.completedHandles) || v.completedHandles.length > 32) throw new TypeError('invalid-outcome');
  const completedHandles = v.completedHandles.map((handle) => text(handle));
  return v.status === 'filled' ? { status: v.status, completedHandles } : { status: v.status, completedHandles, reason: text(v.reason, 160) };
}

/** Strict parse of a worker reply. Throws on any unknown key or bad item. */
export function parseMatchesReply(value: unknown): MatchesReply {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'code' in value) {
    return { code: text(record(value, ['code']).code, 96) };
  }
  const v = record(value, ['items']);
  if (!Array.isArray(v.items) || v.items.length > MAX_MATCH_ITEMS) throw new TypeError('invalid-items');
  return { items: v.items.map((entry): MatchItem => {
    const item = record(entry, ['id', 'name']);
    return { id: itemText(item.id), name: itemText(item.name) };
  }) };
}
/** The one line shown instead of a list, or null when rows are shown. */
export function matchesLine(reply: MatchesReply): string | null {
  if ('code' in reply) return explain(reply.code);
  return reply.items.length === 0 ? EMPTY_LINE : null;
}
/** Messages from a content script never carry a context. The worker uses the
 * context it registered for the sender frame. */
export function parseContentMatches(raw: unknown): void {
  const v = record(raw, ['version', 'type']);
  if (v.version !== EXTENSION_VERSION || v.type !== 'matches') throw new TypeError('invalid-message');
}
/** A number for one site, or one fixed error code. Never stored or logged. */
export type CountReply = { readonly count: number } | { readonly code: string };
/** The worker counts for the sender frame it registered. No context is sent. */
export function parseContentCount(raw: unknown): void {
  const v = record(raw, ['version', 'type']);
  if (v.version !== EXTENSION_VERSION || v.type !== 'count') throw new TypeError('invalid-message');
}
export function parseCountReply(value: unknown): CountReply {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'code' in value) {
    return { code: text(record(value, ['code']).code, 96) };
  }
  const v = record(value, ['count']);
  if (typeof v.count !== 'number' || !Number.isInteger(v.count) || v.count < 0 || v.count > MAX_MATCH_COUNT) throw new TypeError('invalid-count');
  return { count: v.count };
}
/** The in-field button shows for a positive count, or while the vault is
 * locked so the list can show the locked line. Unknown count stays hidden. */
export function buttonVisible(input: { readonly detected: boolean; readonly hasTarget: boolean; readonly status: Status; readonly count: number | null }): boolean {
  if (!input.detected || !input.hasTarget || !input.status.available) return false;
  return input.status.locked || (input.count !== null && input.count > 0);
}
export function parseContentActivate(raw: unknown): { groupHandle: string; itemId: string } {
  const v = record(raw, ['version', 'type', 'groupHandle', 'itemId']);
  if (v.version !== EXTENSION_VERSION || v.type !== 'activate') throw new TypeError('invalid-message');
  return { groupHandle: text(v.groupHandle), itemId: itemText(v.itemId) };
}
export function parsePopupMatches(raw: unknown): unknown {
  const v = record(raw, ['version', 'type', 'context']);
  if (v.version !== EXTENSION_VERSION || v.type !== 'matches') throw new TypeError('invalid-message');
  return v.context;
}
export function parsePopupActivate(raw: unknown): { context: unknown; groupHandle: string; itemId: string } {
  const v = record(raw, ['version', 'type', 'context', 'groupHandle', 'itemId']);
  if (v.version !== EXTENSION_VERSION || v.type !== 'activate') throw new TypeError('invalid-message');
  return { context: v.context, groupHandle: text(v.groupHandle), itemId: itemText(v.itemId) };
}

/** Manual single-field fill in version 1 has two sources only: username and
 * saved password. There is no one-time-code source. */
export type ManualRole = 'username' | 'email-identifier' | 'current-password';
export type ManualSource = 'username' | 'saved-password';
export function manualSource(role: string): ManualSource {
  if (role === 'username' || role === 'email-identifier') return 'username';
  if (role === 'current-password') return 'saved-password';
  throw new TypeError('unsupported-role');
}
export function parseManualPreview(raw: unknown): { context: unknown; role: ManualRole; source: ManualSource; overwrite: 'empty-only' | 'explicitly-approved' } {
  const v = record(raw, ['version', 'type', 'context', 'role', 'overwrite']);
  if (v.version !== EXTENSION_VERSION || v.type !== 'manual-preview') throw new TypeError('invalid-message');
  const role = text(v.role, 64);
  const source = manualSource(role);
  if (v.overwrite !== 'empty-only' && v.overwrite !== 'explicitly-approved') throw new TypeError('invalid-overwrite');
  return { context: v.context, role: role as ManualRole, source, overwrite: v.overwrite };
}
/** The item ID is required. A confirm without it is rejected. */
export function parseManualConfirm(raw: unknown): { selectionId: string; itemId: string } {
  const v = record(raw, ['version', 'type', 'selectionId', 'itemId']);
  if (v.version !== EXTENSION_VERSION || v.type !== 'manual-confirm') throw new TypeError('invalid-message');
  return { selectionId: text(v.selectionId, 128), itemId: itemText(v.itemId) };
}
/** Version 1 fills saved logins and manual single fields. It never creates or changes a password. */
export function assertFillable(operation: string): void {
  if (operation === 'generate-new-password' || operation === 'change-password') throw new Error('unsupported-operation');
}
/** The picked item must be in the fresh host list for this exact context. */
export function assertListed(listed: MatchesReply, itemId: string): void {
  if ('code' in listed) throw new Error(listed.code);
  if (!listed.items.some((item) => item.id === itemId)) throw new Error('item-not-found');
}

/** Message text is fixed local copy. Raw native errors and page strings stay out. */
/** The line for a finished fill. A partial fill names the reason code, so a report can say why. */
export function explainOutcome(outcome: FillOutcome): string {
  if (outcome.status === 'filled') return explain('filled');
  return outcome.status === 'partial' ? explain('partial', outcome.reason) : explain(outcome.reason);
}
export function explain(code: string, detail?: string): string {
  if (code === 'partial' && detail !== undefined) return `Only part of the form was filled (${diagCode(detail, 'unknown')}). Check it before continuing.`;
  const copy: Readonly<Record<string, string>> = {
    'native-unavailable': 'Password manager unavailable. The host connection is not available.',
    'vault-locked': LOCKED_LINE,
    'dux-unavailable': 'Passman approval is not available — start Dux Shell',
    'item-not-found': 'This item no longer matches this site',
    'no-matches': EMPTY_LINE,
    'no-username': 'This login has no username in the vault.',
    'no-password': 'This login has no password in the vault.',
    'index-building': 'The vault index is still building. Try again in a minute.',
    'rate-limited': 'The host PIN attempt limit was reached. No credentials were released.',
    'locked': 'The host is locked. Unlock the desktop, then select the form again.',
    'locked-or-expired': 'The host locked or this approval expired. Select the form again.',
    'ambiguous-group': 'Select the form you want to fill.',
    'no-authentication-group': 'No supported sign-in form was found.',
    'jev-unavailable': 'Jev not available',
    'jev-no-fields': 'Jev found no login fields',
    'stale-document': 'The page changed. Select the form again.',
    'changed-target': 'The form changed. Select it again.',
    'nonempty-field': 'An existing field value was kept.',
    'operation-unavailable': 'This operation is not connected to the host yet.',
    'unsupported-operation': 'This operation is not connected to the host yet.',
    'unverified-frame-exposure': 'This embedded form needs a frame visibility check before filling.',
    'approval-declined': 'The host did not approve this fill.',
    'denied': 'The host did not approve this fill.',
    'filled': 'The selected fields were filled. The form was not submitted.',
    'partial': 'Only part of the form was filled. Check it before continuing.',
    'cancelled': 'The fill was cancelled.',
    'missing-permission': 'This page is unavailable. Check the extension site permission.',
    'candidate': 'The host stored an encrypted candidate. Choose Save or Update for host confirmation.',
    'committed': 'The host confirmed the credential write.',
    'discarded': 'The pending credential was discarded.',
    'confirmation-mismatch': 'The new password and confirmation do not match.',
    'pending-flow-exists': 'Finish or discard the pending action for this frame first.',
    'pending-flow-expired': 'This action expired. Select the form again. The host retains its protected pending history.',
  };
  return copy[code] ?? `No fields were filled (${code}). Refresh the form or select it again.`;
}

/** The body of native-filled for a commit result. It names the written handles
 * only. It has no value. The host copies the one-time code only when the report
 * says the password was written. */
export function fillReport(grantId: string, outcome: FillOutcome): { readonly type: 'native-filled'; readonly grantId: string; readonly status: FillOutcome['status']; readonly completedHandles: readonly string[] } {
  const completedHandles = outcome.status === 'filled' || outcome.status === 'partial' ? outcome.completedHandles : [];
  return { type: 'native-filled', grantId, status: outcome.status, completedHandles };
}

/** Send the fill result to the host. A failure is ignored: the fill is done and
 * the host then copies no code. It never throws. */
export async function reportFill(send: (body: ReturnType<typeof fillReport>) => Promise<unknown>, grantId: string, outcome: FillOutcome): Promise<void> {
  try { await send(fillReport(grantId, outcome)); } catch { /* No report: the host copies no code. */ }
}
