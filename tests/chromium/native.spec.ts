import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { startFixtureServer } from '../fixture-server.js';

// Playwright 1.55 otherwise omits Chrome toolbar popup targets from page events.
// Upstream guidance: https://github.com/microsoft/playwright/issues/26693
process.env.PW_CHROMIUM_ATTACH_TO_OTHER = '1';

// This suite loads the packaged extension, not the instrumented corpus harness.
// Native manifests and browser state exist only under this disposable directory.
// The synthetic hosts replace both the broker and Dux Shell: they list fixed
// names, approve or deny each pick from a fixed setting, and read no vault.
const extension = path.resolve('build/extension');
const nativeHost = path.resolve('build/passsman-fixture-host');
const alwaysYesHost = path.resolve('build/passsman-e2e-shim');
const scratchRoot = path.resolve('tmp/playwright-native');
const unavailable = 'Password manager unavailable. The host connection is not available.';
const filled = 'The selected fields were filled. The form was not submitted.';
const declined = 'The host did not approve this fill.';
const primary = 'Synthetic account';
const alternate = 'Synthetic alternate account';
let server: Awaited<ReturnType<typeof startFixtureServer>>;
let extensionId: string;

interface HostOptions {
  /** PIN verification result of the synthetic host. */
  unlock?: boolean;
  /** Approval answer of the synthetic Dux. */
  approve?: boolean;
  absent?: boolean;
  /** Use the always-approve shim instead of the configurable host. */
  shim?: boolean;
  denyAfterFirst?: boolean;
  /** Offer a second synthetic item for the page origin. */
  multiple?: boolean;
}
interface BrowserSession {
  context: BrowserContext;
  worker: Worker;
  directory: string;
  close(): Promise<void>;
}

