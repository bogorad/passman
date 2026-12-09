import assert from "node:assert/strict";
import test from "node:test";
import type { DocumentIdentity, FieldObservation, GroupAssessment } from "../contracts/index.js";
import { LOCALIZED_PATTERNS, localizedRoleEvidence, normalizeLocalizedText, MappingRepository, ManualSelectionSession, exactOrigin, fieldFingerprint, parseRuleDefinition, resolveRule, type RuleContext, type RuleDefinition } from "./index.js";

const document: DocumentIdentity = { documentId: "doc", registeredNonce: "nonce", navigationEpoch: 1, topOrigin: "https://example.test", frameOrigin: "https://example.test", privateContext: false };
const field: FieldObservation = {
  handle: "password", rootHandle: "root", nativeFormHandle: "form", groupHandle: "group", revision: 1,
  elementKind: "input", inputType: "password", autocomplete: { valid: true, section: null, detail: "current-password", webauthn: false },
  featureIds: [], roleScores: { "current-password": 100 }, semanticRole: "current-password", editable: true,
  visibleAtCollection: true, emptyAtCollection: true, requiredByMarkup: false,
};

function definition(): RuleDefinition {
  return {
    id: "fixture-login", rule: { version: 1, exactOrigin: document.topOrigin, pathPrefix: "/login", fieldFingerprint: fieldFingerprint(field), expectedRole: "current-password", uniqueMatch: true, explanation: "Fixture login field", expiresAt: 100_000 },
    selector: "#password", ownerSelector: "#login", expectedFlow: "login", fixtures: { positive: "P08/single", negative: "P08/duplicate" }, reviewedAt: 1, enabled: true,
  };
}

for (const pattern of LOCALIZED_PATTERNS) {
  test(`localized ${pattern.id}: positive and negative`, () => {
    assert(localizedRoleEvidence(pattern.positive).some((item) => item.featureId === `localized:${pattern.id}`));
    assert(!localizedRoleEvidence(pattern.negative).some((item) => item.featureId === `localized:${pattern.id}`));
  });
}

test("mixed language and normalized labels stay local and specific", () => {
  assert.deepEqual(localizedRoleEvidence("USUARIO / Benutzername").map((item) => item.role), ["username", "username"]);
  assert.equal(normalizeLocalizedText(" ＵｓｅｒName "), "user name");
  for (const label of ["Nueva contraseña", "Nouveau mot de passe", "Neues Passwort", "Новый пароль", "New password"]) {
    assert(localizedRoleEvidence(label).some(({ role }) => role === "new-password"));
    assert(!localizedRoleEvidence(label).some(({ role }) => role === "current-password"));
  }
  assert.deepEqual(localizedRoleEvidence("duration passwordless confirmationAddress"), []);
});

test("rule schema refuses executable, secret-bearing, unreviewed and broad scope data", () => {
  assert.deepEqual(parseRuleDefinition(definition()), definition());
  assert.throws(() => parseRuleDefinition({ ...definition(), script: "alert(1)" }));
  assert.throws(() => parseRuleDefinition({ ...definition(), value: "synthetic-secret" }));
  assert.throws(() => parseRuleDefinition({ ...definition(), rule: { ...definition().rule, expiresAt: undefined } }));
  assert.throws(() => parseRuleDefinition({ ...definition(), rule: { ...definition().rule, exactOrigin: "https://example.test/login" } }));
  assert.throws(() => parseRuleDefinition({ ...definition(), rule: { ...definition().rule, exactOrigin: "https://user:password@example.test" } }));
  assert.throws(() => parseRuleDefinition({ ...definition(), rule: { ...definition().rule, pathPrefix: "/login/../admin" } }));
  assert.throws(() => parseRuleDefinition({ ...definition(), rule: { ...definition().rule, uniqueMatch: false } }));
  assert.throws(() => parseRuleDefinition({ ...definition(), fixtures: { positive: "P08/single" } }));
  assert.equal(exactOrigin("https://EXAMPLE.test:443/"), "https://example.test");
  assert.notEqual(exactOrigin("http://example.test"), exactOrigin("https://example.test"));
  assert.notEqual(exactOrigin("https://example.test:444"), exactOrigin("https://example.test"));
});

