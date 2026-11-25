import {
  CONTRACT_VERSION, parseBrowserContext, parseCaptureRequest, parseFillPlan,
  parseGenerationRequest, parsePendingGeneration, parseSaveUpdateRequest,
  type AuthFlow, type BrowserContext, type CaptureRequest, type CaptureResult,
  type DocumentIdentity, type FillOperation, type FillPlan, type GenerationRequest,
  type GroupAssessment, type OperationIdentity, type PendingGeneration,
  type SaveUpdateRequest,
} from '../contracts/index.js';
import { assignFields } from '../detector/classifier.js';

/** Plans contain no values and confer no authorization. The host still checks
 * the actual browser context, selects the item, and approves each operation. */
export function buildFlowPlan(input: {
  readonly group: GroupAssessment;
  readonly context: BrowserContext;
  readonly identity: OperationIdentity;
  readonly operation: Exclude<FillOperation, 'manual-single-field'>;
  readonly overwrite?: FillPlan['overwrite'];
  readonly selectedHandle?: string;
}): { readonly plan: FillPlan; readonly reason: null } | { readonly plan: null; readonly reason: string } {
  const { group } = input;
  if (group.blockers.length && !(input.selectedHandle && group.blockers.every((reason) => reason === 'ambiguous-assignment'))) {
    return { plan: null, reason: group.blockers[0]! };
  }
  if (new Set(group.fields.map((field) => field.handle)).size !== group.fields.length ||
      group.fields.some((field) => field.groupHandle !== group.groupHandle || field.revision !== group.revision)) {
    return { plan: null, reason: 'inconsistent-group' };
  }
  const assigned = assignFields(group, input.operation, input.selectedHandle);
  if (assigned.reason) return { plan: null, reason: assigned.reason };
  const context = parseBrowserContext(input.context);
  const { tabId: _tabId, frameId: _frameId, ...document } = context;
  const plan = parseFillPlan({
    groupHandle: group.groupHandle, revision: group.revision,
    operationId: input.identity.operationId, planDigest: input.identity.planDigest,
    document, operation: input.operation, assignments: assigned.assignments,
    overwrite: input.overwrite ?? 'empty-only', submit: false,
  });
  return { plan, reason: null };
}

export function sameDocument(a: DocumentIdentity, b: DocumentIdentity): boolean {
  return a.documentId === b.documentId && a.registeredNonce === b.registeredNonce &&
    a.navigationEpoch === b.navigationEpoch && a.topOrigin === b.topOrigin &&
    a.frameOrigin === b.frameOrigin && a.privateContext === b.privateContext;
}

function sameContext(a: BrowserContext, b: BrowserContext): boolean {
  return a.tabId === b.tabId && a.frameId === b.frameId && sameDocument(a, b);
}

function sameOperation(a: OperationIdentity, b: OperationIdentity): boolean {
  return a.operationId === b.operationId && a.planDigest === b.planDigest;
}

function exactOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return ['https:', 'http:'].includes(parsed.protocol) && parsed.origin === origin;
  } catch { return false; }
}

export interface ContinuationRecord {
  readonly itemId: string;
  readonly context: BrowserContext;
  readonly operation: OperationIdentity;
  readonly expiresAt: number;
}

/** Non-secret identifier-first hint. A successful resume only narrows account
 * selection: it always requires fresh host approval, including on the same URL.
 * One instance belongs to one browser profile/connection; never persist it. */
export class IdentifierContinuation {
  #record: ContinuationRecord | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  remember(record: ContinuationRecord): void {
    this.clear();
    const context = parseBrowserContext(record.context);
    if (!record.itemId || !record.operation.operationId || !record.operation.planDigest ||
        !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= this.now() ||
        !exactOrigin(context.topOrigin) || !exactOrigin(context.frameOrigin)) throw new Error('invalid-continuation');
    this.#record = { ...record, context, operation: { ...record.operation } };
  }

  resume(input: {
    readonly context: BrowserContext;
    readonly flow: AuthFlow;
    readonly itemId: string;
    /** The Chrome adapter must establish this predecessor from its own route/
     * navigation events; never accept page-supplied lineage. */
    readonly predecessor: BrowserContext;
    readonly accountMatches: boolean | null;
  }): { readonly itemId: string; readonly requiresAuthorization: true } | null {
    const record = this.#record;
    this.clear();
    if (!record || record.expiresAt <= this.now() || input.itemId !== record.itemId || input.accountMatches === false ||
        !['login', 'reauthentication'].includes(input.flow) || !sameContext(input.predecessor, record.context)) return null;
    let next: BrowserContext;
    try { next = parseBrowserContext(input.context); } catch { return null; }
    const previous = record.context;
    if (next.tabId !== previous.tabId || next.frameId !== previous.frameId || next.privateContext !== previous.privateContext ||
        next.topOrigin !== previous.topOrigin || next.frameOrigin !== previous.frameOrigin ||
        next.navigationEpoch < previous.navigationEpoch) return null;
    return { itemId: record.itemId, requiresAuthorization: true };
  }

  /** Call on lock, account switch, unrelated navigation, timeout, or disconnect. */
  clear(): void { this.#record = null; }
}

