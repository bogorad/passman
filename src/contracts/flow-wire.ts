import {
  CONTRACT_VERSION, parseBrowserContext, parseFillGrant, parseFillPlan,
  type BrowserContext, type FillGrant, type FillPlan, type OperationIdentity,
} from './index.js';

export type AccountFlow = 'login' | 'reauthentication' | 'registration' | 'password-change' | 'password-reset';
export type FlowPurpose = 'generate' | 'capture';
type BoundCommand = { readonly context: BrowserContext; readonly operation: OperationIdentity; readonly grantId: string };
export type FlowCommand =
  | { readonly action: 'prepare'; readonly context: BrowserContext; readonly plan: FillPlan; readonly authFlow: AccountFlow; readonly purpose: FlowPurpose }
  | (BoundCommand & { readonly action: 'generate' | 'cancel' })
  | (BoundCommand & { readonly action: 'capture'; readonly values: Readonly<Record<string, string>> })
  | (BoundCommand & { readonly action: 'decide'; readonly decision: 'save' | 'update' | 'discard'; readonly outcome: 'success-likely' | 'failure-observed' | 'outcome-unknown' });
export interface FlowRequest {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: 'native-flow';
  readonly requestId: string;
  readonly flow: FlowCommand;
}
export interface FlowReply {
  readonly authFlow: AccountFlow;
  readonly state: 'approved' | 'pending' | 'committed' | 'discarded';
  readonly expiresAt: number;
  readonly pendingId?: string;
}
type ResponseHeader = { readonly version: typeof CONTRACT_VERSION; readonly requestId: string };
export type FlowResponse = ResponseHeader & (
  | { readonly type: 'native-flow-approved'; readonly grantId: string; readonly grant: FillGrant; readonly flow: FlowReply }
  | { readonly type: 'native-flow-generated'; readonly grant: FillGrant; readonly values: Readonly<Record<string, string>>; readonly flow: FlowReply }
  | { readonly type: 'native-flow-captured' | 'native-flow-decided'; readonly flow: FlowReply }
  | { readonly type: 'native-flow-cancelled' }
  | { readonly type: 'native-error'; readonly code: string }
);

const flows: readonly AccountFlow[] = ['login', 'reauthentication', 'registration', 'password-change', 'password-reset'];
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('invalid flow object');
  if (new TextEncoder().encode(JSON.stringify(value)).length > 64_000) throw new RangeError('flow message too large');
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new TypeError('unknown flow field');
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 512): string {
  if (typeof value !== 'string' || !value.length || new TextEncoder().encode(value).length > max || /[\u0000\r\n]/.test(value)) throw new TypeError('invalid flow string');
  return value;
}
function oneOf<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) throw new TypeError('invalid flow enum');
  return value as T;
}
function operation(value: unknown): OperationIdentity {
  const data = object(value, ['operationId', 'planDigest']);
  return { operationId: text(data.operationId), planDigest: text(data.planDigest, 128) };
}
function values(value: unknown): Readonly<Record<string, string>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('invalid flow values');
  const entries = Object.entries(value);
  if (!entries.length || entries.length > 4) throw new TypeError('invalid flow value count');
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [handle, secret] of entries) {
    text(handle);
    if (typeof secret !== 'string' || !secret.length || new TextEncoder().encode(secret).length > 4096) throw new TypeError('invalid flow value');
    result[handle] = secret;
  }
  return result;
}

export function validFlowPlan(plan: FillPlan, flow: AccountFlow, purpose: FlowPurpose): boolean {
  if (!plan.assignments.length || plan.assignments.length > 4 || plan.submit !== false || new Set(plan.assignments.map((a) => a.handle)).size !== plan.assignments.length) return false;
  const counts = new Map<string, number>();
  for (const assignment of plan.assignments) {
    counts.set(assignment.role, (counts.get(assignment.role) ?? 0) + 1);
    const expectedSource = ['username', 'email-identifier'].includes(assignment.role) ? 'username' :
      assignment.role === 'current-password' ? 'saved-password' :
        ['new-password', 'confirm-new-password'].includes(assignment.role) ? 'generated-password' : null;
    if (expectedSource !== assignment.source) return false;
  }
  if ([...counts.values()].some((count) => count > 1) || (counts.get('username') ?? 0) + (counts.get('email-identifier') ?? 0) > 1) return false;
  if (flow === 'login' || flow === 'reauthentication') return purpose === 'capture' && plan.operation === 'login' && counts.get('current-password') === 1 && !counts.has('new-password') && !counts.has('confirm-new-password');
  if (flow === 'password-change') return plan.operation === 'change-password' && counts.get('current-password') === 1 && counts.get('new-password') === 1;
  return plan.operation === 'generate-new-password' && !counts.has('current-password') && counts.get('new-password') === 1;
}

