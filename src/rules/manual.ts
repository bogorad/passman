import { parseDocumentIdentity, parseFieldObservation, parseFillPlan, type DocumentIdentity, type FieldObservation, type FieldRole, type FillAssignment, type FillPlan, type GroupAssessment, type OperationIdentity } from "../contracts/index.js";
import { exactOrigin, fieldFingerprint, fieldRoleCompatible } from "./site-rules.js";

export interface ManualPreview {
  readonly selectionId: string;
  readonly topOrigin: string;
  readonly frameOrigin: string;
  readonly role: FieldRole;
  readonly source: FillAssignment["source"];
  readonly overwrite: FillPlan["overwrite"];
  readonly fieldHandle: string;
  readonly expiresAt: number;
}

export interface ManualSelectionInput {
  readonly document: DocumentIdentity;
  readonly field: FieldObservation;
  readonly role: FieldRole;
  readonly source: FillAssignment["source"];
  readonly overwrite: FillPlan["overwrite"];
  readonly now: number;
}

interface PendingSelection {
  readonly preview: ManualPreview;
  readonly document: DocumentIdentity;
  readonly field: FieldObservation;
}

function sameDocument(a: DocumentIdentity, b: DocumentIdentity): boolean {
  return a.documentId === b.documentId && a.registeredNonce === b.registeredNonce &&
    a.navigationEpoch === b.navigationEpoch && a.privateContext === b.privateContext &&
    a.topOrigin === b.topOrigin && a.frameOrigin === b.frameOrigin;
}

function sourceCompatible(source: FillAssignment["source"], role: FieldRole): boolean {
  switch (source) {
    case "username": return role === "username" || role === "email-identifier";
    case "saved-password": return role === "current-password";
    case "generated-password": return role === "new-password" || role === "confirm-new-password";
    case "otp": return role === "otp";
  }
}

/** Browser-owned UI prepares and confirms this selection. A page click may
 * request a preview, but it must never call confirm through an unverified
 * message route. This class creates no grant and does no credential lookup.
 * The adapter must also bind its instance to the requesting tab/frame. */
export class ManualSelectionSession {
  #pending = new Map<string, PendingSelection>();
  #confirmed = new Map<string, { readonly selection: PendingSelection; readonly plan: FillPlan }>();
  #counter = 0;

