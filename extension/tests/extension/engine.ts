import { collectDocument, assignFields, selectGroup } from '../../src/detector/index.js';
import { DocumentLifecycle } from '../../src/chrome/index.js';
import type { BrowserContext, FillGrant, FillOperation, FillPlan, GroupAssessment } from '../../src/contracts/index.js';
import { createFiller, type PreparedFill } from '../../src/fill/index.js';

// Test-only observation surface. It uses production collection and lifecycle
// code. There is no DOM/window message listener or credential lookup here.
let current: readonly GroupAssessment[] = [];
let collectedRevision = -1;
const lifecycle = new DocumentLifecycle({
  document,
  probeShadowRoot: (host) => host instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(host) : host.shadowRoot,
  onChange: (snapshot) => { current = collectDocument(document, snapshot); collectedRevision = snapshot.revision; },
  onInvalidate: () => { current = []; },
});
lifecycle.start();

// Synthetic approval exists only in this fixture entry point. The packaged
// extension uses the native host. Keep these tests distinct from native proof.
const fixtureContext: BrowserContext = { documentId: 'fixture-document', registeredNonce: 'fixture-nonce',
  navigationEpoch: 0, topOrigin: location.origin, frameOrigin: location.origin, privateContext: false, tabId: 1, frameId: 0 };
let activeGrant: FillGrant | null = null;
let prepared: PreparedFill | null = null;
let sequence = 0;
let clockOffset = 0;
const fixtureNow = () => Date.now() + clockOffset;
const filler = createFiller({
  now: fixtureNow,
  currentContext: () => fixtureContext,
  resolve: (handle) => {
    const snapshot = lifecycle.flush();
    const groups = collectDocument(document, snapshot);
    const element = lifecycle.resolve(handle);
    const group = groups.find((group) => group.fields.some((field) => field.handle === handle));
    const observation = group?.fields.find((field) => field.handle === handle);
    return element && observation && group ? { element, observation, group } : null;
  },
  isGrantActive: (grant) => activeGrant?.operationId === grant.operationId,
});

chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (sender.id !== chrome.runtime.id || typeof message !== 'object' || message === null || !('type' in message)) return;
  if (message.type === 'engine:advance-clock') {
    const milliseconds = (message as { milliseconds?: unknown }).milliseconds;
    if (!Number.isSafeInteger(milliseconds) || (milliseconds as number) < 0 || (milliseconds as number) > 300_000) return;
    clockOffset += milliseconds as number;
    respond({ status: 'advanced' }); return;
  }
  if (message.type === 'engine:retry') { lifecycle.retry(); respond({ requested: true }); return; }
  if (message.type === 'engine:stop') { lifecycle.stop(); respond({ state: lifecycle.snapshot().state }); return; }
  if (message.type === 'engine:start') { lifecycle.start(); respond({ requested: true }); return; }
  if (message.type === 'engine:prepare') {
    if (prepared) filler.cancel(prepared);
    prepared = null;
    activeGrant = null;
    const options = message as { fieldId?: string; operation?: FillOperation; overwrite?: boolean };
    const snapshot = lifecycle.flush();
    const groups = collectDocument(document, snapshot);
    const selected = options.fieldId ? groups.find((group) => group.fields.some((field) => lifecycle.resolve(field.handle)?.id === options.fieldId)) : selectGroup(groups).group;
    if (!selected) { respond({ status: 'abstained', reason: 'ambiguous-group' }); return; }
    const assignment = assignFields(selected, options.operation ?? 'login');
    if (assignment.reason) { respond({ status: 'abstained', reason: assignment.reason }); return; }
    const { tabId: _tab, frameId: _frame, ...documentIdentity } = fixtureContext;
    const plan: FillPlan = { document: documentIdentity, groupHandle: selected.groupHandle, revision: selected.revision,
      operationId: `fixture-operation-${++sequence}`, planDigest: `fixture-plan-${sequence}`,
      operation: options.operation ?? 'login', assignments: assignment.assignments,
      overwrite: options.overwrite ? 'explicitly-approved' : 'empty-only', submit: false };
    const result = filler.prepare(plan);
    if (result.status === 'prepared') prepared = result.prepared;
    respond({ status: result.status, ...('reason' in result ? { reason: result.reason } : {}) }); return;
  }
  if (message.type === 'engine:ready') {
    respond(prepared ? filler.revalidate(prepared) : { status: 'abstained', reason: 'no-prepared-plan' }); return;
  }
  if (message.type === 'engine:commit') {
    if (!prepared) { respond({ status: 'cancelled', reason: 'no-prepared-plan' }); return; }
    const options = message as { revoked?: boolean; expired?: boolean; oversized?: boolean };
    const grant: FillGrant = { ...prepared.plan, binding: { ...fixtureContext, groupHandle: prepared.plan.groupHandle, revision: prepared.plan.revision },
      itemId: 'fixture-item', state: 'reserved', expiresAt: fixtureNow() + (options.expired ? -1 : 30_000) };
    // Project only the actual grant schema. Plans and grants stay separate.
    const actualGrant: FillGrant = { operationId: grant.operationId, planDigest: grant.planDigest, binding: grant.binding,
      itemId: grant.itemId, state: grant.state, expiresAt: grant.expiresAt };
    activeGrant = options.revoked ? null : actualGrant;
    const values = Object.fromEntries(prepared.plan.assignments.map((assignment, index) => [assignment.handle,
      assignment.source === 'username' ? 'fixture-person@example.invalid' : assignment.source === 'otp'
        ? assignment.role === 'otp-slot' ? String(index % 10) : '012345'
        : assignment.source === 'generated-password' ? 'Fixture-New-Secret-42' : options.oversized ? 'x'.repeat(100) : 'Fixture-Current-Secret-42']));
    respond(filler.commit(prepared, actualGrant, values)); activeGrant = null; return;
  }
  if (message.type !== 'engine:inspect') return;
  const snapshot = lifecycle.snapshot();
  const groups = current.map((group) => ({
    ...group,
    fields: group.fields.map((field) => {
      const element = lifecycle.resolve(field.handle);
      return { ...field, fixtureId: element instanceof Element ? element.getAttribute('data-fixture-field') ?? element.id : null };
    }),
    assignment: assignFields(group, 'login' satisfies FillOperation),
  }));
  respond({ groups, revision: snapshot.revision, pending: snapshot.pending || collectedRevision !== snapshot.revision,
    rootCount: snapshot.roots.length, state: snapshot.state,
    selection: selectGroup(current, snapshot.focusedElement ? snapshot.handleFor(snapshot.focusedElement) : undefined) });
});
