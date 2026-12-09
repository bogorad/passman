/** Versioned, runtime-checked messages shared by the detector, browser adapter,
 * host broker, and tests. Page observations are deliberately separate from
 * value-bearing host messages. */

export const CONTRACT_VERSION = "passsman/7" as const;

export type FieldRole =
  | "username" | "email-identifier" | "current-password" | "new-password"
  | "confirm-new-password" | "otp" | "otp-slot" | "pin" | "recovery-code"
  | "other" | "unknown";

export type AuthFlow =
  | "login" | "identifier-first" | "reauthentication" | "registration"
  | "password-change" | "password-reset" | "otp-challenge"
  | "recovery-challenge" | "non-authentication" | "ambiguous";

export type CredentialNeed =
  | "current-secret-requested" | "new-secret-requested"
  | "one-time-secret-requested" | "identifier-only"
  | "no-secret-control-observed" | "unknown";

export type FillOperation =
  | "login" | "identifier" | "generate-new-password" | "change-password"
  | "otp" | "manual-single-field";

export type OutcomeStatus = "filled" | "abstained" | "cancelled" | "partial";
export type RuleState = "unavailable" | "heuristic" | "blocked" | "targeted";

export interface DocumentIdentity {
  readonly documentId: string | null;
  readonly registeredNonce: string;
  readonly navigationEpoch: number;
  readonly topOrigin: string;
  readonly frameOrigin: string;
  readonly privateContext: boolean;
}

export interface BrowserContext extends DocumentIdentity {
  readonly tabId: number;
  readonly frameId: number;
}

export interface ElementIdentity {
  readonly handle: string;
  readonly rootHandle: string;
}

export interface GroupIdentity {
  readonly groupHandle: string;
  readonly revision: number;
}

export interface OperationIdentity {
  readonly operationId: string;
  readonly planDigest: string;
}

export interface AutocompleteMetadata {
  readonly valid: boolean;
  readonly section: string | null;
  readonly detail: string | null;
  readonly webauthn: boolean;
}

export interface FieldObservation extends ElementIdentity, GroupIdentity {
  readonly nativeFormHandle: string | null;
  readonly elementKind: "input" | "textarea" | "select" | "custom";
  readonly inputType: string | null;
  readonly autocomplete: AutocompleteMetadata;
  readonly featureIds: readonly string[];
  readonly roleScores: Readonly<Partial<Record<FieldRole, number>>>;
  readonly semanticRole: FieldRole | null;
  readonly editable: boolean;
  readonly visibleAtCollection: boolean;
  readonly emptyAtCollection: boolean;
  readonly requiredByMarkup: boolean;
}

export const GROUP_CONTEXT_FLAGS = ["login", "register", "reset", "change", "challenge", "negative", "mixed"] as const;
export type GroupContextFlag = typeof GROUP_CONTEXT_FLAGS[number];

export interface GroupAssessment extends GroupIdentity {
  readonly fields: readonly FieldObservation[];
  readonly hypotheses: readonly { flow: AuthFlow; score: number }[];
  readonly selectedFlow: AuthFlow;
  readonly need: CredentialNeed;
  readonly blockers: readonly string[];
  readonly ruleState: RuleState;
  readonly contextFlags: readonly string[];
  /** Internal detector hints for later UI copy. Not part of the diagnostics wire. */
  readonly delivered?: boolean;
  readonly authenticator?: boolean;
}

export interface FillAssignment {
  readonly handle: string;
  readonly role: FieldRole;
  readonly source: "username" | "saved-password" | "generated-password" | "otp";
}

export interface FillPlan extends GroupIdentity, OperationIdentity {
  readonly document: DocumentIdentity;
  readonly operation: FillOperation;
  readonly assignments: readonly FillAssignment[];
  readonly overwrite: "empty-only" | "explicitly-approved";
  readonly submit: false;
}

export interface FillGrant extends OperationIdentity {
  readonly binding: BrowserContext & GroupIdentity;
  readonly itemId: string;
  readonly expiresAt: number;
  /** The host reserves the grant before releasing any secret. */
  readonly state: "reserved" | "consumed" | "cancelled";
}