export type FlowState = 'idle' | 'selected-flow' | 'capture-in-progress' |
  'candidate-captured' | 'generated-password-pending' | 'submission-observed' |
  'success-likely' | 'failure-observed' | 'outcome-unknown' |
  'save-or-update-confirmation' | 'committed' | 'discarded';

export interface FlowSelection {
  readonly context: BrowserContext;
  readonly plan: FillPlan;
  readonly flow: AuthFlow;
  readonly itemId: string;
  readonly expiresAt: number;
}

export interface CaptureTarget {
  readonly handle: string;
  readonly role: FillPlan['assignments'][number]['role'];
  readonly groupHandle: string;
  readonly revision: number;
  readonly context: BrowserContext;
}

export interface CaptureReceipt {
  readonly operation: OperationIdentity;
  readonly itemId: string;
  readonly pendingId: string;
}

/** All methods are supplied by trusted adapters, never by a page. Validation
 * must inspect current ownership, role, editability and exposure. Read must use
 * the owner-realm native getter. Capture has no general input/key listeners. */
export interface CapturePort<T> {
  context(): BrowserContext | null;
  /** Consult the extension's host-approved selected-capture registry. Lock,
   * expiry, revocation and disconnect must make this return false. */
  isAuthorized(request: CaptureRequest, itemId: string): boolean;
  resolve(handle: string): T | null;
  validate(target: T, expected: CaptureTarget): boolean;
  read(target: T): string;
  /** The host validates selection and returns only a protected pending ID.
   * The adapter serializes immediately; it must not retain this object. */
  submit(request: CaptureRequest, result: CaptureResult, itemId: string): Promise<CaptureReceipt>;
}

export type CaptureOutcome =
  | { readonly status: 'candidate'; readonly pendingId: string }
  | { readonly status: 'discarded' | 'unknown'; readonly reason: string };

const captureFlows: readonly AuthFlow[] = ['login', 'reauthentication', 'registration', 'password-change', 'password-reset'];
const captureRoles = ['username', 'email-identifier', 'current-password', 'new-password', 'confirm-new-password'];

function legalCapture(selection: FlowSelection): boolean {
  const assignments = selection.plan.assignments;
  if (!captureFlows.includes(selection.flow) || !assignments.length || assignments.length > 4 ||
      assignments.some((assignment) => !captureRoles.includes(assignment.role))) return false;
  const count = (roles: readonly string[]): number => assignments.filter((assignment) => roles.includes(assignment.role)).length;
  if (new Set(assignments.map((assignment) => assignment.handle)).size !== assignments.length ||
      count(['username', 'email-identifier']) > 1 || count(['current-password']) > 1 ||
      count(['new-password']) > 1 || count(['confirm-new-password']) > 1) return false;
  if (assignments.some((assignment) => assignment.source !== (
    ['username', 'email-identifier'].includes(assignment.role) ? 'username' :
    assignment.role === 'current-password' ? 'saved-password' : 'generated-password'))) return false;
  if (selection.flow === 'login' || selection.flow === 'reauthentication') {
    return selection.plan.operation === 'login' && count(['current-password']) === 1 && count(['new-password', 'confirm-new-password']) === 0;
  }
  if (selection.flow === 'password-change') {
    return selection.plan.operation === 'change-password' && count(['current-password']) === 1 && count(['new-password']) === 1;
  }
  return selection.plan.operation === 'generate-new-password' && count(['current-password']) === 0 && count(['new-password']) === 1;
}

/** Holds non-secret flow metadata only. Value-bearing objects exist only within
 * capture() and are cleared when the immediate host transfer finishes. JS does
 * not guarantee erasure of copies made by the runtime or transport. */
