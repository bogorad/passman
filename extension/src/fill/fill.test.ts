import assert from "node:assert/strict";
import test from "node:test";
import type { FillPlan, GroupAssessment } from "../contracts/index.js";
import { assignmentAllowed, exactOrigin, groupFailure, overwriteForTargets, planFailure, sameDocument, valuesForPlan } from "./index.js";

const document = { documentId: "document-a", registeredNonce: "nonce-a", navigationEpoch: 1,
  topOrigin: "https://login.example.test", frameOrigin: "https://login.example.test", privateContext: false };
const plan: FillPlan = { document, operationId: "operation-a", planDigest: "digest-a", groupHandle: "form-a", revision: 3,
  operation: "login", assignments: [{ handle: "user", role: "username", source: "username" },
    { handle: "password", role: "current-password", source: "saved-password" }], overwrite: "empty-only", submit: false };

test("exact origin includes scheme and port and refuses URL lookalikes or opaque locations", () => {
  assert.equal(exactOrigin("https://login.example.test"), "https://login.example.test");
  assert.equal(exactOrigin("https://login.example.test:8443"), "https://login.example.test:8443");
  for (const invalid of ["https://login.example.test/", "https://login.example.test/path", "https://user@login.example.test", "null", "about:blank", "file:///tmp/login", "https://login.example.test:443"]) assert.equal(exactOrigin(invalid), null);
  assert.notEqual(exactOrigin("https://login.example.test"), exactOrigin("http://login.example.test"));
  assert.notEqual(exactOrigin("https://login.example.test"), exactOrigin("https://login.example.test.attacker.test"));
});

test("same URL cannot substitute another document, frame origin, epoch or private context", () => {
  assert.equal(sameDocument(document, { ...document }), true);
  for (const change of [{ documentId: "document-b" }, { registeredNonce: "nonce-b" }, { navigationEpoch: 2 }, { privateContext: true }, { frameOrigin: "https://idp.example.test" }]) assert.equal(sameDocument(document, { ...document, ...change }), false);
});

test("saved passwords cannot fill new passwords, OTP, static PIN or recovery roles", () => {
  assert.equal(assignmentAllowed({ handle: "p", role: "current-password", source: "saved-password" }), true);
  for (const role of ["new-password", "confirm-new-password", "otp", "otp-slot", "pin", "recovery-code", "other", "unknown"] as const)
    assert.equal(assignmentAllowed({ handle: "p", role, source: "saved-password" }), false);
  assert.equal(planFailure(plan), null);
});

test("explicit operation cannot substitute registration or duplicate current secrets", () => {
  assert.equal(planFailure({ ...plan, assignments: [{ handle: "p", role: "new-password", source: "generated-password" }] }), "operation-role-mismatch");
  assert.equal(planFailure({ ...plan, assignments: [...plan.assignments, { handle: "p2", role: "current-password", source: "saved-password" }] }), "duplicate-source-target");
  assert.equal(planFailure({ ...plan, operation: "identifier" }), "operation-role-mismatch");
  assert.equal(planFailure({ ...plan, assignments: [plan.assignments[0]!, plan.assignments[0]!] }), "invalid-assignments");
});

test("change operation keeps existing and new values separate and verifies confirmation", () => {
  const change: FillPlan = { ...plan, operation: "change-password", assignments: [
    { handle: "old", role: "current-password", source: "saved-password" },
    { handle: "new", role: "new-password", source: "generated-password" },
    { handle: "confirm", role: "confirm-new-password", source: "generated-password" },
  ] };
  assert.equal(planFailure(change), null);
  assert.deepEqual(valuesForPlan(change, { old: "SYNTHETIC-old", new: "SYNTHETIC-new", confirm: "SYNTHETIC-new" }),
    { "saved-password": "SYNTHETIC-old", "generated-password": "SYNTHETIC-new" });
  assert.equal(valuesForPlan(change, { old: "SYNTHETIC-old", new: "SYNTHETIC-new", confirm: "SYNTHETIC-different" }), null);
  assert.equal(planFailure({ ...change, assignments: change.assignments.filter(a => a.role !== "new-password") }), "invalid-new-password-pair");
});

test("native payload requires each exact handle and refuses extra or absent values", () => {
  assert.deepEqual(valuesForPlan(plan, { user: "SYNTHETIC-user", password: "SYNTHETIC-password" }), { username: "SYNTHETIC-user", "saved-password": "SYNTHETIC-password" });
  assert.equal(valuesForPlan(plan, { user: "SYNTHETIC-user" }), null);
  assert.equal(valuesForPlan(plan, { user: "SYNTHETIC-user", password: "SYNTHETIC-password", attacker: "extra" }), null);
  assert.equal(valuesForPlan(plan, { user: "SYNTHETIC-user", password: "" }), null);
});

test("segmented OTP preserves leading zeroes and rejects full-code replication or mixed components", () => {
  const otp: FillPlan = { ...plan, operation: "otp", assignments: [0, 1, 2, 3].map(n => ({ handle: `slot-${n}`, role: "otp-slot", source: "otp" })) };
  assert.equal(planFailure(otp), null);
  assert.deepEqual(valuesForPlan(otp, { "slot-0": "0", "slot-1": "1", "slot-2": "2", "slot-3": "3" }), { otp: "0123" });
  assert.equal(valuesForPlan(otp, { "slot-0": "0123", "slot-1": "0123", "slot-2": "0123", "slot-3": "0123" }), null);
  assert.equal(planFailure({ ...otp, assignments: [...otp.assignments, { handle: "other", role: "otp", source: "otp" }] }), "mixed-otp-targets");
});

test("manual mode requires one compatible selected field", () => {
  assert.equal(planFailure({ ...plan, operation: "manual-single-field", assignments: [plan.assignments[1]!] }), null);
  assert.equal(planFailure({ ...plan, operation: "manual-single-field" }), "invalid-manual-target");
  assert.equal(planFailure({ ...plan, operation: "manual-single-field", assignments: [{ handle: "slot", role: "otp-slot", source: "otp" }] }), "invalid-manual-target");
  assert.equal(planFailure({ ...plan, operation: "manual-single-field", assignments: [{ handle: "pin", role: "pin", source: "saved-password" }] }), "forbidden-role");
});

test("live group flow can invalidate a plan even when every identity and role stays unchanged", () => {
  const group: GroupAssessment = { groupHandle: plan.groupHandle, revision: plan.revision,
    fields: [], hypotheses: [{ flow: "login", score: 100 }], selectedFlow: "login", need: "current-secret-requested", blockers: [], ruleState: "heuristic", contextFlags: [] };
  assert.equal(groupFailure(plan, group), null);
  assert.equal(groupFailure(plan, { ...group, selectedFlow: "registration" }), "changed-flow");
  assert.equal(groupFailure(plan, { ...group, selectedFlow: "ambiguous" }), "changed-flow");
  assert.equal(groupFailure(plan, { ...group, blockers: ["contradictory-flow"] }), "blocked-group");
  assert.equal(groupFailure({ ...plan, operation: "manual-single-field" }, group), "manual-mapping-required");
});

test("list fill plan with explicit overwrite approval passes plan checks for username and password", () => {
  assert.equal(planFailure({ ...plan, overwrite: "explicitly-approved" }), null);
});

test("the overwrite warning is set only when a target field already has a value", () => {
  assert.equal(overwriteForTargets(["", ""]), "empty-only");
  assert.equal(overwriteForTargets(["", "SYNTHETIC-user"]), "explicitly-approved");
});