export type FillOutcome =
  | { readonly status: "filled"; readonly completedHandles: readonly string[] }
  | { readonly status: "abstained" | "cancelled"; readonly reason: string }
  | { readonly status: "partial"; readonly completedHandles: readonly string[]; readonly reason: string };

export interface SiteRule {
  readonly version: 1;
  readonly exactOrigin: string;
  readonly frameOrigin?: string;
  readonly pathPrefix?: string;
  readonly shadowHostChain?: readonly string[];
  readonly fieldFingerprint: string;
  readonly expectedRole: FieldRole;
  readonly uniqueMatch: true;
  readonly explanation: string;
  readonly expiresAt?: number;
}

export interface UserMapping extends SiteRule {
  readonly mappingId: string;
}

export interface GenerationRequest {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: "generation-request";
  readonly operation: OperationIdentity;
  readonly context: BrowserContext;
  readonly target: GroupIdentity;
  readonly constraints?: { readonly minLength?: number; readonly maxLength?: number; readonly pattern?: string };
}

export interface GenerationResult {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: "generation-result";
  readonly operation: OperationIdentity;
  readonly status: "generated" | "rejected" | "cancelled";
  readonly pendingId?: string;
  /** Value-bearing. Host-to-authorized-recipient only; never an observation. */
  readonly generatedSecret?: string;
  readonly reason?: string;
}

export interface PendingGeneration {
  readonly pendingId: string;
  readonly operation: OperationIdentity;
  readonly itemId: string;
  readonly origin: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly state: "pending" | "confirmed" | "discarded" | "recovered";
}

export interface CaptureRequest {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: "capture-request";
  readonly context: BrowserContext;
  readonly operation: OperationIdentity;
  readonly flow: AuthFlow;
  readonly assignments: readonly FillAssignment[];
}

export interface CaptureResult {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: "capture-result";
  readonly operation: OperationIdentity;
  readonly status: "candidate" | "discarded" | "unknown";
  readonly pendingId?: string;
  /** Value-bearing. Must remain in the host's protected path. */
  readonly captured?: Readonly<Record<string, string>>;
  readonly reason?: string;
}

export interface SaveUpdateRequest {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: "save-update-request";
  readonly operation: OperationIdentity;
  readonly pendingId: string;
  readonly itemId: string;
  readonly origin: string;
  readonly action: "save" | "update" | "discard";
}

export interface LockStateMessage {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: "lock-state";
  readonly locked: boolean;
  readonly expiresAt: number | null;
}

export interface NativeMessage {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: "native-associate" | "native-approve" | "native-cancel" | "native-release";
  readonly requestId: string;
  readonly context: BrowserContext;
  readonly operation: OperationIdentity;
  readonly itemId?: string;
  readonly grantId?: string;
}

export interface DiagnosticEvent {
  readonly version: typeof CONTRACT_VERSION;
  readonly type: "diagnostic";
  readonly code: string;
  readonly status: "info" | "warning" | "error";
  readonly operationId?: string;
  readonly durationMs?: number;
}

export type SecretFreeMessage =
  | { readonly version: typeof CONTRACT_VERSION; readonly type: "observation"; readonly context: BrowserContext; readonly assessment: GroupAssessment }
  | FillPlan | CaptureRequest | SaveUpdateRequest | LockStateMessage | NativeMessage | DiagnosticEvent;

export type ValueBearingMessage = GenerationResult | CaptureResult;

const FIELD_ROLES: readonly FieldRole[] = ["username", "email-identifier", "current-password", "new-password", "confirm-new-password", "otp", "otp-slot", "pin", "recovery-code", "other", "unknown"];
const FLOWS: readonly AuthFlow[] = ["login", "identifier-first", "reauthentication", "registration", "password-change", "password-reset", "otp-challenge", "recovery-challenge", "non-authentication", "ambiguous"];
const NEEDS: readonly CredentialNeed[] = ["current-secret-requested", "new-secret-requested", "one-time-secret-requested", "identifier-only", "no-secret-control-observed", "unknown"];