function environment(configHome: string, directory: string, host?: HostOptions): Record<string, string> {
  const inherited = Object.fromEntries(Object.entries(process.env)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  return {
    ...inherited,
    XDG_CONFIG_HOME: configHome,
    PASSSMAN_FIXTURE_MODE: host ? 'synthetic-only' : '',
    PASSSMAN_FIXTURE_EXTENSION_ORIGIN: host ? `chrome-extension://${extensionId}/` : '',
    PASSSMAN_FIXTURE_ORIGIN: host ? server.origin : '',
    PASSSMAN_FIXTURE_UNLOCK: host?.unlock ? 'allow' : 'deny',
    PASSSMAN_FIXTURE_APPROVAL: host?.approve ? 'allow' : 'deny',
    PASSSMAN_FIXTURE_APPROVAL_AFTER_FIRST: host?.denyAfterFirst ? 'deny' : 'allow',
    PASSSMAN_FIXTURE_EMBEDDING: 'deny',
    PASSSMAN_FIXTURE_MULTIPLE_MATCHES: host?.multiple ? 'allow' : 'deny',
    PASSSMAN_FIXTURE_TMPDIR: directory,
  };
}

async function launch(host?: HostOptions): Promise<BrowserSession> {
  const directory = await mkdtemp(path.join(scratchRoot, 'native-'));
  const configHome = path.join(directory, 'config');
  // Chromium resolves user native hosts beneath its chosen user data directory.
  const profile = path.join(configHome, 'chromium');
  let context: BrowserContext | undefined;
  try {
    await mkdir(configHome, { recursive: true });
    if (host && !host.absent) {
      const manifests = path.join(configHome, 'chromium', 'NativeMessagingHosts');
      await mkdir(manifests, { recursive: true });
      await writeFile(path.join(manifests, 'com.kx71.passsman.json'), JSON.stringify({
        name: 'com.kx71.passsman',
        description: 'Disposable Passsman synthetic browser test host',
        path: host.shim ? alwaysYesHost : nativeHost,
        type: 'stdio',
        allowed_origins: [`chrome-extension://${extensionId}/`],
      }), { mode: 0o600 });
    }
    const executablePath = process.env.PASSSMAN_CHROMIUM_EXECUTABLE;
    context = await chromium.launchPersistentContext(profile, {
      headless: process.env.PASSSMAN_HEADED !== '1',
      // Extension popups size themselves; forcing page metrics can stall them.
      // https://github.com/puppeteer/puppeteer/issues/11964
      viewport: null,
      ...(executablePath ? { executablePath } : { channel: 'chromium' }),
      env: environment(configHome, directory, host),
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--enable-unsafe-extension-debugging',
        ...(process.env.PASSSMAN_HEADED === '1' ? ['--ozone-platform=x11'] : [])],
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const liveContext = context;
    return {
      context: liveContext,
      worker,
      directory,
      close: async () => {
        try { await liveContext.close(); }
        finally { await rm(directory, { recursive: true, force: true }); }
      },
    };
  } catch (error) {
    try { await context?.close(); }
    finally { await rm(directory, { recursive: true, force: true }); }
    throw error;
  }
}

test.beforeAll(async () => {
  await access(path.join(extension, 'manifest.json'));
  await access(path.join(extension, 'popup.html'));
  await access(nativeHost);
  await access(alwaysYesHost);
  await mkdir(scratchRoot, { recursive: true });
  server = await startFixtureServer();
  try {
    // Chrome derives an unpacked extension ID from its build path. Discover it
    // with no native manifest, then use the same path for all actual tests.
    const discovery = await launch();
    try {
      extensionId = new URL(discovery.worker.url()).host;
      expect(extensionId).toMatch(/^[a-p]{32}$/);
      const manifest = await discovery.worker.evaluate(() => chrome.runtime.getManifest());
      expect(manifest.name).toBe('Passman');
      expect(manifest.permissions).toContain('nativeMessaging');
      expect(manifest.action?.default_popup).toBe('popup.html');
    } finally { await discovery.close(); }
  } catch (error) {
    await server.close();
    throw error;
  }
});

test.afterAll(async () => { if (server) await server.close(); });

async function openPopup(session: BrowserSession, page: Page): Promise<Page> {
  await page.bringToFront();
  // A normal tab at popup.html has sender.tab and is correctly rejected by the
  // worker. Open the actual action popup to exercise the user-facing route.
  // https://chromedevtools.github.io/devtools-protocol/tot/Extensions/#method-triggerAction
  const browser = session.context.browser();
  if (!browser) throw new Error('The persistent Chromium browser is unavailable');
  const actions = await browser.newBrowserCDPSession();
  const { targetInfos } = await actions.send('Target.getTargets', { filter: [{ type: 'tab', exclude: false }] });
  const tab = targetInfos.find((target) => target.type === 'tab' && target.url === page.url());
  if (!tab) throw new Error('The fixture tab target is unavailable');
  // Chrome 151 supports this command; Playwright 1.55 predates its type entry.
  // The browser-level session is disposed when the isolated browser closes.
  const [popup] = await Promise.all([
    session.context.waitForEvent('page', { timeout: 5000 }),
    (actions.send as (method: string, params: unknown) => Promise<unknown>)('Extensions.triggerAction', { id: extensionId, targetId: tab.targetId }),
  ]);
  await expect(popup).toHaveURL(`chrome-extension://${extensionId}/popup.html`);
  return popup;
}

/** The popup name list. The manual field selects also contain option roles. */
function names(popup: Page) { return popup.locator('#forms'); }

async function openPage(session: BrowserSession): Promise<Page> {
  const page = await session.context.newPage();
  await page.goto(`${server.origin}/?id=F01&variant=labeled`);
  return page;
}

/** Open the popup on the F01 login page and wait for the shared name list. */
async function login(session: BrowserSession): Promise<{ page: Page; popup: Page }> {
  const page = await openPage(session);
  const popup = await openPopup(session, page);
  await expect(names(popup).getByRole('option', { name: primary, exact: true })).toBeVisible();
  return { page, popup };
}

async function submitCount(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount);
}

async function unchanged(page: Page): Promise<void> {
  await expect(page.locator('#user')).toHaveValue('');
  await expect(page.locator('#password')).toHaveValue('');
  expect(await submitCount(page)).toBe(0);
}

async function approvalCounts(session: BrowserSession): Promise<{ pinPrompts: number; approvals: number }> {
  const pendingDirectory = (await readdir(session.directory)).find((name) => name.startsWith('passsman-synthetic-pending-'));
  if (!pendingDirectory) throw new Error('The synthetic host state directory is unavailable');
  const events = JSON.parse(await readFile(path.join(session.directory, pendingDirectory, 'events.json'), 'utf8')) as Record<string, unknown>;
  if (!Number.isInteger(events.pinPrompts) || !Number.isInteger(events.approvals)) throw new Error('The synthetic host approval counters are invalid');
  return { pinPrompts: events.pinPrompts as number, approvals: events.approvals as number };
}

interface DomNode { nodeName: string; attributes?: string[]; children?: DomNode[]; shadowRoots?: DomNode[]; backendNodeId: number }
function findFieldButton(node: DomNode): DomNode | null {
  const attributes = node.attributes ?? [];
  if (node.nodeName === 'BUTTON' && attributes[attributes.indexOf('class') + 1] === 'fill') return node;
  for (const child of [...(node.shadowRoots ?? []), ...(node.children ?? [])]) {
    const found = findFieldButton(child);
    if (found) return found;
  }
  return null;
}

/** Click the in-field button. Its root is closed, so read the browser's DOM
 * tree with shadow roots, then click the box with a real mouse event. */
async function clickFieldButton(page: Page): Promise<void> {
  await page.locator('#user').focus();
  const session = await page.context().newCDPSession(page);
  try {
    await expect.poll(async () => {
      const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
      const button = findFieldButton(root as unknown as DomNode);
      if (!button) return false;
      try {
        const { model } = await session.send('DOM.getBoxModel', { backendNodeId: button.backendNodeId });
        const [x1, y1, x2, , , y3] = model.content;
        if (x1 === undefined || y1 === undefined || x2 === undefined || y3 === undefined || x2 <= x1 || y3 <= y1) return false;
        await page.mouse.click((x1 + x2) / 2, (y1 + y3) / 2);
        return true;
      } catch { return false; }
    }, { message: 'The in-field button must be visible for a detected login form' }).toBe(true);
  } finally { await session.detach(); }
}

test('native: popup list shows names, the pick starts approval, and the fill is not submitted', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const { page, popup } = await login(session);
    await expect(names(popup).getByRole('option')).toHaveCount(1);
    await unchanged(page);
    await names(popup).getByRole('option', { name: primary, exact: true }).click();
    await expect(popup.locator('#status')).toHaveText(filled);
    // The list is dropped when a row is picked.
    await expect(names(popup).getByRole('option')).toHaveCount(0);
    await expect(page.locator('#user')).toHaveValue('synthetic-user');
    await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
    expect(await submitCount(page)).toBe(0);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
  } finally { await session.close(); }
});

