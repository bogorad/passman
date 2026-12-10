import { test, expect, chromium, type Browser, type Page } from '../cdp/harness.js';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { startFixtureServer } from '../fixture-server.js';

// Regression proof for the carrefour.es / SAP Gigya login (2026-12-09): Gigya
// toggles the submit control's `disabled` attribute on `change` while the fill
// writes the e-mail first. That attribute change must not invalidate the group
// and cancel the fill; a `disabled` change on a fill target still must.
let browser: Browser;
let server: Awaited<ReturnType<typeof startFixtureServer>>;
let script: string;
let carrefour: string;

test.beforeAll(async () => {
  carrefour = await readFile(new URL('../../tests/fixtures/carrefour-login-snippet.html', import.meta.url), 'utf8');
  const result = await build({ bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'SubmitDisabledFixture',
    stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
      import { DocumentLifecycle } from './src/chrome/index.ts';
      import { collectDocument, assignFields } from './src/detector/index.ts';
      import { createFiller } from './src/fill/index.ts';
      let stored = [];
      const lifecycle = new DocumentLifecycle({ document, onChange: () => {}, onInvalidate: () => {} });
      lifecycle.start();
      function identity() { return { documentId:'fixture', registeredNonce:'fixture-nonce', navigationEpoch:1, topOrigin:location.origin, frameOrigin:location.origin, privateContext:false }; }
      function inspectGroups(groups) {
        return groups.map(g => ({ flow: g.selectedFlow, need: g.need, blockers: g.blockers,
          fields: g.fields.map(f => ({ id: lifecycle.resolve(f.handle)?.id ?? null, type: f.inputType, role: f.semanticRole, visible: f.visibleAtCollection, editable: f.editable })),
          login: assignFields(g, 'login') }));
      }
      export function refresh() {
        lifecycle.retry();
        stored = collectDocument(document, lifecycle.flush());
        return inspectGroups(stored);
      }
      export function inspect() { return inspectGroups(stored); }
      const filler = createFiller({ currentContext: () => ({ ...identity(), tabId: 1, frameId: 0 }), isGrantActive: () => true,
        // Drain mutations and re-collect so the observation carries the current revision.
        resolve: handle => { const snapshot = lifecycle.flush(); const groups = collectDocument(document, snapshot);
          const group = groups.find(g => g.fields.some(f => f.handle === handle)); const observation = group?.fields.find(f => f.handle === handle);
          const element = lifecycle.resolve(handle); return group && observation && element ? { element, observation, group } : null; } });
      export function fill(blurBeforeCommit = false) {
        const group = stored.find(g => g.selectedFlow === 'login');
        if (!group) return { status: 'abstained', reason: 'no-login-group' };
        const assigned = assignFields(group, 'login');
        if (assigned.reason) return { status: 'abstained', reason: assigned.reason };
        const plan = { groupHandle: group.groupHandle, revision: group.revision, operationId: 'submit-disabled-op', planDigest: 'submit-disabled-digest', document: identity(), operation: 'login', assignments: assigned.assignments, overwrite: 'explicitly-approved', submit: false };
        const prepared = filler.prepare(plan);
        if (prepared.status !== 'prepared') return prepared;
        // Gigya rewrites the required-field text of an empty field when it loses
        // focus, between the popup's click and the commit.
        if (blurBeforeCommit) for (const field of document.querySelectorAll('#gigya-loginID-1,#gigya-password-1')) field.dispatchEvent(new FocusEvent('blur'));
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
    SubmitDisabledFixture: {
      refresh(): any[];
      inspect(): any[];
      fill(blurBeforeCommit?: boolean): { status: string; reason?: string; completedHandles?: string[]; assignedIds?: string[] };
    };
  }
}

async function pageWith(html: string): Promise<Page> {
  const page = await browser.newPage();
  await page.goto(`${server.origin}/?id=F01&variant=labeled`);
  await page.setContent(html);
  await page.addScriptTag({ content: script });
  await page.evaluate(() => window.SubmitDisabledFixture.refresh());
  return page;
}

test('behavior: submit-disabled/carrefour-gigya a toggled submit disabled does not cancel a login fill', async () => {
  const page = await pageWith(carrefour);
  try {
    const groups = await page.evaluate(() => window.SubmitDisabledFixture.inspect());
    expect(groups).toHaveLength(1);
    expect(groups[0].flow).toBe('login');
    expect(groups[0].login.assignments).toHaveLength(2);

    const outcome = await page.evaluate(() => window.SubmitDisabledFixture.fill());
    expect(outcome.status).toBe('filled');
    expect(outcome.completedHandles).toHaveLength(2);
    expect(outcome.assignedIds?.sort()).toEqual(['gigya-loginID-1', 'gigya-password-1']);
    await expect(page.locator('#gigya-loginID-1')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#gigya-password-1')).toHaveValue('fixture-password-NOT-A-CREDENTIAL');
    // Gigya removed disabled once both fields were valid.
    await expect(page.locator('input[type=submit]')).not.toHaveAttribute('disabled');
  } finally { await page.close(); }
});

test('behavior: submit-disabled/password-disabled a disabled change on the password field still cancels', async () => {
  const html = `<!doctype html><body><form id="login"><h2>Sign in</h2>
    <label for="user">Username</label><input id="user" name="username" type="text" autocomplete="username">
    <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
    <input id="submit" type="submit" value="Sign in"></form>
    <script>
      document.getElementById('user').addEventListener('change', () => {
        document.getElementById('password').setAttribute('disabled', 'disabled');
      });
    </script></body>`;
  const page = await pageWith(html);
  try {
    const outcome = await page.evaluate(() => window.SubmitDisabledFixture.fill());
    expect(outcome.status).toBe('partial');
    expect(outcome.reason).toBe('changed-group');
    expect(outcome.completedHandles).toHaveLength(1);
    await expect(page.locator('#user')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#password')).toHaveValue('');
  } finally { await page.close(); }
});

// `aria-disabled` is not in the lifecycle attribute filter, so this guards that
// it is never observed. It passes with or without the submit-control branch.
test('behavior: submit-disabled/aria-disabled-unobserved toggling aria-disabled on a button submit does not cancel', async () => {
  const html = `<!doctype html><body><form id="login"><h2>Sign in</h2>
    <label for="user">Username</label><input id="user" name="username" type="text" autocomplete="username">
    <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
    <button id="submit" type="submit" aria-disabled="true">Sign in</button></form>
    <script>
      const validate = () => {
        const ready = document.getElementById('user').value && document.getElementById('password').value;
        const submit = document.getElementById('submit');
        if (ready) submit.removeAttribute('aria-disabled');
        else submit.setAttribute('aria-disabled', 'true');
      };
      for (const field of document.querySelectorAll('input')) field.addEventListener('change', validate);
    </script></body>`;
  const page = await pageWith(html);
  try {
    const outcome = await page.evaluate(() => window.SubmitDisabledFixture.fill());
    expect(outcome.status).toBe('filled');
    expect(outcome.completedHandles).toHaveLength(2);
    await expect(page.locator('#user')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#password')).toHaveValue('fixture-password-NOT-A-CREDENTIAL');
  } finally { await page.close(); }
});

test('behavior: submit-disabled/button-disabled a toggled disabled on a button submit does not cancel a login fill', async () => {
  const html = `<!doctype html><body><form id="login"><h2>Sign in</h2>
    <label for="user">Username</label><input id="user" name="username" type="text" autocomplete="username">
    <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
    <button id="submit" type="submit">Sign in</button></form>
    <script>
      const validate = () => {
        const ready = document.getElementById('user').value && document.getElementById('password').value;
        const submit = document.getElementById('submit');
        if (ready) submit.removeAttribute('disabled');
        else submit.setAttribute('disabled', 'disabled');
      };
      document.getElementById('user').addEventListener('change', validate);
      document.getElementById('password').addEventListener('change', validate);
    </script></body>`;
  const page = await pageWith(html);
  try {
    const outcome = await page.evaluate(() => window.SubmitDisabledFixture.fill());
    expect(outcome.status).toBe('filled');
    expect(outcome.completedHandles).toHaveLength(2);
    await expect(page.locator('#user')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#password')).toHaveValue('fixture-password-NOT-A-CREDENTIAL');
    await expect(page.locator('#submit')).not.toHaveAttribute('disabled');
  } finally { await page.close(); }
});

test('behavior: submit-disabled/fieldset-role-button a disabled fieldset that wraps the password stops the fill', async () => {
  const html = `<!doctype html><body><form id="login"><h2>Sign in</h2>
    <label for="user">Username</label><input id="user" name="username" type="text" autocomplete="username">
    <fieldset role="button"><legend>Password</legend>
      <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
    </fieldset>
    <input id="submit" type="submit" value="Sign in"></form>
    <script>
      document.getElementById('user').addEventListener('change', () => {
        document.querySelector('fieldset[role=button]').setAttribute('disabled', 'disabled');
      });
    </script></body>`;
  const page = await pageWith(html);
  try {
    const outcome = await page.evaluate(() => window.SubmitDisabledFixture.fill());
    expect(outcome.status).not.toBe('filled');
    await expect(page.locator('#password')).toHaveValue('');
  } finally { await page.close(); }
});

// Regression proof for the Gigya message-text noise (carrefour.es, 2026-12-10):
// an empty field loses focus before the commit and Gigya rewrites the text in
// its error span ("Este campo es obligatorio"), which removes and re-adds a text
// node. That is not a structural change, so the prepared fill must survive and
// end `filled`, with the later `change` clearing the text again.
test('behavior: mutation-noise/gigya-blur a required-field text rewrite before commit does not cancel a fill', async () => {
  const page = await pageWith(carrefour);
  try {
    // Both error spans start with the required-field text. The test records every
    // childList change in them, so it proves a text node was really removed and
    // re-added (live Gigya behaviour), not only that the fill ended `filled`.
    const initial = await page.evaluate(() => Array.from(document.querySelectorAll('span.gigya-error-msg')).map((span) => span.textContent));
    await page.evaluate(() => {
      const w = window as unknown as { __spanMutations: number; __spanObserver: MutationObserver };
      w.__spanMutations = 0;
      w.__spanObserver = new MutationObserver((records) => { w.__spanMutations += records.filter((record) => record.type === 'childList').length; });
      for (const span of document.querySelectorAll('span.gigya-error-msg')) w.__spanObserver.observe(span, { childList: true, characterData: true, subtree: true });
    });
    const outcome = await page.evaluate(() => window.SubmitDisabledFixture.fill(true));
    await page.waitForTimeout(50);
    const mutations = await page.evaluate(() => {
      const w = window as unknown as { __spanMutations: number; __spanObserver: MutationObserver };
      w.__spanObserver.disconnect();
      return w.__spanMutations;
    });
    expect(initial).toEqual(['Este campo es obligatorio', 'Este campo es obligatorio']);
    expect(mutations).toBeGreaterThan(0);
    expect(outcome.status).toBe('filled');
    expect(outcome.completedHandles).toHaveLength(2);
    await expect(page.locator('#gigya-loginID-1')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#gigya-password-1')).toHaveValue('fixture-password-NOT-A-CREDENTIAL');
    await expect(page.locator('span.gigya-error-msg[data-bound-to=loginID]')).toHaveText('');
    await expect(page.locator('span.gigya-error-msg[data-bound-to=password]')).toHaveText('');
  } finally { await page.close(); }
});