type RecordValue = Record<string, unknown>;
const isRecord = (value: unknown): value is RecordValue => typeof value === "object" && value !== null && !Array.isArray(value);
const keys = (value: RecordValue): string[] => Object.keys(value);
const strict = (value: unknown, allowed: readonly string[], maxBytes = 64_000): RecordValue => {
  if (!isRecord(value)) throw new TypeError("expected object");
  const encoded = JSON.stringify(value);
  if (encoded === undefined || new TextEncoder().encode(encoded).byteLength > maxBytes) throw new RangeError("message exceeds size limit");
  const unknown = keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) throw new TypeError(`unknown field: ${unknown[0]}`);
  return value;
};
const string = (value: unknown, name: string, max = 512): string => {
  if (typeof value !== "string" || value.length === 0 || value.length > max) throw new TypeError(`invalid ${name}`);
  return value;
};
const optionalString = (value: unknown, name: string, max = 512): string | undefined => value === undefined ? undefined : string(value, name, max);
const boolean = (value: unknown, name: string): boolean => { if (typeof value !== "boolean") throw new TypeError(`invalid ${name}`); return value; };
const integer = (value: unknown, name: string, min = 0): number => { if (!Number.isInteger(value) || (value as number) < min) throw new TypeError(`invalid ${name}`); return value as number; };
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], name: string): T => { if (typeof value !== "string" || !allowed.includes(value as T)) throw new TypeError(`invalid ${name}`); return value as T; };
const array = (value: unknown, name: string, max = 256): unknown[] => { if (!Array.isArray(value) || value.length > max) throw new TypeError(`invalid ${name}`); return value; };

export function parseDocumentIdentity(value: unknown): DocumentIdentity {
  const v = strict(value, ["documentId", "registeredNonce", "navigationEpoch", "topOrigin", "frameOrigin", "privateContext"]);
  return { documentId: v.documentId === null ? null : string(v.documentId, "documentId"), registeredNonce: string(v.registeredNonce, "registeredNonce"), navigationEpoch: integer(v.navigationEpoch, "navigationEpoch"), topOrigin: string(v.topOrigin, "topOrigin"), frameOrigin: string(v.frameOrigin, "frameOrigin"), privateContext: boolean(v.privateContext, "privateContext") };
}

export function parseBrowserContext(value: unknown): BrowserContext {
  const v = strict(value, ["tabId", "frameId", "documentId", "registeredNonce", "navigationEpoch", "topOrigin", "frameOrigin", "privateContext"]);
  return { tabId: integer(v.tabId, "tabId"), frameId: integer(v.frameId, "frameId"), ...parseDocumentIdentity({ documentId: v.documentId, registeredNonce: v.registeredNonce, navigationEpoch: v.navigationEpoch, topOrigin: v.topOrigin, frameOrigin: v.frameOrigin, privateContext: v.privateContext }) };
}

export function parseFieldObservation(value: unknown): FieldObservation {
  const v = strict(value, ["handle", "rootHandle", "nativeFormHandle", "groupHandle", "revision", "elementKind", "inputType", "autocomplete", "featureIds", "roleScores", "semanticRole", "editable", "visibleAtCollection", "emptyAtCollection", "requiredByMarkup"], 16_000);
  const scores = strict(v.roleScores, FIELD_ROLES);
  const roleScores: Partial<Record<FieldRole, number>> = {};
  for (const role of keys(scores)) roleScores[oneOf(role, FIELD_ROLES, "role")] = typeof scores[role] === "number" && Number.isFinite(scores[role] as number) ? scores[role] as number : (() => { throw new TypeError("invalid role score"); })();
  const ac = strict(v.autocomplete, ["valid", "section", "detail", "webauthn"]);
  return { handle: string(v.handle, "handle"), rootHandle: string(v.rootHandle, "rootHandle"), nativeFormHandle: v.nativeFormHandle === null ? null : string(v.nativeFormHandle, "nativeFormHandle"), groupHandle: string(v.groupHandle, "groupHandle"), revision: integer(v.revision, "revision"), elementKind: oneOf(v.elementKind, ["input", "textarea", "select", "custom"], "elementKind"), inputType: v.inputType === null ? null : string(v.inputType, "inputType", 64), autocomplete: { valid: boolean(ac.valid, "autocomplete.valid"), section: ac.section === null ? null : string(ac.section, "autocomplete.section", 64), detail: ac.detail === null ? null : string(ac.detail, "autocomplete.detail", 64), webauthn: boolean(ac.webauthn, "autocomplete.webauthn") }, featureIds: array(v.featureIds, "featureIds", 64).map((x) => string(x, "featureId", 96)), roleScores, semanticRole: v.semanticRole === null ? null : oneOf(v.semanticRole, FIELD_ROLES, "semanticRole"), editable: boolean(v.editable, "editable"), visibleAtCollection: boolean(v.visibleAtCollection, "visibleAtCollection"), emptyAtCollection: boolean(v.emptyAtCollection, "emptyAtCollection"), requiredByMarkup: boolean(v.requiredByMarkup, "requiredByMarkup") };
}