test('native: in-field button shows the same name list and the pick fills the form', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const page = await openPage(session);
    await clickFieldButton(page);
    // The list is in a closed root. The first row has focus, so Enter picks it.
    await unchanged(page);
    await page.keyboard.press('Enter');
    await expect(page.locator('#user')).toHaveValue('synthetic-user');
    await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
    expect(await submitCount(page)).toBe(0);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
  } finally { await session.close(); }
});

test('native: the list shows every matching name and the picked item is the one filled', async () => {
  const session = await launch({ unlock: true, approve: true, multiple: true });
  try {
    const { page, popup } = await login(session);
    await expect(names(popup).getByRole('option')).toHaveCount(2);
    await expect(names(popup).getByRole('option', { name: alternate, exact: true })).toBeVisible();
    await unchanged(page);
    await names(popup).getByRole('option', { name: alternate, exact: true }).click();
    await expect(popup.locator('#status')).toHaveText(filled);
    await expect(page.locator('#user')).toHaveValue('synthetic-alt-user');
    await expect(page.locator('#password')).toHaveValue('synthetic-alt-password-no-account');
  } finally { await session.close(); }
});

test('native: missing host shows the unavailable line and no list, and fills nothing', async () => {
  const session = await launch({ absent: true });
  try {
    const page = await openPage(session);
    const popup = await openPopup(session, page);
    await expect(popup.locator('#status')).toHaveText(unavailable);
    await expect(names(popup).getByRole('option')).toHaveCount(0);
    await unchanged(page);
  } finally { await session.close(); }
});

test('native: denied approval after a pick leaves both login fields empty', async () => {
  const session = await launch({ unlock: true });
  try {
    const { page, popup } = await login(session);
    await names(popup).getByRole('option', { name: primary, exact: true }).click();
    await expect(popup.locator('#status')).toHaveText(declined);
    await expect(names(popup).getByRole('option')).toHaveCount(0);
    await unchanged(page);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
  } finally { await session.close(); }
});

test('native: a rejected PIN fills nothing', async () => {
  const session = await launch({ approve: true });
  try {
    const { page, popup } = await login(session);
    await names(popup).getByRole('option', { name: primary, exact: true }).click();
    await expect(popup.locator('#status')).toHaveText(declined);
    await unchanged(page);
  } finally { await session.close(); }
});

