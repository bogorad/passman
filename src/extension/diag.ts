import type { BrowserContext, GroupAssessment } from '../contracts/index.js';
import { DiagLimiter, diagCode, parseDiagBody, parseDiagEvent, type DiagBody, type DiagEvent, type DiagField, type DiagMutation } from '../contracts/broker.js';
import type { MutationDetail } from '../chrome/index.js';

/** Diagnostic reports. The host turns them on in its config and says so in the
 * status. When it is off, nothing here sends anything. A report holds fixed codes,
 * counts, tag names and origins. It never holds a label, a name, an id, a value or a URL. */

/** True when a document may send reports now. */
export function diagnosing(state: { readonly available: boolean; readonly diagnostics?: boolean }, registered: boolean): boolean {
  return registered && state.available && state.diagnostics === true;
}

/** The summary of one group: flow, group count, and for each field its type, role and
 * evidence codes. Evidence codes that are not plain codes are dropped. */
export function detectionBody(groups: readonly GroupAssessment[], selected: GroupAssessment | undefined): DiagBody {
  const fields: DiagField[] = (selected?.fields ?? []).slice(0, 32).map((field, position) => ({
    index: position + 1,
    type: diagCode((field.inputType ?? field.elementKind).toLowerCase()),
    role: field.semanticRole,
    features: field.featureIds.filter((id) => diagCode(id, '') !== '').slice(0, 16),
  }));
  return { kind: 'detect', flow: selected?.selectedFlow ?? 'none', groups: Math.min(groups.length, 64), fields };
}

/** A page change or an invalidation while a fill waits. */
export function invalidationBody(why: string, detail?: MutationDetail): DiagBody {
  const mutation: DiagMutation | null = detail ? {
    type: detail.type,
    tag: /^[a-z][a-z0-9-]{0,31}$/.test(detail.tag) ? detail.tag : 'unknown',
    attribute: detail.attribute !== null && /^[a-z][a-z0-9:_-]{0,47}$/.test(detail.attribute) ? detail.attribute : null,
    added: Math.min(detail.added, 100_000), removed: Math.min(detail.removed, 100_000), relevant: detail.relevant,
  } : null;
  return { kind: 'invalidate', why: diagCode(why), pending: true, mutation };
}

/** The worker adds the two origins of the registered document and checks the whole
 * event. A private window sends none: its origins stay out of the host journal. It
 * returns null when diagnostics are off, the body is bad, or the limit is reached. */
export function workerEvent(input: {
  readonly state: { readonly available: boolean; readonly diagnostics?: boolean };
  readonly incognitoContext: boolean;
  readonly context: BrowserContext;
  readonly body: unknown;
  readonly limiter: DiagLimiter;
  readonly now: number;
}): DiagEvent | null {
  if (!input.state.available || input.state.diagnostics !== true || input.context.privateContext || input.incognitoContext) return null;
  try {
    const event = parseDiagEvent({ ...parseDiagBody(input.body), origin: input.context.frameOrigin, top: input.context.topOrigin });
    return input.limiter.allow(input.now) ? event : null;
  } catch { return null; }
}