export function parseGroupAssessment(value: unknown): GroupAssessment {
  const v = strict(value, ["groupHandle", "revision", "fields", "hypotheses", "selectedFlow", "need", "blockers", "ruleState", "contextFlags"], 48_000);
  const hypotheses = array(v.hypotheses, "hypotheses", 32).map((item) => { const h = strict(item, ["flow", "score"]); return { flow: oneOf(h.flow, FLOWS, "flow"), score: typeof h.score === "number" && Number.isFinite(h.score) ? h.score : (() => { throw new TypeError("invalid hypothesis score"); })() }; });
  const contextFlags = array(v.contextFlags, "contextFlags", 7).map((x) => oneOf(x, GROUP_CONTEXT_FLAGS, "contextFlag"));
  if (new Set(contextFlags).size !== contextFlags.length) throw new TypeError("duplicate context flag");
  return { groupHandle: string(v.groupHandle, "groupHandle"), revision: integer(v.revision, "revision"), fields: array(v.fields, "fields", 128).map(parseFieldObservation), hypotheses, selectedFlow: oneOf(v.selectedFlow, FLOWS, "selectedFlow"), need: oneOf(v.need, NEEDS, "need"), blockers: array(v.blockers, "blockers", 32).map((x) => string(x, "blocker", 160)), ruleState: oneOf(v.ruleState, ["unavailable", "heuristic", "blocked", "targeted"], "ruleState"), contextFlags };
}

export function parseFillPlan(value: unknown): FillPlan {
  const v = strict(value, ["groupHandle", "revision", "operationId", "planDigest", "document", "operation", "assignments", "overwrite", "submit"], 32_000);
  const assignments = array(v.assignments, "assignments", 32).map((item) => { const a = strict(item, ["handle", "role", "source"]); return { handle: string(a.handle, "assignment.handle"), role: oneOf(a.role, FIELD_ROLES, "assignment.role"), source: oneOf(a.source, ["username", "saved-password", "generated-password", "otp"], "assignment.source") }; });
  if (v.submit !== false) throw new TypeError("submit must be false");
  return { groupHandle: string(v.groupHandle, "groupHandle"), revision: integer(v.revision, "revision"), operationId: string(v.operationId, "operationId"), planDigest: string(v.planDigest, "planDigest", 128), document: parseDocumentIdentity(v.document), operation: oneOf(v.operation, ["login", "identifier", "generate-new-password", "change-password", "otp", "manual-single-field"], "operation"), assignments, overwrite: oneOf(v.overwrite, ["empty-only", "explicitly-approved"], "overwrite"), submit: false };
}