export class SelectedFlow {
  #selection: FlowSelection | null = null;
  #state: FlowState = 'idle';
  #pendingId: string | null = null;
  #generation = 0;
  #decision: SaveUpdateRequest | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  get state(): FlowState { return this.#state; }

  select(input: FlowSelection): void {
    if (this.#selection && !['discarded', 'committed'].includes(this.#state)) throw new Error('flow-already-selected');
    const context = parseBrowserContext(input.context);
    const plan = parseFillPlan(input.plan);
    if (!sameDocument(plan.document, context) || !exactOrigin(context.topOrigin) || !exactOrigin(context.frameOrigin) ||
        !input.itemId || !Number.isSafeInteger(input.expiresAt) || input.expiresAt <= this.now()) throw new Error('invalid-flow-selection');
    this.#selection = { ...input, context, plan };
    this.#pendingId = null;
    this.#decision = null;
    this.#generation++;
    this.#state = 'selected-flow';
  }

  #active(): FlowSelection {
    if (!this.#selection || this.#selection.expiresAt <= this.now() || ['discarded', 'committed'].includes(this.#state)) {
      this.cancel();
      throw new Error('inactive-flow');
    }
    return this.#selection;
  }

  generationRequest(constraints?: GenerationRequest['constraints']): GenerationRequest {
    const selection = this.#active();
    if (this.#state !== 'selected-flow' || !legalCapture(selection) ||
        !['registration', 'password-reset', 'password-change'].includes(selection.flow)) throw new Error('generation-not-selected');
    return parseGenerationRequest({
      version: CONTRACT_VERSION, type: 'generation-request',
      operation: { operationId: selection.plan.operationId, planDigest: selection.plan.planDigest },
      context: selection.context,
      target: { groupHandle: selection.plan.groupHandle, revision: selection.plan.revision },
      ...(constraints === undefined ? {} : { constraints }),
    });
  }

  /** Called only with a host receipt after encrypted pending storage succeeds,
   * before the generated value is delivered to the filler. No value is stored. */
  generatedPending(input: PendingGeneration): void {
    const selection = this.#active();
    this.generationRequest();
    const pending = parsePendingGeneration(input);
    if (!sameOperation(pending.operation, selection.plan) || pending.itemId !== selection.itemId ||
        pending.origin !== selection.context.frameOrigin || pending.expiresAt <= this.now() || pending.state !== 'pending') {
      throw new Error('pending-generation-mismatch');
    }
    this.#pendingId = pending.pendingId;
    this.#state = 'generated-password-pending';
  }