test('native: every fill needs its own approval, and a later denial fills nothing', async () => {
  const session = await launch({ unlock: true, approve: true, denyAfterFirst: true });
  try {
    const { page, popup } = await login(session);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });
    await names(popup).getByRole('option', { name: primary, exact: true }).click();
    await expect(popup.locator('#status')).toHaveText(filled);
    await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
    await popup.close();
    await page.goto(`${server.origin}/?id=F01&variant=labeled`);
    const second = await openPopup(session, page);
    await expect(names(second).getByRole('option', { name: primary, exact: true })).toBeVisible();
    await unchanged(page);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
    await names(second).getByRole('option', { name: primary, exact: true }).click();
    await expect(second.locator('#status')).toHaveText(declined);
    await unchanged(page);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 2 });
  } finally { await session.close(); }
});

test('native shim: the always-approve host fills after the pick despite disabled fixture switches', async () => {
  const session = await launch({ shim: true, unlock: false, approve: false });
  try {
    const { page, popup } = await login(session);
    await unchanged(page);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });
    await names(popup).getByRole('option', { name: primary, exact: true }).click();
    await expect(popup.locator('#status')).toHaveText(filled);
    await expect(page.locator('#user')).toHaveValue('synthetic-user');
    await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
    expect(await submitCount(page)).toBe(0);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
  } finally { await session.close(); }
});

// Ask Jev. The synthetic host answers with roles that it picks by input type only. It never
// calls the real service. The page below has a form that the rules cannot read as a login.
const opaqueForm = '<form id="gate"><h2>Zona</h2><label>Alfa<input id="fa" name="f1" type="text"></label>'
  + '<label>Beta<input id="fb" name="f2" type="password" autocomplete="off"></label><button type="submit">Entrar</button></form>';

test('native: Ask Jev marks the fields, the pick fills with those roles, and the mapping is saved with no question', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const page = await openPage(session);
    await page.evaluate((markup) => { document.body.innerHTML = markup; history.replaceState(null, '', '/login'); }, opaqueForm);
    const popup = await openPopup(session, page);
    const ask = popup.getByRole('button', { name: 'Ask Jev', exact: true });
    await expect(ask).toBeVisible();
    await expect(page.locator('#fa')).toHaveValue('');
    await expect(page.locator('#fb')).toHaveValue('');
    await ask.click();
    await expect(popup.locator('#jev-note')).toContainText('Jev: field 1 = username, field 2 = password');
    // The fields are a sign-in form now: the button is gone and the saved logins are listed.
    await expect(popup.getByRole('button', { name: 'Ask Jev', exact: true })).toHaveCount(0);
    await expect(names(popup).getByRole('option', { name: primary, exact: true })).toBeVisible();
    await expect(page.locator('#fa')).toHaveValue('');
    await expect(page.locator('#fb')).toHaveValue('');
    await names(popup).getByRole('option', { name: primary, exact: true }).click();
    await expect(popup.locator('#status')).toHaveText(filled);
    await expect(page.locator('#fa')).toHaveValue('synthetic-user');
    await expect(page.locator('#fb')).toHaveValue('synthetic-password-no-account');
    expect(await submitCount(page)).toBe(0);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
    // The fill used Jev roles, so the broker saved them as mappings. The list reads them from the broker.
    await popup.getByText('Local field mappings').click();
    await popup.getByRole('button', { name: 'Refresh mappings', exact: true }).click();
    await expect(popup.locator('#mappings summary', { hasText: 'jev-' })).toHaveCount(2);
    await expect(popup.locator('#mappings summary').first()).toContainText('jev-');
  } finally { await session.close(); }
});

test('native: Ask Jev is not offered for a login form that already has a username', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const { popup } = await login(session);
    await expect(popup.getByRole('button', { name: 'Ask Jev', exact: true })).toHaveCount(0);
  } finally { await session.close(); }
});

test('native: with the host missing, Ask Jev is not offered', async () => {
  const session = await launch({ absent: true });
  try {
    const page = await openPage(session);
    await page.evaluate((markup) => { document.body.innerHTML = markup; }, opaqueForm);
    const popup = await openPopup(session, page);
    await expect(popup.locator('#status')).toHaveText(unavailable);
    await expect(popup.getByRole('button', { name: 'Ask Jev', exact: true })).toHaveCount(0);
  } finally { await session.close(); }
});
