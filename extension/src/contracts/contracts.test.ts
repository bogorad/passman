import test from "node:test";
import assert from "node:assert/strict";
import { CONTRACT_VERSION, parseCaptureResult, parseFieldObservation, parseFillGrant, parseGenerationResult, parseObservation } from "./index.js";

const field = {
  handle: "field-1", rootHandle: "root-1", nativeFormHandle: "form-1", groupHandle: "group-1", revision: 1,
  elementKind: "input", inputType: "text", autocomplete: { valid: true, section: null, detail: "username", webauthn: false },
  featureIds: ["autocomplete:username"], roleScores: { username: 100 }, semanticRole: "username",
  editable: true, visibleAtCollection: true, emptyAtCollection: true, requiredByMarkup: false,
};

test("accepts a bounded secret-free observation", () => {
  const parsed = parseObservation({ version: CONTRACT_VERSION, type: "observation", context: {
    tabId: 1, frameId: 0, documentId: "doc-1", registeredNonce: "nonce-1", navigationEpoch: 1,
    topOrigin: "https://example.test", frameOrigin: "https://example.test", privateContext: false,
  }, assessment: { groupHandle: "group-1", revision: 1, fields: [field], hypotheses: [{ flow: "login", score: 1 }], selectedFlow: "login", need: "current-secret-requested", blockers: [], ruleState: "heuristic", contextFlags: ["login"] } });
  assert.equal(parsed.assessment.fields[0]?.semanticRole, "username");
});

test("rejects unknown fields and values in observations", () => {
  assert.throws(() => parseFieldObservation({ ...field, value: "secret" }), /unknown field/);
});

test("rejects a generated result without pending recovery state", () => {
  assert.throws(() => parseGenerationResult({ version: CONTRACT_VERSION, type: "generation-result", operation: { operationId: "op", planDigest: "digest" }, status: "generated", generatedSecret: "synthetic" }), /pending id/);
});

test("accepts value-bearing results only in their dedicated schemas", () => {
  const operation = { operationId: "op", planDigest: "digest" };
  const generated = parseGenerationResult({ version: CONTRACT_VERSION, type: "generation-result", operation, status: "generated", pendingId: "pending-1", generatedSecret: "synthetic" });
  const captured = parseCaptureResult({ version: CONTRACT_VERSION, type: "capture-result", operation, status: "candidate", pendingId: "pending-2", captured: { username: "person@example.test", password: "synthetic" } });
  assert.equal(generated.pendingId, "pending-1");
  assert.equal(captured.pendingId, "pending-2");
});

test("a valid grant accepts browser and group context together", () => {
  const grant = parseFillGrant({ operationId: "op", planDigest: "digest", itemId: "item", expiresAt: 1000, state: "reserved", binding: {
    tabId: 1, frameId: 0, documentId: "doc", registeredNonce: "nonce", navigationEpoch: 1,
    topOrigin: "https://example.invalid", frameOrigin: "https://example.invalid", privateContext: false,
    groupHandle: "group", revision: 1,
  } });
  assert.equal(grant.binding.groupHandle, "group");
  assert.equal(grant.binding.frameId, 0);
});

test("capture size uses UTF-8 bytes rather than JavaScript character count", () => {
  assert.throws(() => parseCaptureResult({ version: CONTRACT_VERSION, type: "capture-result",
    operation: { operationId: "op", planDigest: "digest" }, status: "candidate",
    captured: { a: "界".repeat(4000), b: "界".repeat(4000), c: "界".repeat(4000) },
  }), /size limit/);
});

test("invalid roles and oversized field observations are rejected", () => {
  assert.throws(() => parseFieldObservation({ ...field, semanticRole: "payment" }), /semanticRole/);
  assert.throws(() => parseFieldObservation({ ...field, featureIds: Array(64).fill("界".repeat(96)) }), /size limit/);
});
