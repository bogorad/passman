import { test, expect, chromium, type Browser, type Page } from '../cdp/harness.js';
import { build } from 'esbuild';
import { startFixtureServer } from '../fixture-server.js';

// Browser proof for Passman 0.2.8 (F17): group context from the accessible
// name of submit controls and from the nearest heading before the form.
// Main fixture: h1 "Sign in or create account" in a div before the form;
// inside: email input, hidden password, input submit by aria-labelledby
// ("Continue"), country select, hidden inputs. All text is synthetic.
let browser: Browser;
let server: Awaited<ReturnType<typeof startFixtureServer>>;
let script: string;

test.beforeAll(async () => {
  const result = await build({ bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'ContextSourcesFixture',
    stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
      import { DocumentLifecycle } from './src/chrome/index.ts';
      import { collectDocument, assignFields } from './src/detector/index.ts';
      import { createFiller } from './src/fill/index.ts';
      let stored = [];
      const lifecycle = new DocumentLifecycle({ document, onChange: () => {}, onInvalidate: () => {} });
      lifecycle.start();
      function identity() { return { documentId:'fixture', registeredNonce:'fixture-nonce', navigationEpoch:1, topOrigin:location.origin, frameOrigin:location.origin, privateContext:false }; }
      function inspectGroups(groups) {
        return groups.map(g => ({ flow: g.selectedFlow, need: g.need, blockers: g.blockers, contextFlags: g.contextFlags, autoFill: g.autoFill === true,
          fields: g.fields.map(f => ({ id: lifecycle.resolve(f.handle)?.id ?? null, type: f.inputType, role: f.semanticRole, visible: f.visibleAtCollection, editable: f.editable, features: f.featureIds })),
          identifier: assignFields(g, 'identifier'), login: assignFields(g, 'login') }));
      }
      export function load(html) {
        document.body.innerHTML = html;
        lifecycle.retry();
        stored = collectDocument(document, lifecycle.flush());
        return inspectGroups(stored);
      }
      const filler = createFiller({ currentContext: () => ({ ...identity(), tabId: 1, frameId: 0 }), isGrantActive: () => true,
        resolve: handle => { const group = stored.find(g => g.fields.some(f => f.handle === handle)); const observation = group?.fields.find(f => f.handle === handle); const element = lifecycle.resolve(handle); return group && observation && element ? { element, observation, group } : null; } });
      export function fill() {
        const group = stored.find(g => g.selectedFlow !== 'non-authentication');
        if (!group) return { status: 'abstained', reason: 'no-authentication-group' };
        const operation = group.selectedFlow === 'login' ? 'login' : 'identifier';
        const assigned = assignFields(group, operation);
        if (assigned.reason) return { status: 'abstained', reason: assigned.reason };
        const plan = { groupHandle: group.groupHandle, revision: group.revision, operationId: 'context-sources-op', planDigest: 'context-sources-digest', document: identity(), operation, assignments: assigned.assignments, overwrite: 'explicitly-approved', submit: false };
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
    ContextSourcesFixture: {
      load(html: string): any[];
      fill(): { status: string; reason?: string; assignedIds?: string[] };
    };
    fixtureSubmitCount: number;
  }
}

const hiddenInputs = Array.from({ length: 5 }, (_, n) => `<input type="hidden" name="h${n}" value="x">`).join('');
const countrySelect = `<label for="cc">Country</label><select id="cc" name="countryCode"><option value="1">+1</option><option value="44">+44</option></select>`;
const emailField = `<label for="email">Email</label><input id="email" data-fixture-field="email" name="email" type="email">`;
const hiddenPassword = `<label for="password">Password</label><input id="password" data-fixture-field="password" name="password" type="password" autocomplete="current-password" style="display:none">`;
const ariaSubmit = `<span id="c1">Continue</span><input id="continue" type="submit" value="" aria-labelledby="c1">`;
const valueSubmit = `<input id="continue" type="submit" value="Continue">`;
const outsideHeading = `<div><h1>Sign in or create account</h1></div>`;
const insideHeading = `<h1>Sign in or create account</h1>`;

function mainFixture(): string {
  return `${outsideHeading}<form id="login">${emailField}${countrySelect}${hiddenInputs}${hiddenPassword}${ariaSubmit}</form>`;
}
function variantA(): string {
  return `<form id="login">${insideHeading}${emailField}${countrySelect}${hiddenInputs}${hiddenPassword}${ariaSubmit}</form>`;
}
function variantB(): string {
  return `${outsideHeading}<form id="login">${emailField}${countrySelect}${hiddenInputs}${hiddenPassword}${valueSubmit}</form>`;
}

async function fixture(): Promise<Page> {
  const page = await browser.newPage();
  await page.goto(`${server.origin}/?id=F01&variant=labeled`);
  await page.addScriptTag({ content: script });
  return page;
}
const load = (page: Page, html: string) => page.evaluate((markup) => window.ContextSourcesFixture.load(markup), html);

test('F17/heading-outside-input-submit-aria: main fixture is identifier-first and fills only the identifier', async () => {
  const page = await fixture();
  try {
    const groups = await load(page, mainFixture());
    expect(groups).toHaveLength(1);
    const group = groups[0];
    expect(group.flow).toBe('identifier-first');
    expect(group.need).toBe('identifier-only');
    expect(group.contextFlags).toContain('login');
    const email = group.fields.find((f: any) => f.id === 'email');
    expect(email).toMatchObject({ role: 'email-identifier', visible: true, editable: true });
    const password = group.fields.find((f: any) => f.id === 'password');
    expect(password).toMatchObject({ role: 'current-password', visible: false });
    expect(group.identifier.assignments).toHaveLength(1);
    expect(group.login.assignments).toEqual([]);
    const outcome = await page.evaluate(() => window.ContextSourcesFixture.fill());
    expect(outcome.status).toBe('filled');
    expect(outcome.assignedIds).toEqual(['email']);
    await expect(page.locator('#email')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#password')).toHaveValue('');
    expect(await page.evaluate(() => window.fixtureSubmitCount)).toBe(0);
  } finally { await page.close(); }
});

test('F17/heading-outside-input-submit-aria variant-a: heading inside with aria submit is identifier-first', async () => {
  const page = await fixture();
  try {
    const groups = await load(page, variantA());
    expect(groups).toHaveLength(1);
    expect(groups[0].flow).toBe('identifier-first');
    expect(groups[0].contextFlags).toContain('login');
    const outcome = await page.evaluate(() => window.ContextSourcesFixture.fill());
    expect(outcome.status).toBe('filled');
    expect(outcome.assignedIds).toEqual(['email']);
    expect(await page.evaluate(() => window.fixtureSubmitCount)).toBe(0);
  } finally { await page.close(); }
});

test('F17/heading-outside-input-submit-aria variant-b: heading outside with value submit is identifier-first', async () => {
  const page = await fixture();
  try {
    const groups = await load(page, variantB());
    expect(groups).toHaveLength(1);
    expect(groups[0].flow).toBe('identifier-first');
    expect(groups[0].contextFlags).toContain('login');
    const outcome = await page.evaluate(() => window.ContextSourcesFixture.fill());
    expect(outcome.status).toBe('filled');
    expect(outcome.assignedIds).toEqual(['email']);
    expect(await page.evaluate(() => window.fixtureSubmitCount)).toBe(0);
  } finally { await page.close(); }
});

test('F17 negatives: Create account heading before registration stays registration', async () => {
  const page = await fixture();
  try {
    const html = `<div><h1>Create account</h1></div><form id="signup">`
      + `<label for="u">Email</label><input id="u" name="email" type="email">`
      + `<label for="n">New password</label><input id="n" name="new" type="password" autocomplete="new-password">`
      + `<label for="c">Confirm new password</label><input id="c" name="confirm" type="password" autocomplete="new-password">`
      + `<button type="submit">Create account</button></form>`;
    const groups = await load(page, html);
    expect(groups).toHaveLength(1);
    expect(groups[0].flow).toBe('registration');
    expect(groups[0].need).toBe('new-secret-requested');
    expect(groups[0].identifier.assignments).toEqual([]);
    expect(groups[0].login.assignments).toEqual([]);
  } finally { await page.close(); }
});

test('F17 negatives: Sign in heading before search stays non-authentication', async () => {
  const page = await fixture();
  try {
    const html = `<div><h1>Sign in</h1></div><form id="search">`
      + `<label for="q">Search</label><input id="q" name="q" type="search"><button type="submit">Search</button></form>`;
    const groups = await load(page, html);
    expect(groups).toHaveLength(1);
    expect(groups[0].flow).toBe('non-authentication');
    expect(groups[0].identifier.assignments).toEqual([]);
    expect(await page.evaluate(() => window.ContextSourcesFixture.fill())).toMatchObject({ status: 'abstained', reason: 'no-authentication-group' });
    await expect(page.locator('#q')).toHaveValue('');
  } finally { await page.close(); }
});

test('F17 negatives: heading inside another form never counts', async () => {
  const page = await fixture();
  try {
    const html = `<form id="other"><h1>Sign in</h1><input id="other-field" name="foo" type="text"></form>`
      + `<form id="login"><label for="email">Email</label><input id="email" name="email" type="email">`
      + `<input id="go" type="submit" value="Go"></form>`;
    const groups = await load(page, html);
    expect(groups).toHaveLength(2);
    const target = groups.find((g: any) => g.fields.some((f: any) => f.id === 'email'));
    // The cross-form heading never supplies the login flag. The group is still
    // identifier-first: it is a lone identifier field (email evidence) with a
    // submit control and no negative context, so the lone-identifier rule
    // classifies it without any login word.
    expect(target.flow).toBe('identifier-first');
    expect(target.contextFlags).not.toContain('login');
    // The popup may offer this group, but the lone rule alone never auto-fills:
    // there is no login word, login-id name or autocomplete token.
    expect(target.autoFill).toBe(false);
    // The lone identifier is the only assigned field; the cross-form heading
    // supplies no login flag and no second field.
    expect(target.identifier.assignments).toEqual([expect.objectContaining({ role: 'email-identifier', source: 'username' })]);
  } finally { await page.close(); }
});
