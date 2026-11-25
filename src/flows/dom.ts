import { parseFillPlan, type CaptureRequest, type CaptureResult, type FieldObservation, type FillAssignment, type FillPlan } from '../contracts/index.js';
import { groupFailure, type FillAdapter } from '../fill/index.js';
import { exposureFailure, frameExposureFailure, mutableControl, readValue } from '../fill/dom.js';
import type { CapturePort, CaptureReceipt } from './index.js';

export interface DOMCaptureAdapter extends Pick<FillAdapter, 'currentContext' | 'resolve' | 'isOwnedUI' | 'isFrameExposed'> {
  isCaptureAuthorized(request: CaptureRequest, itemId: string): boolean;
  submitCapture(request: CaptureRequest, result: CaptureResult, itemId: string): Promise<CaptureReceipt>;
}

function assignmentFor(observation: FieldObservation): FillAssignment | null {
  const role = observation.semanticRole;
  if (role === 'username' || role === 'email-identifier') return { handle: observation.handle, role, source: 'username' };
  if (role === 'current-password') return { handle: observation.handle, role, source: 'saved-password' };
  if (role === 'new-password' || role === 'confirm-new-password') return { handle: observation.handle, role, source: 'generated-password' };
  return null;
}

/** Create per selected capture. No event listeners, field enumeration, value
 * cache or page-world messaging. Node snapshots are weak and value-free. */
export function createDOMCapturePort(adapter: DOMCaptureAdapter, selectedPlan: FillPlan): CapturePort<Element> {
  const plan = parseFillPlan(selectedPlan);
  const snapshots = new WeakMap<Element, { root: Node; form: HTMLFormElement | null; observation: FieldObservation }>();
  return {
    context: () => adapter.currentContext(),
    isAuthorized: (request, itemId) => adapter.isCaptureAuthorized(request, itemId),
    resolve(handle) {
      const resolved = adapter.resolve(handle);
      if (!resolved) return null;
      const assignment = assignmentFor(resolved.observation);
      const control = assignment && mutableControl(resolved.element, assignment);
      if (!control) return null;
      if (!snapshots.has(resolved.element)) snapshots.set(resolved.element, {
        root: resolved.element.getRootNode(), form: control.form, observation: resolved.observation,
      });
      return resolved.element;
    },
    validate(target, expected) {
      const initial = snapshots.get(target);
      const live = adapter.resolve(expected.handle);
      if (!initial || !live || live.element !== target) return false;
      const observation = live.observation;
      const assignment = assignmentFor(observation);
      const control = assignment && mutableControl(target, assignment);
      if (groupFailure(plan, live.group) !== null ||
          !plan.assignments.some((assignment) => assignment.handle === expected.handle && assignment.role === expected.role) ||
          frameExposureFailure(target, adapter.isOwnedUI, () => {
            const context = adapter.currentContext();
            return context !== null && adapter.isFrameExposed?.(context) === true;
          }) !== null) return false;
      return control !== null && observation.handle === expected.handle && observation.semanticRole === expected.role &&
        observation.groupHandle === expected.groupHandle && observation.revision === expected.revision && observation.editable &&
        observation.rootHandle === initial.observation.rootHandle && observation.nativeFormHandle === initial.observation.nativeFormHandle &&
        control.form === initial.form && target.getRootNode() === initial.root && exposureFailure(target, adapter.isOwnedUI) === null;
    },
    read(target) {
      const initial = snapshots.get(target);
      const assignment = initial && assignmentFor(initial.observation);
      const control = assignment && mutableControl(target, assignment);
      if (!control) throw new Error('stale-capture-target');
      return readValue(control);
    },
    submit: (request, result, itemId) => adapter.submitCapture(request, result, itemId),
  };
}
