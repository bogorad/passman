import { parseBrowserContext, parseFillPlan, type AuthFlow, type BrowserContext, type FillOutcome, type FillPlan } from '../contracts/index.js';
import type { AccountFlow } from '../contracts/flow-wire.js';

export const EXTENSION_VERSION = 'passsman-extension/1';
export const LOCKED_TEXT = 'Form detected, but vault locked';
export interface Status { readonly available: boolean; readonly locked: boolean; readonly expiresAt: number | null; readonly code: string }
export const UNAVAILABLE: Status = { available: false, locked: true, expiresAt: null, code: 'native-unavailable' };
export interface GroupSummary { readonly groupHandle: string; readonly flow: AuthFlow; readonly fieldCount: number }
export interface FrameSummary { readonly context: BrowserContext; readonly groups: readonly GroupSummary[] }
export interface PendingSummary { readonly context: BrowserContext; readonly operationId: string; readonly groupHandle: string; readonly authFlow: AccountFlow; readonly state: 'generated' | 'captured'; readonly expiresAt: number }
export interface PopupSnapshot { readonly status: Status; readonly frames: readonly FrameSummary[]; readonly pending: readonly PendingSummary[] }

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

/** Message text is fixed local copy. Raw native errors and page strings stay out. */
export function explain(code: string): string {
  const copy: Readonly<Record<string, string>> = {
    'native-unavailable': 'Password manager unavailable. The host connection is not available.',
    'vault-locked': 'Vault locked. Select a form to request host approval.',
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