export function parseSiteRule(value: unknown): SiteRule {
  const v = strict(value, ["version", "exactOrigin", "frameOrigin", "pathPrefix", "shadowHostChain", "fieldFingerprint", "expectedRole", "uniqueMatch", "explanation", "expiresAt"], 8_000);
  if (v.version !== 1 || v.uniqueMatch !== true) throw new TypeError("site rule must be version 1 and unique");
  return { version: 1, exactOrigin: string(v.exactOrigin, "exactOrigin", 512), ...(v.frameOrigin === undefined ? {} : { frameOrigin: string(v.frameOrigin, "frameOrigin", 512) }), ...(v.pathPrefix === undefined ? {} : { pathPrefix: string(v.pathPrefix, "pathPrefix", 512) }), ...(v.shadowHostChain === undefined ? {} : { shadowHostChain: array(v.shadowHostChain, "shadowHostChain", 32).map((x) => string(x, "shadowHost", 256)) }), fieldFingerprint: string(v.fieldFingerprint, "fieldFingerprint", 512), expectedRole: oneOf(v.expectedRole, FIELD_ROLES, "expectedRole"), uniqueMatch: true, explanation: string(v.explanation, "explanation", 512), ...(v.expiresAt === undefined ? {} : { expiresAt: integer(v.expiresAt, "expiresAt") }) };
}

export function parseFillGrant(value: unknown): FillGrant {
  const v = strict(value, ["operationId", "planDigest", "binding", "itemId", "expiresAt", "state"], 16_000);
  const binding = strict(v.binding, ["tabId", "frameId", "documentId", "registeredNonce", "navigationEpoch", "topOrigin", "frameOrigin", "privateContext", "groupHandle", "revision"]);
  const browser = parseBrowserContext({ tabId: binding.tabId, frameId: binding.frameId, documentId: binding.documentId, registeredNonce: binding.registeredNonce, navigationEpoch: binding.navigationEpoch, topOrigin: binding.topOrigin, frameOrigin: binding.frameOrigin, privateContext: binding.privateContext });
  return { operationId: string(v.operationId, "operationId"), planDigest: string(v.planDigest, "planDigest", 128), binding: { ...browser, ...parseGroupIdentity({ groupHandle: binding.groupHandle, revision: binding.revision }) }, itemId: string(v.itemId, "itemId"), expiresAt: integer(v.expiresAt, "expiresAt"), state: oneOf(v.state, ["reserved", "consumed", "cancelled"], "grant state") };
}

function parseGroupIdentity(value: unknown): GroupIdentity {
  const v = strict(value, ["groupHandle", "revision"]);
  return { groupHandle: string(v.groupHandle, "groupHandle"), revision: integer(v.revision, "revision") };
}

function parseOperationIdentity(value: unknown): OperationIdentity {
  const v = strict(value, ["operationId", "planDigest"]);
  return { operationId: string(v.operationId, "operationId"), planDigest: string(v.planDigest, "planDigest", 128) };
}

function parseAssignments(value: unknown): FillAssignment[] {
  return array(value, "assignments", 32).map((item) => { const a = strict(item, ["handle", "role", "source"]); return { handle: string(a.handle, "assignment.handle"), role: oneOf(a.role, FIELD_ROLES, "assignment.role"), source: oneOf(a.source, ["username", "saved-password", "generated-password", "otp"], "assignment.source") }; });
}

export function parseGenerationRequest(value: unknown): GenerationRequest {
  const v = strict(value, ["version", "type", "operation", "context", "target", "constraints"], 16_000);
  if (v.version !== CONTRACT_VERSION || v.type !== "generation-request") throw new TypeError("invalid generation request header");
  let constraints: GenerationRequest["constraints"];
  if (v.constraints !== undefined) {
    const c = strict(v.constraints, ["minLength", "maxLength", "pattern"]);
    constraints = { ...(c.minLength === undefined ? {} : { minLength: integer(c.minLength, "minLength", 1) }), ...(c.maxLength === undefined ? {} : { maxLength: integer(c.maxLength, "maxLength", 1) }), ...(c.pattern === undefined ? {} : { pattern: string(c.pattern, "pattern", 512) }) };
    if (constraints.minLength !== undefined && constraints.maxLength !== undefined && constraints.minLength > constraints.maxLength) throw new RangeError("invalid generation range");
  }
  return { version: CONTRACT_VERSION, type: "generation-request", operation: parseOperationIdentity(v.operation), context: parseBrowserContext(v.context), target: parseGroupIdentity(v.target), ...(constraints === undefined ? {} : { constraints }) };
}