test("scope decisions occur before any DOM lookup", () => {
  const context: RuleContext = { document: {} as Document, identity: document, pathname: "/login", now: 50, observe: () => undefined, group: () => undefined, shadowRoot: () => null };
  assert.deepEqual(resolveRule(null, context), { state: "unavailable", reason: "rules-unavailable" });
  assert.equal(resolveRule({ ...definition(), enabled: false }, context).state, "blocked");
  assert.equal(resolveRule(definition(), { ...context, now: 100_000 }).state, "blocked");
  for (const topOrigin of ["https://example.test.evil.test", "https://evil-example.test", "http://example.test", "https://example.test:444"]) {
    assert.equal(resolveRule(definition(), { ...context, identity: { ...document, topOrigin } }).state, "heuristic");
  }
  assert.equal(resolveRule(definition(), { ...context, identity: { ...document, frameOrigin: "https://idp.test" } }).state, "heuristic");
  assert.equal(resolveRule(definition(), { ...context, pathname: "/login-elsewhere" }).state, "heuristic");
});

test("fingerprints contain roles and ownership without entered values", () => {
  assert.notEqual(fieldFingerprint(field), fieldFingerprint({ ...field, semanticRole: "new-password" }));
  assert.notEqual(fieldFingerprint(field), fieldFingerprint({ ...field, nativeFormHandle: null }));
  assert.equal(fieldFingerprint(field), fieldFingerprint({ ...field, handle: "replacement", emptyAtCollection: false }));
  assert(!fieldFingerprint(field).includes("replacement"));
});

test("manual confirmation creates one value-free plan and never a grant", () => {
  const selections = new ManualSelectionSession();
  const preview = selections.prepare({ document, field, role: "current-password", source: "saved-password", overwrite: "empty-only", now: 10 });
  assert.equal(preview.topOrigin, document.topOrigin);
  assert.equal(preview.role, "current-password");
  const plan = selections.confirm(preview.selectionId, { document, field, now: 11 }, { operationId: "operation", planDigest: "digest" });
  assert.equal(plan.operation, "manual-single-field");
  assert.deepEqual(plan.assignments, [{ handle: field.handle, role: "current-password", source: "saved-password" }]);
  assert.equal(plan.submit, false);
  assert.equal("grant" in plan, false);
  assert.throws(() => selections.confirm(preview.selectionId, { document, field, now: 12 }, { operationId: "operation", planDigest: "digest" }), /selection-unavailable/u);
});

test("manual selection refuses incompatible secret roles and preserves edits", () => {
  const selections = new ManualSelectionSession();
  for (const semanticRole of ["new-password", "confirm-new-password", "otp", "pin", "recovery-code", "other"] as const) {
    assert.throws(() => selections.prepare({ document, field: { ...field, semanticRole }, role: "current-password", source: "saved-password", overwrite: "empty-only", now: 10 }), /role-conflict/u);
  }
  assert.throws(() => selections.prepare({ document, field, role: "current-password", source: "otp", overwrite: "empty-only", now: 10 }), /role-conflict/u);
  assert.throws(() => selections.prepare({ document, field: { ...field, semanticRole: null, featureIds: ["contradictory-semantics"] }, role: "current-password", source: "saved-password", overwrite: "empty-only", now: 10 }), /role-conflict/u);
  assert.throws(() => selections.prepare({ document, field: { ...field, semanticRole: null, autocomplete: { ...field.autocomplete, detail: "new-password" } }, role: "current-password", source: "saved-password", overwrite: "empty-only", now: 10 }), /role-conflict/u);
  assert.throws(() => selections.prepare({ document, field: { ...field, emptyAtCollection: false }, role: "current-password", source: "saved-password", overwrite: "empty-only", now: 10 }), /nonempty-field/u);
  const preview = selections.prepare({ document, field, role: "current-password", source: "saved-password", overwrite: "empty-only", now: 10 });
  assert.throws(() => selections.confirm(preview.selectionId, { document, field: { ...field, emptyAtCollection: false }, now: 11 }, { operationId: "operation", planDigest: "digest" }), /nonempty-field/u);
});