  prepare(input: ManualSelectionInput): ManualPreview {
    const document = parseDocumentIdentity(input.document);
    exactOrigin(document.topOrigin);
    exactOrigin(document.frameOrigin);
    const field = parseFieldObservation(input.field);
    if (!Number.isSafeInteger(input.now) || input.now < 0) throw new TypeError("invalid time");
    this.expire(input.now);
    if (this.#pending.size >= 32) throw new RangeError("too many pending selections");
    if (!field.editable || !field.visibleAtCollection || field.elementKind !== "input") throw new TypeError("target-ineligible");
    if (!sourceCompatible(input.source, input.role) || !fieldRoleCompatible(field, input.role)) throw new TypeError("role-conflict");
    if (!["empty-only", "explicitly-approved"].includes(input.overwrite)) throw new TypeError("invalid overwrite policy");
    if (!field.emptyAtCollection && input.overwrite !== "explicitly-approved") throw new TypeError("nonempty-field");
    // The identifier is correlation, not a capability. Authority remains at the
    // browser-owned sender check and host approval, not in an unguessable token.
    const selectionId = `selection-${++this.#counter}`;
    const preview: ManualPreview = Object.freeze({
      selectionId, topOrigin: document.topOrigin, frameOrigin: document.frameOrigin,
      role: input.role, source: input.source, overwrite: input.overwrite,
      fieldHandle: field.handle, expiresAt: input.now + 120_000,
    });
    this.#pending.set(selectionId, { preview, document, field });
    return preview;
  }

  confirm(selectionId: string, current: { readonly document: DocumentIdentity; readonly field: FieldObservation; readonly now: number }, operation: OperationIdentity): FillPlan {
    const selected = this.#pending.get(selectionId);
    this.#pending.delete(selectionId);
    if (!selected) throw new TypeError("selection-unavailable");
    if (!Number.isSafeInteger(current.now) || current.now < selected.preview.expiresAt - 120_000 || current.now >= selected.preview.expiresAt) throw new TypeError("selection-expired");
    const document = parseDocumentIdentity(current.document);
    const field = parseFieldObservation(current.field);
    if (!sameDocument(selected.document, document)) throw new TypeError("document-changed");
    if (field.handle !== selected.field.handle || field.rootHandle !== selected.field.rootHandle ||
      field.groupHandle !== selected.field.groupHandle || field.revision !== selected.field.revision ||
      field.nativeFormHandle !== selected.field.nativeFormHandle || fieldFingerprint(field) !== fieldFingerprint(selected.field)) throw new TypeError("target-changed");
    if (!field.editable || !field.visibleAtCollection) throw new TypeError("target-ineligible");
    if (!field.emptyAtCollection && selected.preview.overwrite !== "explicitly-approved") throw new TypeError("nonempty-field");
    const plan = parseFillPlan({
      ...operation, document, groupHandle: field.groupHandle, revision: field.revision,
      operation: "manual-single-field", assignments: [{ handle: field.handle, role: selected.preview.role, source: selected.preview.source }],
      overwrite: selected.preview.overwrite, submit: false,
    });
    this.#confirmed.set(plan.operationId, { selection: selected, plan });
    return plan;
  }

  /** Project one explicitly confirmed unknown field for the live filler. The
   * original handle, root, owner, group, revision and fingerprint still bind
   * it. This does not turn the whole group into a login or grant permission. */
  project(operation: OperationIdentity, document: DocumentIdentity, field: FieldObservation, now: number): FieldObservation | null {
    const confirmed = this.#confirmed.get(operation.operationId);
    if (!confirmed || confirmed.plan.planDigest !== operation.planDigest) return null;
    const { selection } = confirmed;
    if (now >= selection.preview.expiresAt || now < selection.preview.expiresAt - 120_000 || !sameDocument(selection.document, document) ||
        field.handle !== selection.field.handle || field.rootHandle !== selection.field.rootHandle ||
        field.nativeFormHandle !== selection.field.nativeFormHandle || field.groupHandle !== selection.field.groupHandle ||
        field.revision !== selection.field.revision || fieldFingerprint(field) !== fieldFingerprint(selection.field) ||
        !fieldRoleCompatible(field, selection.preview.role) || !field.editable || !field.visibleAtCollection) {
      this.#confirmed.delete(operation.operationId);
      return null;
    }
    return { ...field, semanticRole: selection.preview.role, featureIds: [...field.featureIds, "manual:confirmed"] };
  }

  retire(operationId: string): void { this.#confirmed.delete(operationId); }

  projectGroup(operation: OperationIdentity, document: DocumentIdentity, group: GroupAssessment, now: number,
    reclassify?: (field: FieldObservation) => GroupAssessment | undefined): GroupAssessment | null {
    const confirmed = this.#confirmed.get(operation.operationId);
    if (!confirmed || group.groupHandle !== confirmed.plan.groupHandle || group.revision !== confirmed.plan.revision ||
        group.ruleState === "blocked" || group.ruleState === "unavailable" ||
        group.blockers.some((blocker) => blocker !== "ambiguous-assignment")) return null;
    const current = group.fields.find((candidate) => candidate.handle === confirmed.selection.field.handle);
    const projected = current ? this.project(operation, document, current, now) : null;
    if (!projected) return null;
    // Unknown-role rescue needs the detector to evaluate the real current
    // heading/submitter context after this role is applied. Reclassifying with
    // empty context could hide a registration or payment contradiction.
    const assessed = projected.semanticRole === current!.semanticRole ? group : reclassify?.(projected);
    if (!assessed || assessed.groupHandle !== group.groupHandle || assessed.revision !== group.revision ||
      assessed.blockers.some((blocker) => blocker !== "ambiguous-assignment") ||
      assessed.ruleState === "blocked" || assessed.ruleState === "unavailable") return null;
    // Manual selection resolves which one field is intended. It does not clear
    // a contradictory flow, unsupported control, or incomplete collection.
    return { ...assessed, fields: [projected], ruleState: "targeted", blockers: [] };
  }

  cancel(selectionId: string): void { this.#pending.delete(selectionId); }
  clear(): void { this.#pending.clear(); this.#confirmed.clear(); }
  expire(now: number): void {
    for (const [id, selection] of this.#pending) if (selection.preview.expiresAt <= now) this.#pending.delete(id);
    for (const [id, confirmed] of this.#confirmed) if (confirmed.selection.preview.expiresAt <= now) this.#confirmed.delete(id);
  }
}