export function parseCaptureRequest(value: unknown): CaptureRequest {
  const v = strict(value, ["version", "type", "context", "operation", "flow", "assignments"], 24_000);
  if (v.version !== CONTRACT_VERSION || v.type !== "capture-request") throw new TypeError("invalid capture request header");
  return { version: CONTRACT_VERSION, type: "capture-request", context: parseBrowserContext(v.context), operation: parseOperationIdentity(v.operation), flow: oneOf(v.flow, FLOWS, "flow"), assignments: parseAssignments(v.assignments) };
}

export function parseSaveUpdateRequest(value: unknown): SaveUpdateRequest {
  const v = strict(value, ["version", "type", "operation", "pendingId", "itemId", "origin", "action"], 8_000);
  if (v.version !== CONTRACT_VERSION || v.type !== "save-update-request") throw new TypeError("invalid save/update request header");
  return { version: CONTRACT_VERSION, type: "save-update-request", operation: parseOperationIdentity(v.operation), pendingId: string(v.pendingId, "pendingId"), itemId: string(v.itemId, "itemId"), origin: string(v.origin, "origin"), action: oneOf(v.action, ["save", "update", "discard"], "action") };
}

export function parsePendingGeneration(value: unknown): PendingGeneration {
  const v = strict(value, ["pendingId", "operation", "itemId", "origin", "createdAt", "expiresAt", "state"], 8_000);
  return { pendingId: string(v.pendingId, "pendingId"), operation: parseOperationIdentity(v.operation), itemId: string(v.itemId, "itemId"), origin: string(v.origin, "origin"), createdAt: integer(v.createdAt, "createdAt"), expiresAt: integer(v.expiresAt, "expiresAt"), state: oneOf(v.state, ["pending", "confirmed", "discarded", "recovered"], "pending state") };
}

export function parseLockState(value: unknown): LockStateMessage {
  const v = strict(value, ["version", "type", "locked", "expiresAt"]);
  if (v.version !== CONTRACT_VERSION || v.type !== "lock-state") throw new TypeError("invalid lock state header");
  return { version: CONTRACT_VERSION, type: "lock-state", locked: boolean(v.locked, "locked"), expiresAt: v.expiresAt === null ? null : integer(v.expiresAt, "expiresAt") };
}

export function parseNativeMessage(value: unknown): NativeMessage {
  const v = strict(value, ["version", "type", "requestId", "context", "operation", "itemId", "grantId"], 16_000);
  if (v.version !== CONTRACT_VERSION) throw new TypeError("invalid native message version");
  return { version: CONTRACT_VERSION, type: oneOf(v.type, ["native-associate", "native-approve", "native-cancel", "native-release"], "native message type"), requestId: string(v.requestId, "requestId"), context: parseBrowserContext(v.context), operation: parseOperationIdentity(v.operation), ...(v.itemId === undefined ? {} : { itemId: string(v.itemId, "itemId") }), ...(v.grantId === undefined ? {} : { grantId: string(v.grantId, "grantId") }) };
}

export function parseGenerationResult(value: unknown): GenerationResult {
  const v = strict(value, ["version", "type", "operation", "status", "pendingId", "generatedSecret", "reason"], 16_000);
  if (v.version !== CONTRACT_VERSION || v.type !== "generation-result") throw new TypeError("invalid generation result header");
  const status = oneOf(v.status, ["generated", "rejected", "cancelled"], "status");
  const pendingId = optionalString(v.pendingId, "pendingId");
  const generatedSecret = v.generatedSecret === undefined ? undefined : string(v.generatedSecret, "generatedSecret", 4096);
  const reason = optionalString(v.reason, "reason", 256);
  if (status === "generated" && generatedSecret === undefined) throw new TypeError("generated result needs secret");
  if (status === "generated" && pendingId === undefined) throw new TypeError("generated result needs pending id");
  if (status !== "generated" && generatedSecret !== undefined) throw new TypeError("rejected result cannot carry secret");
  const op = strict(v.operation, ["operationId", "planDigest"]);
  return { version: CONTRACT_VERSION, type: "generation-result", operation: { operationId: string(op.operationId, "operationId"), planDigest: string(op.planDigest, "planDigest", 128) }, status, ...(pendingId === undefined ? {} : { pendingId }), ...(generatedSecret === undefined ? {} : { generatedSecret }), ...(reason === undefined ? {} : { reason }) };
}

