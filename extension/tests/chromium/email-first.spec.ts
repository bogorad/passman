import { test, expect, chromium, type Browser, type Page } from '../cdp/harness.js';
import { build } from 'esbuild';
import { startFixtureServer } from '../fixture-server.js';

// Browser proof for an email-first sign-in step modelled on a live Amazon
// report (0.2.5): a mixed "Sign in or create account" heading, one visible
// email/phone input, a country-code select, about 20 hidden inputs, a hidden
// password input and a Continue submit. All text and values are synthetic.
let browser: Browser;
let server: Awaited<ReturnType<typeof startFixtureServer>>;
let script: string;

test.beforeAll(async () => {
  const result = await build({ bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'EmailFirstFixture',
    stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
      import { DocumentLifecycle } from './src/chrome/index.ts';
      import { collectDocument, assignFields } from './src/detector/index.ts';
      import { createFiller } from './src/fill/index.ts';
      import { buildJevPayload } from './src/jev/payload.ts';
      import { buildJevRules } from './src/jev/roles.ts';
      import { applyRuleToAssessment, resolveRule, fieldFingerprint } from './src/rules/index.ts';
      let stored = [];
      const lifecycle = new DocumentLifecycle({ document, onChange: () => {}, onInvalidate: () => {} });
      lifecycle.start();
      function identity() { return { documentId:'fixture', registeredNonce:'fixture-nonce', navigationEpoch:1, topOrigin:location.origin, frameOrigin:location.origin, privateContext:false }; }
      function inspectGroups(groups) {
        return groups.map(g => ({ flow: g.selectedFlow, need: g.need, blockers: g.blockers,
          fields: g.fields.map(f => ({ id: lifecycle.resolve(f.handle)?.id ?? null, type: f.inputType, role: f.semanticRole, visible: f.visibleAtCollection, editable: f.editable, features: f.featureIds })),
          identifier: assignFields(g, 'identifier'), login: assignFields(g, 'login') }));
      }
      export function load(html) {
        document.body.innerHTML = html;
        lifecycle.retry();
        stored = collectDocument(document, lifecycle.flush());
        return inspectGroups(stored);
      }
      export function inspect() { return inspectGroups(stored); }
      function ruleContext(snapshot, raw) {
        return { document, identity: identity(), pathname: location.pathname, now: 200,
          observe: element => raw.flatMap(g => g.fields).find(f => f.handle === snapshot.handleFor(element)),
          group: field => raw.find(g => g.groupHandle === field.groupHandle), shadowRoot: host => host.shadowRoot };
      }
      // Turn a Jev-style choice for the visible identifier into its rule, then
      // re-collect through the same mapped path the content script uses.
      export function applyJev() {
        const payload = buildJevPayload(document);
        const snapshot = lifecycle.flush();
        const raw = collectDocument(document, snapshot);
        const before = inspectGroups(raw);
        const observe = element => raw.flatMap(g => g.fields).find(f => f.handle === snapshot.handleFor(element));
        const built = buildJevRules({ document, topOrigin: location.origin, frameOrigin: location.origin, pathname: location.pathname, now: 100,
          observe, username: payload.elements.get(1) ?? null, password: null });
        const accepted = built.filter(rule => { const r = resolveRule(rule.definition, ruleContext(snapshot, raw)); return r.state === 'targeted' && r.element === rule.element; });
        let projected = raw;
        for (const rule of accepted) projected = projected.map(g => applyRuleToAssessment(g, rule.definition, ruleContext(snapshot, raw)));
        const fields = new Map(projected.flatMap(g => g.fields).map(f => [f.handle, f]));
        stored = collectDocument(document, { ...snapshot, mapField: f => fields.get(f.handle) ?? f });
        return { before, states: accepted.map(r => r.definition.rule.expectedRole), after: inspectGroups(stored) };
      }
      // Apply one saved mapping definition for the identifier field, as the
      // content script does for broker mappings.
      export function applyMapping() {
        const snapshot = lifecycle.flush();
        const raw = collectDocument(document, snapshot);
        const before = inspectGroups(raw);
        const element = document.getElementById('claim_field');
        const field = raw.flatMap(g => g.fields).find(f => f.handle === snapshot.handleFor(element));
        const definition = { id:'mapped-email', rule:{ version:1, exactOrigin:location.origin, fieldFingerprint:fieldFingerprint(field), expectedRole:'username', uniqueMatch:true, explanation:'Synthetic mapping', expiresAt:100000 },
          selector:'#claim_field', ownerSelector:'#login', expectedFlow:null, fixtures:{positive:'email-first/mapping',negative:'email-first/none'}, reviewedAt:1, enabled:true };
        const projected = raw.map(g => applyRuleToAssessment(g, definition, ruleContext(snapshot, raw)));
        const fields = new Map(projected.flatMap(g => g.fields).map(f => [f.handle, f]));
        stored = collectDocument(document, { ...snapshot, mapField: f => fields.get(f.handle) ?? f });
        return { before, after: inspectGroups(stored) };
      }
      const filler = createFiller({ currentContext: () => ({ ...identity(), tabId: 1, frameId: 0 }), isGrantActive: () => true,
        resolve: handle => { const group = stored.find(g => g.fields.some(f => f.handle === handle)); const observation = group?.fields.find(f => f.handle === handle); const element = lifecycle.resolve(handle); return group && observation && element ? { element, observation, group } : null; } });
      export function fill() {
        const group = stored.find(g => g.selectedFlow !== 'non-authentication');
        if (!group) return { status: 'abstained', reason: 'no-authentication-group' };
        const operation = group.selectedFlow === 'login' ? 'login' : 'identifier';
        const assigned = assignFields(group, operation);
        if (assigned.reason) return { status: 'abstained', reason: assigned.reason };
        const plan = { groupHandle: group.groupHandle, revision: group.revision, operationId: 'email-first-op', planDigest: 'email-first-digest', document: identity(), operation, assignments: assigned.assignments, overwrite: 'explicitly-approved', submit: false };
        const prepared = filler.prepare(plan);
        if (prepared.status !== 'prepared') return prepared;
        const values = {};
        for (const a of assigned.assignments) values[a.handle] = a.source === 'username' ? 'fixture-person@example.invalid' : 'fixture-password-NOT-A-CREDENTIAL';
        const outcome = filler.commit(prepared.prepared, { operationId: plan.operationId, planDigest: plan.planDigest, binding: { ...identity(), tabId: 1, frameId: 0, groupHandle: plan.groupHandle, revision: plan.revision }, itemId: 'synthetic', expiresAt: Date.now() + 60000, state: 'reserved' }, values);
        return { ...outcome, assignedIds: assigned.assignments.map(a => lifecycle.resolve(a.handle)?.id ?? null) };
      }
    ` } });
  script = result.outputFiles[0]!.text;
  server = await startFixtureServer();
  const executablePath = process.env.PASSSMAN_CHROMIUM_EXECUTABLE;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chromium' }), args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});
test.afterAll(async () => { try { await browser?.close(); } finally { await server?.close(); } });

declare global {
  interface Window {
    EmailFirstFixture: {
      load(html: string): any[];
      inspect(): any[];
      applyJev(): { before: any[]; states: string[]; after: any[] };
      applyMapping(): { before: any[]; after: any[] };
      fill(): { status: string; reason?: string; assignedIds?: string[] };
    };
    fixtureSubmitCount: number;
  }
}

const hiddenInputs = Array.from({ length: 20 }, (_, n) => `<input type="hidden" name="h${n}" value="x">`).join('');
/** The Amazon-like step. With `opaque`, the identifier carries no label, name
 * or autocomplete evidence, so only a rule can give it a role. */
function amazonStep(opaque = false): string {
  const identifier = opaque
    ? `<div>Email or mobile phone number</div><input id="claim_field" data-fixture-field="email" name="claim" type="text">`
    : `<label for="ap_email">Email or mobile phone number</label><input id="ap_email" data-fixture-field="email" name="email" type="text">`;
  return `<form id="login"><h1>Sign in or create account</h1>${identifier}`
    + `<label for="cc">Country</label><select id="cc" name="countryCode"><option value="1">+1</option><option value="44">+44</option></select>`
    + hiddenInputs
    + `<label for="ap_password">Password</label><input id="ap_password" data-fixture-field="password" name="password" type="password" autocomplete="current-password" style="display:none">`
    + `<input id="continue" type="submit" value="Continue"></form>`;
}

async function fixture(): Promise<Page> {
  const page = await browser.newPage();
  await page.goto(`${server.origin}/?id=F01&variant=labeled`);
  await page.addScriptTag({ content: script });
  return page;
}
const load = (page: Page, html: string) => page.evaluate((markup) => window.EmailFirstFixture.load(markup), html);

test('email-first: mixed heading without any rule is identifier-first and fills only the identifier', async () => {
  const page = await fixture();
  try {
    const groups = await load(page, amazonStep());
    expect(groups).toHaveLength(1);
    const group = groups[0];
    expect(group.flow).toBe('identifier-first');
    expect(group.need).toBe('identifier-only');
    const email = group.fields.find((f: any) => f.id === 'ap_email');
    expect(email).toMatchObject({ role: 'email-identifier', visible: true, editable: true });
    const password = group.fields.find((f: any) => f.id === 'ap_password');
    expect(password).toMatchObject({ role: 'current-password', visible: false });
    // The hidden password and the country select get no assignment.
    expect(group.identifier.assignments).toHaveLength(1);
    expect(group.login.assignments).toEqual([]);
    const outcome = await page.evaluate(() => window.EmailFirstFixture.fill());
    expect(outcome.status).toBe('filled');
    expect(outcome.assignedIds).toEqual(['ap_email']);
    await expect(page.locator('#ap_email')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#ap_password')).toHaveValue('');
    expect(await page.evaluate(() => window.fixtureSubmitCount)).toBe(0);
  } finally { await page.close(); }
});

test('email-first: a Jev rule for the identifier makes the opaque step fillable', async () => {
  const page = await fixture();
  try {
    await load(page, amazonStep(true));
    const result = await page.evaluate(() => window.EmailFirstFixture.applyJev());
    expect(result.before[0].flow).toBe('non-authentication');
    expect(result.states).toEqual(['username']);
    expect(result.after[0].flow).toBe('identifier-first');
    const outcome = await page.evaluate(() => window.EmailFirstFixture.fill());
    expect(outcome.status).toBe('filled');
    expect(outcome.assignedIds).toEqual(['claim_field']);
    await expect(page.locator('#claim_field')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#ap_password')).toHaveValue('');
    expect(await page.evaluate(() => window.fixtureSubmitCount)).toBe(0);
  } finally { await page.close(); }
});

test('email-first: a saved mapping for the identifier makes the opaque step fillable', async () => {
  const page = await fixture();
  try {
    await load(page, amazonStep(true));
    const result = await page.evaluate(() => window.EmailFirstFixture.applyMapping());
    expect(result.before[0].flow).toBe('non-authentication');
    expect(result.after[0].flow).toBe('identifier-first');
    expect(result.after[0].fields.find((f: any) => f.id === 'claim_field').features).toContain('rule:targeted');
    const outcome = await page.evaluate(() => window.EmailFirstFixture.fill());
    expect(outcome.status).toBe('filled');
    expect(outcome.assignedIds).toEqual(['claim_field']);
    await expect(page.locator('#claim_field')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#ap_password')).toHaveValue('');
  } finally { await page.close(); }
});

test('email-first negatives: registration stays registration and a search-only page stays unfillable', async () => {
  const page = await fixture();
  try {
    const registration = `<form id="signup"><h1>Create account</h1>`
      + `<label for="u">Email</label><input id="u" name="email" type="text">`
      + `<label for="n">New password</label><input id="n" name="new" type="password" autocomplete="new-password">`
      + `<label for="c">Confirm new password</label><input id="c" name="confirm" type="password" autocomplete="new-password">`
      + `<button type="submit">Create account</button></form>`;
    const groups = await load(page, registration);
    expect(groups[0].flow).toBe('registration');
    expect(groups[0].need).toBe('new-secret-requested');
    expect(groups[0].identifier.assignments).toEqual([]);
    expect(groups[0].login.assignments).toEqual([]);

    const searchOnly = `<form id="search"><h1>Sign in or create account</h1>`
      + `<label for="q">Search</label><input id="q" name="q" type="search"><button type="submit">Search</button></form>`;
    const searchGroups = await load(page, searchOnly);
    expect(searchGroups[0].flow).toBe('non-authentication');
    expect(searchGroups[0].identifier.assignments).toEqual([]);
    expect(await page.evaluate(() => window.EmailFirstFixture.fill())).toMatchObject({ status: 'abstained', reason: 'no-authentication-group' });
    await expect(page.locator('#q')).toHaveValue('');
  } finally { await page.close(); }
});