test("manual selection cancels on identity, root, owner, group, or role change", () => {
  const selections = new ManualSelectionSession();
  const prepare = () => selections.prepare({ document, field, role: "current-password", source: "saved-password", overwrite: "empty-only", now: 10 });
  const operation = { operationId: "operation", planDigest: "digest" };
  for (const changed of [{ ...document, documentId: "other" }, { ...document, registeredNonce: "other" }, { ...document, navigationEpoch: 2 }, { ...document, privateContext: true }, { ...document, frameOrigin: "https://idp.test" }]) {
    assert.throws(() => selections.confirm(prepare().selectionId, { document: changed, field, now: 11 }, operation), /document-changed/u);
  }
  for (const changed of [{ ...field, handle: "replacement" }, { ...field, rootHandle: "other" }, { ...field, nativeFormHandle: "other" }, { ...field, groupHandle: "other" }, { ...field, revision: 2 }, { ...field, semanticRole: "new-password" as const }]) {
    assert.throws(() => selections.confirm(prepare().selectionId, { document, field: changed, now: 11 }, operation), /target-changed/u);
  }
  assert.throws(() => selections.confirm(prepare().selectionId, { document, field, now: 120_010 }, operation), /selection-expired/u);
  const cancelled = prepare();
  selections.cancel(cancelled.selectionId);
  assert.throws(() => selections.confirm(cancelled.selectionId, { document, field, now: 11 }, operation), /selection-unavailable/u);
  const cleared = prepare();
  selections.clear();
  assert.throws(() => selections.confirm(cleared.selectionId, { document, field, now: 11 }, operation), /selection-unavailable/u);
});

test("confirmed manual role projects only the same live unknown target", () => {
  const selections = new ManualSelectionSession();
  const unknown: FieldObservation = { ...field, inputType: "text", semanticRole: null, autocomplete: { valid: false, detail: null, section: null, webauthn: false } };
  const preview = selections.prepare({ document, field: unknown, role: "username", source: "username", overwrite: "empty-only", now: 10 });
  const plan = selections.confirm(preview.selectionId, { document, field: unknown, now: 11 }, { operationId: "operation", planDigest: "digest" });
  assert.equal(selections.project(plan, document, unknown, 12)?.semanticRole, "username");
  const group: GroupAssessment = { groupHandle: field.groupHandle, revision: field.revision, fields: [unknown], selectedFlow: "non-authentication", hypotheses: [], need: "no-secret-control-observed", blockers: [], ruleState: "heuristic", contextFlags: [] };
  assert.equal(selections.projectGroup(plan, document, group, 12), null);
  assert.equal(selections.projectGroup(plan, document, group, 12, mapped => ({ ...group, fields: [mapped], selectedFlow: "identifier-first", need: "identifier-only" }))?.ruleState, "targeted");
  assert.equal(selections.projectGroup(plan, document, group, 12, mapped => ({ ...group, fields: [mapped], blockers: ["contradictory-flow"] })), null);
  assert.equal(selections.project({ ...plan, planDigest: "other" }, document, unknown, 12), null);
  assert.equal(selections.project(plan, document, { ...unknown, handle: "replacement" }, 12), null);
  assert.equal(selections.project(plan, document, unknown, 12), null);
});

test("mapping persistence supports inspect, disable, delete and context isolation", async () => {
  let stored: unknown;
  const mappings = new MappingRepository({ read: async () => stored, write: async (value) => { stored = structuredClone(value); } });
  await mappings.save(definition(), false);
  assert.equal((await mappings.inspect(false)).length, 1);
  assert.deepEqual(await mappings.inspect(true), []);
  await assert.rejects(mappings.save(definition(), true), /context mismatch/u);
  await mappings.disable(definition().id, true);
  assert.equal((await mappings.inspect(false))[0]?.definition.enabled, true);
  await mappings.disable(definition().id, false);
  assert.equal((await mappings.inspect(false))[0]?.definition.enabled, false);
  await mappings.remove(definition().id, true);
  assert.equal((await mappings.inspect(false)).length, 1);
  await mappings.remove(definition().id, false);
  assert.deepEqual(await mappings.inspect(false), []);
  assert.throws(() => mappings.save({ ...definition(), value: "synthetic-secret" } as RuleDefinition, false));
});

test("mapping writes serialize and invalid stored metadata fails visibly", async () => {
  let stored: unknown;
  const mappings = new MappingRepository({ read: async () => structuredClone(stored), write: async (value) => { stored = structuredClone(value); } });
  await Promise.all([mappings.save(definition(), false), mappings.save({ ...definition(), id: "second" }, false)]);
  assert.equal((await mappings.inspect(false)).length, 2);
  stored = [{ definition: definition(), privateContext: false, password: "synthetic-secret" }];
  await assert.rejects(mappings.inspect(false), /metadata/u);
});