export function parseCaptureResult(value: unknown): CaptureResult {
  const v = strict(value, ["version", "type", "operation", "status", "pendingId", "captured", "reason"], 32_000);
  if (v.version !== CONTRACT_VERSION || v.type !== "capture-result") throw new TypeError("invalid capture result header");
  const status = oneOf(v.status, ["candidate", "discarded", "unknown"], "status");
  if (v.captured !== undefined) {
    const capturedEncoded = isRecord(v.captured) ? JSON.stringify(v.captured) : undefined;
    if (!isRecord(v.captured) || capturedEncoded === undefined || new TextEncoder().encode(capturedEncoded).byteLength > 24_000) throw new RangeError("captured payload exceeds size limit");
    const captured = v.captured;
    if (keys(captured).length > 32) throw new RangeError("captured payload has too many fields");
    for (const key of keys(captured)) { string(key, "captured field", 96); string(captured[key], `captured.${key}`, 4096); }
  }
  if (status !== "candidate" && v.captured !== undefined) throw new TypeError("discarded capture cannot carry values");
  const op = strict(v.operation, ["operationId", "planDigest"]);
  return { version: CONTRACT_VERSION, type: "capture-result", operation: { operationId: string(op.operationId, "operationId"), planDigest: string(op.planDigest, "planDigest", 128) }, status, ...(v.pendingId === undefined ? {} : { pendingId: string(v.pendingId, "pendingId") }), ...(v.captured === undefined ? {} : { captured: v.captured as Readonly<Record<string, string>> }), ...(v.reason === undefined ? {} : { reason: string(v.reason, "reason", 256) }) };
}

export function parseObservation(value: unknown): { readonly version: typeof CONTRACT_VERSION; readonly type: "observation"; readonly context: BrowserContext; readonly assessment: GroupAssessment } {
  const v = strict(value, ["version", "type", "context", "assessment"], 64_000);
  if (v.version !== CONTRACT_VERSION || v.type !== "observation") throw new TypeError("invalid observation header");
  return { version: CONTRACT_VERSION, type: "observation", context: parseBrowserContext(v.context), assessment: parseGroupAssessment(v.assessment) };
}

export function parseDiagnostic(value: unknown): DiagnosticEvent {
  const v = strict(value, ["version", "type", "code", "status", "operationId", "durationMs"]);
  if (v.version !== CONTRACT_VERSION || v.type !== "diagnostic") throw new TypeError("invalid diagnostic header");
  const operationId = optionalString(v.operationId, "operationId");
  const durationMs = v.durationMs === undefined ? undefined : integer(v.durationMs, "durationMs");
  return { version: CONTRACT_VERSION, type: "diagnostic", code: string(v.code, "code", 96), status: oneOf(v.status, ["info", "warning", "error"], "status"), ...(operationId === undefined ? {} : { operationId }), ...(durationMs === undefined ? {} : { durationMs }) };
}

export function parseMessage(value: unknown): SecretFreeMessage | ValueBearingMessage {
  if (!isRecord(value)) throw new TypeError("message must be an object");
  if (value.type === "observation") return parseObservation(value);
  if (value.type === "diagnostic") return parseDiagnostic(value);
  throw new TypeError("unsupported message type; use a typed parser for operation payloads");
}

// Native name-list and approval wire types live in broker.ts. Re-exported here
// so callers have one contract entry point.
export {
  MATCH_ERROR_CODES, NO_TOTP_ERROR, pinString, activeOriginAnswer, parseActiveOriginAnswer, parseActiveOriginQuery, parseNativeState, MAX_MATCH_ITEMS, approveRequest, matchRequest, matchesResponse, parseBrokerRequest, parseBrokerResponse, parseMatchItems,
  type ActiveOriginAnswer, type ActiveOriginQuery, type BrokerRequest, type BrokerResponse, type MatchErrorCode, type MatchItem, type NativeState, type PinState,
} from "./broker.js";