  async capture<T>(port: CapturePort<T>): Promise<CaptureOutcome> {
    let selection: FlowSelection;
    try { selection = this.#active(); } catch { return { status: 'discarded', reason: 'inactive-flow' }; }
    if (!['selected-flow', 'generated-password-pending'].includes(this.#state)) return { status: 'discarded', reason: 'capture-already-started' };
    if (!legalCapture(selection)) return { status: 'discarded', reason: 'capture-role-or-flow-mismatch' };
    const generation = this.#generation;
    this.#state = 'capture-in-progress';
    const captured: Record<string, string> = Object.create(null) as Record<string, string>;
    const operation = { operationId: selection.plan.operationId, planDigest: selection.plan.planDigest };
    const request = parseCaptureRequest({ version: CONTRACT_VERSION, type: 'capture-request',
      context: selection.context, operation, flow: selection.flow, assignments: selection.plan.assignments });
    const targets: { target: T; expected: CaptureTarget }[] = [];
    let submitted = false;
    const current = (): boolean => {
      const context = port.context();
      return this.#generation === generation && this.#state === 'capture-in-progress' &&
        selection.expiresAt > this.now() && context !== null && sameContext(context, selection.context) &&
        port.isAuthorized(request, selection.itemId) &&
        targets.every(({ target, expected }) => port.resolve(expected.handle) === target && port.validate(target, expected));
    };
    try {
      for (const assignment of selection.plan.assignments) {
        const target = port.resolve(assignment.handle);
        if (target === null) throw new Error('stale-capture-target');
        targets.push({ target, expected: { handle: assignment.handle, role: assignment.role,
          groupHandle: selection.plan.groupHandle, revision: selection.plan.revision, context: selection.context } });
      }
      if (!current()) throw new Error('stale-capture-target');
      for (const { target, expected } of targets) {
        if (!current()) throw new Error('stale-capture-target');
        const value = port.read(target);
        if (typeof value !== 'string' || !value.length || value.length > 4096) throw new Error('invalid-capture-value');
        captured[expected.role] = value;
      }
      if (!current()) throw new Error('stale-capture-target');
      if (captured['confirm-new-password'] !== undefined && captured['confirm-new-password'] !== captured['new-password']) {
        throw new Error('confirmation-mismatch');
      }
      // The host also compares selected confirmation before accepting a new
      // candidate. It must never store confirmation as a separate secret.
      submitted = true;
      const receipt = await port.submit(request, { version: CONTRACT_VERSION, type: 'capture-result',
        operation, status: 'candidate', captured }, selection.itemId);
      if (!current()) {
        if (this.#generation === generation) this.cancel();
        return { status: 'unknown', reason: 'flow-ended-during-host-transfer' };
      }
      if (!sameOperation(receipt.operation, operation) || receipt.itemId !== selection.itemId || !receipt.pendingId) {
        this.#state = 'outcome-unknown';
        return { status: 'unknown', reason: 'capture-receipt-mismatch' };
      }
      this.#pendingId = receipt.pendingId;
      this.#state = 'candidate-captured';
      return { status: 'candidate', pendingId: receipt.pendingId };
    } catch (error) {
      if (this.#generation === generation && this.#state === 'capture-in-progress') this.#state = submitted ? 'outcome-unknown' : 'discarded';
      const reason = error instanceof Error && ['stale-capture-target', 'confirmation-mismatch', 'invalid-capture-value'].includes(error.message)
        ? error.message : 'capture-transfer-failed';
      return { status: submitted ? 'unknown' : 'discarded', reason };
    } finally {
      for (const role of Object.keys(captured)) delete captured[role];
      targets.length = 0;
    }
  }

  submissionObserved(): void {
    this.#active();
    // A generated fill can be edited afterwards. Capture at the selected
    // submission boundary must compare the current new/confirmation controls.
    if (this.#state !== 'candidate-captured') throw new Error('submission-without-validated-candidate');
    this.#state = 'submission-observed';
  }

  observeOutcome(outcome: 'success-likely' | 'failure-observed' | 'outcome-unknown'): void {
    this.#active();
    if (!['submission-observed', 'success-likely', 'failure-observed', 'outcome-unknown'].includes(this.#state)) throw new Error('outcome-without-submission');
    if (this.#state === 'failure-observed' && outcome !== 'failure-observed') throw new Error('failed-flow-needs-new-selection');
    this.#state = outcome;
  }

  /** Returns a request for host-owned confirmation, never permission to write.
   * A disappearing form must be reported as outcome-unknown by the adapter. */
  saveRequest(action: SaveUpdateRequest['action']): SaveUpdateRequest {
    const selection = this.#active();
    if (!this.#pendingId || this.#decision) throw new Error('no-pending-candidate');
    if (action !== 'discard' && !['success-likely', 'outcome-unknown'].includes(this.#state)) throw new Error('save-without-confirmable-outcome');
    if (action === 'save' && selection.flow !== 'registration') throw new Error('existing-account-requires-update');
    if (action === 'update' && selection.flow === 'registration') throw new Error('registration-requires-save');
    const request = parseSaveUpdateRequest({ version: CONTRACT_VERSION, type: 'save-update-request',
      operation: { operationId: selection.plan.operationId, planDigest: selection.plan.planDigest },
      pendingId: this.#pendingId, itemId: selection.itemId, origin: selection.context.frameOrigin, action });
    this.#decision = request;
    this.#state = 'save-or-update-confirmation';
    return request;
  }

  /** The adapter calls this with the validated host response after the host
   * either confirms the exact selected account write or discards the pending. */
  decisionResolved(receipt: CaptureReceipt & { readonly action: SaveUpdateRequest['action'] }): void {
    this.#active();
    const decision = this.#decision;
    if (this.#state !== 'save-or-update-confirmation' || !decision || !sameOperation(receipt.operation, decision.operation) ||
        receipt.pendingId !== decision.pendingId || receipt.itemId !== decision.itemId || receipt.action !== decision.action) throw new Error('save-receipt-mismatch');
    this.#state = decision.action === 'discard' ? 'discarded' : 'committed';
    this.#selection = null;
    this.#decision = null;
    this.#pendingId = null;
    this.#generation++;
  }

  /** Clear browser metadata on lock, expiry, disconnect or account switch.
   * This does not delete the host's recoverable generated-password history. */
  cancel(): void {
    this.#state = 'discarded';
    this.#selection = null;
    this.#decision = null;
    this.#pendingId = null;
    this.#generation++;
  }
}
