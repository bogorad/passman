import { CONTRACT_VERSION, parseBrowserContext, parseFillGrant, parseFillPlan, type BrowserContext, type FillGrant, type FillPlan, type LockStateMessage, type OperationIdentity } from './index.js';
import { canonicalWebOrigin } from '../chrome/frames.js';

/** One saved login offered for the current site. `name` is the host display
 * string only. It is never a password and the browser never persists it. */
export interface MatchItem { readonly id: string; readonly name: string }
export const MAX_MATCH_ITEMS = 64;
/** The status of a fill that the extension reports with native-filled. */
export type FillReportStatus = 'filled' | 'partial' | 'cancelled' | 'abstained';
export const MAX_REPORT_HANDLES = 32;
/** Upper bound of a native-count answer. The host sends a number only. */
export const MAX_MATCH_COUNT = 10_000;
/** Codes the host adds for the pick-then-approve flow. Other codes stay opaque. */
export const MATCH_ERROR_CODES = ['vault-locked', 'item-not-found', 'dux-unavailable'] as const;
export type MatchErrorCode = typeof MATCH_ERROR_CODES[number];

/** This is the native transport, not a page-facing authority interface.
 * Unlock and approval invoke host UI; the browser cannot submit a PIN. */
export type BrokerRequest = {
  readonly version: typeof CONTRACT_VERSION;
  readonly requestId: string;
} & (
  | { readonly type: 'native-associate' | 'native-status' | 'native-lock' | 'native-unlock' }
  | { readonly type: 'native-match' | 'native-count'; readonly context: BrowserContext; readonly frameUrl: string }
  | { readonly type: 'native-approve'; readonly context: BrowserContext; readonly plan: FillPlan; readonly itemId: string; readonly frameUrl: string }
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
  | { readonly type: 'native-released'; readonly grant: FillGrant; readonly values: Readonly<Record<string, string>> }
  | { readonly type: 'native-status'; readonly lock: LockStateMessage }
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
    const item = record(entry, ['id', 'name']);
    return { id: itemText(item.id), name: itemText(item.name) };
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

export function parseBrokerRequest(value: unknown): BrokerRequest {
  const header = record(value, ['version', 'requestId', 'type', 'context', 'operation', 'plan', 'grantId', 'itemId', 'frameUrl', 'status', 'completedHandles']);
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
      record(value, ['version', 'requestId', 'type', 'context', 'plan', 'itemId', 'frameUrl']);
      { const context = parseBrowserContext(header.context); return { ...base, type: header.type, context, plan: parseFillPlan(header.plan), itemId: itemText(header.itemId), frameUrl: frameUrl(context, header.frameUrl) }; }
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
  const header = record(value, ['version', 'requestId', 'type', 'grantId', 'grant', 'values', 'lock', 'code', 'items', 'count']);
  if (header.version !== CONTRACT_VERSION) throw new TypeError('invalid native version');
  const base = { version: CONTRACT_VERSION, requestId: text(header.requestId) };
  switch (header.type) {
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
      record(value, ['version', 'requestId', 'type', 'lock']);
      const lock = record(header.lock, ['version', 'type', 'locked', 'expiresAt']);
      if (lock.version !== CONTRACT_VERSION || lock.type !== 'lock-state' || typeof lock.locked !== 'boolean' ||
          !(lock.expiresAt === null || (Number.isSafeInteger(lock.expiresAt) && (lock.expiresAt as number) >= 0))) throw new TypeError('invalid lock state');
      return { ...base, type: header.type, lock: { version: CONTRACT_VERSION, type: 'lock-state', locked: lock.locked, expiresAt: lock.expiresAt as number | null } };
    }
    case 'native-cancelled':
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
  readonly origin: string | null;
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
  const v = record(value, ['version', 'type', 'requestId', 'origin', 'focusedAt']);
  if (Object.keys(v).length !== 5 || v.version !== CONTRACT_VERSION || v.type !== 'native-active-origin') throw new TypeError('invalid active origin answer');
  if (typeof v.requestId !== 'string' || !HINT_REQUEST_ID.test(v.requestId)) throw new TypeError('invalid active origin request id');
  if (v.origin === null && v.focusedAt === null) return { version: CONTRACT_VERSION, type: 'native-active-origin', requestId: v.requestId, origin: null, focusedAt: null };
  if (typeof v.origin !== 'string' || canonicalWebOrigin(v.origin) !== v.origin) throw new TypeError('invalid active origin');
  if (typeof v.focusedAt !== 'number' || !Number.isSafeInteger(v.focusedAt) || v.focusedAt < 0) throw new TypeError('invalid active origin time');
  return { version: CONTRACT_VERSION, type: 'native-active-origin', requestId: v.requestId, origin: v.origin, focusedAt: v.focusedAt };
}

/** Answer with an origin and its focus time, or with null for both. Any
 * doubt must call this with null. */
export function activeOriginAnswer(requestId: string, hint: { readonly origin: string; readonly focusedAt: number } | null): ActiveOriginAnswer {
  return parseActiveOriginAnswer({ version: CONTRACT_VERSION, type: 'native-active-origin', requestId, origin: hint?.origin ?? null, focusedAt: hint?.focusedAt ?? null });
}

export function filledRequest(requestId: string, grantId: string, status: FillReportStatus, completedHandles: readonly string[]): BrokerRequest {
  return parseBrokerRequest({ version: CONTRACT_VERSION, type: 'native-filled', requestId, grantId, status, completedHandles });
}