export function parseFlowRequest(value: unknown): FlowRequest {
  const header = object(value, ['version', 'type', 'requestId', 'flow']);
  if (header.version !== CONTRACT_VERSION || header.type !== 'native-flow') throw new TypeError('invalid flow header');
  const data = object(header.flow, ['action', 'context', 'plan', 'authFlow', 'purpose', 'operation', 'grantId', 'values', 'decision', 'outcome']);
  const context = parseBrowserContext(data.context);
  let flow: FlowCommand;
  if (data.action === 'prepare') {
    object(data, ['action', 'context', 'plan', 'authFlow', 'purpose']);
    const plan = parseFillPlan(data.plan);
    const authFlow = oneOf(data.authFlow, flows);
    const purpose = oneOf(data.purpose, ['generate', 'capture']);
    if (!validFlowPlan(plan, authFlow, purpose)) throw new TypeError('flow operation mismatch');
    for (const key of ['documentId', 'registeredNonce', 'navigationEpoch', 'topOrigin', 'frameOrigin', 'privateContext'] as const) {
      if (plan.document[key] !== context[key]) throw new TypeError('flow document mismatch');
    }
    flow = { action: 'prepare', context, plan, authFlow, purpose };
  } else {
    const bound = { context, operation: operation(data.operation), grantId: text(data.grantId) };
    if (data.action === 'capture') {
      object(data, ['action', 'context', 'operation', 'grantId', 'values']);
      flow = { ...bound, action: 'capture', values: values(data.values) };
    } else if (data.action === 'decide') {
      object(data, ['action', 'context', 'operation', 'grantId', 'decision', 'outcome']);
      flow = { ...bound, action: 'decide', decision: oneOf(data.decision, ['save', 'update', 'discard']), outcome: oneOf(data.outcome, ['success-likely', 'failure-observed', 'outcome-unknown']) };
    } else {
      object(data, ['action', 'context', 'operation', 'grantId']);
      flow = { ...bound, action: oneOf(data.action, ['generate', 'cancel']) };
    }
  }
  return { version: CONTRACT_VERSION, type: 'native-flow', requestId: text(header.requestId), flow };
}

function reply(value: unknown, states: readonly FlowReply['state'][]): FlowReply {
  const data = object(value, ['authFlow', 'state', 'expiresAt', 'pendingId']);
  if (!Number.isSafeInteger(data.expiresAt) || (data.expiresAt as number) < 0) throw new TypeError('invalid flow expiry');
  const state = oneOf(data.state, states);
  const pendingId = data.pendingId === undefined ? undefined : text(data.pendingId, 64);
  if ((state === 'approved') !== (pendingId === undefined)) throw new TypeError('invalid pending receipt');
  return { authFlow: oneOf(data.authFlow, flows), state, expiresAt: data.expiresAt as number, ...(pendingId === undefined ? {} : { pendingId }) };
}

export function parseFlowResponse(value: unknown): FlowResponse {
  const data = object(value, ['version', 'type', 'requestId', 'grantId', 'grant', 'flow', 'values', 'code']);
  if (data.version !== CONTRACT_VERSION) throw new TypeError('invalid flow response');
  const base = { version: CONTRACT_VERSION, requestId: text(data.requestId) };
  switch (data.type) {
    case 'native-flow-approved':
      object(data, ['version', 'type', 'requestId', 'grantId', 'grant', 'flow']);
      return { ...base, type: data.type, grantId: text(data.grantId), grant: parseFillGrant(data.grant), flow: reply(data.flow, ['approved']) };
    case 'native-flow-generated':
      object(data, ['version', 'type', 'requestId', 'grant', 'flow', 'values']);
      return { ...base, type: data.type, grant: parseFillGrant(data.grant), flow: reply(data.flow, ['pending']), values: values(data.values) };
    case 'native-flow-captured':
      object(data, ['version', 'type', 'requestId', 'flow']);
      return { ...base, type: data.type, flow: reply(data.flow, ['pending']) };
    case 'native-flow-decided':
      object(data, ['version', 'type', 'requestId', 'flow']);
      return { ...base, type: data.type, flow: reply(data.flow, ['committed', 'discarded']) };
    case 'native-flow-cancelled':
      object(data, ['version', 'type', 'requestId']);
      return { ...base, type: data.type };
    case 'native-error':
      object(data, ['version', 'type', 'requestId', 'code']);
      return { ...base, type: data.type, code: text(data.code, 96) };
    default: throw new TypeError('unknown flow response');
  }
}
