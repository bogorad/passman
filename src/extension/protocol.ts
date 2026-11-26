import { parseBrowserContext, parseFillPlan, type AuthFlow, type BrowserContext, type FillOutcome, type FillPlan } from '../contracts/index.js';
import { itemText, MAX_MATCH_ITEMS, type MatchItem } from '../contracts/broker.js';
import type { AccountFlow } from '../contracts/flow-wire.js';

export const EXTENSION_VERSION = 'passsman-extension/1';
/** Exact text for a locked vault. The em dash is U+2014. */
export const LOCKED_LINE = 'Vault locked — click the Passman icon in the Dux bar';
export const EMPTY_LINE = 'No saved logins for this site';
/** A name list for one site, or one fixed error code. Names live in memory only. */
export type MatchesReply = { readonly items: readonly MatchItem[] } | { readonly code: string };
export interface Status { readonly available: boolean; readonly locked: boolean; readonly expiresAt: number | null; readonly code: string }
export const UNAVAILABLE: Status = { available: false, locked: true, expiresAt: null, code: 'native-unavailable' };
export interface GroupSummary { readonly groupHandle: string; readonly flow: AuthFlow; readonly fieldCount: number }
export interface FrameSummary { readonly context: BrowserContext; readonly groups: readonly GroupSummary[] }
export interface PopupSnapshot { readonly status: Status; readonly frames: readonly FrameSummary[] }

export function accountFlow(value: unknown): AccountFlow {
  if (typeof value !== 'string' || !['login', 'reauthentication', 'registration', 'password-change', 'password-reset'].includes(value)) throw new TypeError('unsupported-flow');
  return value as AccountFlow;
}
export function planReply(value: unknown): { plan: FillPlan; authFlow: AuthFlow } {
  const data = record(value, ['plan', 'authFlow']);
  if (typeof data.authFlow !== 'string' || !['login', 'identifier-first', 'reauthentication', 'registration', 'password-change', 'password-reset', 'otp-challenge', 'recovery-challenge', 'non-authentication', 'ambiguous'].includes(data.authFlow)) throw new TypeError('unsupported-flow');
  return { plan: parseFillPlan(data.plan), authFlow: data.authFlow as AuthFlow };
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
  const v = record(value, ['available', 'locked', 'expiresAt', 'code']);
  if (typeof v.available !== 'boolean' || typeof v.locked !== 'boolean' || !(v.expiresAt === null || Number.isSafeInteger(v.expiresAt))) throw new TypeError('invalid-status');
  if (!v.available && !v.locked) throw new TypeError('invalid-status');
  return { available: v.available, locked: v.locked, expiresAt: v.expiresAt as number | null, code: text(v.code, 96) };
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

/** Message text is fixed local copy. Raw native errors and page strings stay out. */
export function explain(code: string): string {
  const copy: Readonly<Record<string, string>> = {
    'native-unavailable': 'Password manager unavailable. The host connection is not available.',
    'vault-locked': LOCKED_LINE,
    'dux-unavailable': 'Passman approval is not available — start Dux Shell',
    'item-not-found': 'This item no longer matches this site',
    'no-matches': EMPTY_LINE,
    'rate-limited': 'The host PIN attempt limit was reached. No credentials were released.',
    'locked': 'The host is locked. Unlock the desktop, then select the form again.',
    'locked-or-expired': 'The host locked or this approval expired. Select the form again.',
    'ambiguous-group': 'Select the form you want to fill.',
    'no-authentication-group': 'No supported sign-in form was found.',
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
  return copy[code] ?? 'No fields were filled. Refresh the form or select it again.';
}
