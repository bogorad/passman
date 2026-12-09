import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
const missingHostExtension = path.join(scratchRoot, 'missing-host-extension');
const unavailable = 'Password manager unavailable. The host connection is not available.';
const declined = 'The host did not approve this fill.';
const lockedLine = 'Vault locked — click the Passman icon in the Dux bar';
const pinHint = 'Dux will ask for your vault PIN.';
const otpEmpty = 'No saved login with a one-time code for this site.';
const primary = 'Synthetic account';
const alternate = 'Synthetic alternate account';
const otpRow = `Fill one-time code — ${primary}`;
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
  /** Mark the synthetic items hasTotp and return the fixed code 123456. */
  totp?: boolean;
  /** Enable the PASSSMAN_FIXTURE_LOCK_FILE control under the session directory. */
  lockable?: boolean;
}
interface BrowserSession {
  context: BrowserContext;
  worker: Worker;
  extensionId: string;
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
    PASSSMAN_FIXTURE_TOTP: host?.totp ? 'on' : '',
    PASSSMAN_FIXTURE_LOCK_FILE: host?.lockable ? path.join(directory, 'locked') : '',
  };
}

async function launch(host?: HostOptions): Promise<BrowserSession> {
  const directory = await mkdtemp(path.join(scratchRoot, 'native-'));
  const configHome = path.join(directory, 'config');
  const extensionPath = host?.absent ? missingHostExtension : extension;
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
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, '--enable-unsafe-extension-debugging',
        ...(process.env.PASSSMAN_HEADED === '1' ? ['--ozone-platform=x11'] : [])],
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const liveContext = context;
    return {
      context: liveContext,
      worker,
      extensionId: new URL(worker.url()).host,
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
  await cp(extension, missingHostExtension, { recursive: true });
  const missingManifest = JSON.parse(await readFile(path.join(missingHostExtension, 'manifest.json'), 'utf8')) as Record<string, unknown>;
  delete missingManifest.key;
  await writeFile(path.join(missingHostExtension, 'manifest.json'), `${JSON.stringify(missingManifest, null, 2)}\n`);
  server = await startFixtureServer();
  try {
    // Chrome derives an unpacked extension ID from its build path. Discover it
    // with no native manifest, then use the same path for all actual tests.
    const discovery = await launch();
    try {
      extensionId = new URL(discovery.worker.url()).host;
      expect(extensionId).toMatch(/^[a-p]{32}$/);
      // The service worker target can exist a moment before the extension API
      // is injected. Wait for it so the discovery never races the worker start.
      await expect.poll(() => discovery.worker.evaluate(() => typeof chrome !== 'undefined' && typeof chrome.runtime?.getManifest === 'function'), { timeout: 15_000 }).toBe(true);
      const manifest = await discovery.worker.evaluate(() => chrome.runtime.getManifest());
      expect(manifest.name).toBe('Passman');
      expect(manifest.permissions).toContain('nativeMessaging');
      expect(manifest.action?.default_popup).toBe('popup.html');
      expect(discovery.extensionId).toBe(extensionId);
    } finally { await discovery.close(); }
  } catch (error) {
    await server.close();
    throw error;
  }
});

test.afterAll(async () => {
  if (server) await server.close();
  await rm(missingHostExtension, { recursive: true, force: true });
  await rm(scratchRoot, { recursive: true, force: true });
});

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
    (actions.send as (method: string, params: unknown) => Promise<unknown>)('Extensions.triggerAction', { id: session.extensionId, targetId: tab.targetId }),
  ]);
  await expect(popup).toHaveURL(`chrome-extension://${session.extensionId}/popup.html`);
  return popup;
}

/** The popup name list. */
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

/** Pick a row and wait for the popup to close itself. The worker owns the fill,
 * so the popup closes after a pick and Dux shows the later result. */
async function pickCloses(popup: Page, name: string): Promise<void> {
  const closed = popup.waitForEvent('close', { timeout: 10_000 });
  await names(popup).getByRole('option', { name, exact: true }).click();
  await closed;
}

/** Open one corpus fixture in a new tab. */
async function openFixture(session: BrowserSession, id: string, variant: string): Promise<Page> {
  const page = await session.context.newPage();
  await page.goto(`${server.origin}/?id=${id}&variant=${variant}`);
  return page;
}

/** Read the toolbar badge text of the tab that shows `page`. */
async function badgeOf(session: BrowserSession, page: Page): Promise<string> {
  return session.worker.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((candidate) => candidate.url === url);
    if (tab?.id === undefined) throw new Error('Fixture tab not found');
    return chrome.action.getBadgeText({ tabId: tab.id });
  }, page.url());
}

/** Create or remove the fixture lock file the synthetic host polls. */
async function setLock(session: BrowserSession, locked: boolean): Promise<void> {
  const lockFile = path.join(session.directory, 'locked');
  if (locked) await writeFile(lockFile, 'locked\n', { mode: 0o600 });
  else await rm(lockFile, { force: true });
}

async function submitCount(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount);
}

async function unchanged(page: Page): Promise<void> {
  await expect(page.locator('#user')).toHaveValue('');
  await expect(page.locator('#password')).toHaveValue('');
  expect(await submitCount(page)).toBe(0);
}

async function approvalEvents(session: BrowserSession): Promise<Record<string, unknown>> {
  const pendingDirectory = (await readdir(session.directory)).find((name) => name.startsWith('passsman-synthetic-pending-'));
  if (!pendingDirectory) throw new Error('The synthetic host state directory is unavailable');
  return JSON.parse(await readFile(path.join(session.directory, pendingDirectory, 'events.json'), 'utf8')) as Record<string, unknown>;
}

async function approvalCounts(session: BrowserSession): Promise<{ pinPrompts: number; approvals: number }> {
  const events = await approvalEvents(session);
  if (!Number.isInteger(events.pinPrompts) || !Number.isInteger(events.approvals)) throw new Error('The synthetic host approval counters are invalid');
  return { pinPrompts: events.pinPrompts as number, approvals: events.approvals as number };
}

async function approvalOverwrite(session: BrowserSession): Promise<boolean> {
  const events = await approvalEvents(session);
  if (typeof events.overwrite !== 'boolean') throw new Error('The synthetic host overwrite flag is invalid');
  return events.overwrite;
}

test('native: popup list shows names, the pick starts approval, and the fill is not submitted', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const { page, popup } = await login(session);
    await expect(names(popup).getByRole('option')).toHaveCount(1);
    await unchanged(page);
    // The pick closes the popup; the page shows the filled fields.
    await pickCloses(popup, primary);
    await expect(page.locator('#user')).toHaveValue('synthetic-user');
    await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
    expect(await submitCount(page)).toBe(0);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
  } finally { await session.close(); }
});

test('native: a list fill of empty fields does not set the overwrite warning', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const { page, popup } = await login(session);
    await expect(page.locator('#user')).toHaveValue('');
    await expect(page.locator('#password')).toHaveValue('');
    await pickCloses(popup, primary);
    await expect(page.locator('#user')).toHaveValue('synthetic-user');
    expect(await approvalOverwrite(session)).toBe(false);
  } finally { await session.close(); }
});

test('native: a list fill over one prefilled field sets the overwrite warning', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const { page, popup } = await login(session);
    await page.locator('#user').fill('typed-by-the-user');
    await pickCloses(popup, primary);
    await expect(page.locator('#user')).toHaveValue('synthetic-user');
    expect(await approvalOverwrite(session)).toBe(true);
  } finally { await session.close(); }
});

test('native: two fillable groups in one frame show one list and fill the focused group', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const page = await openPage(session);
    await page.evaluate(() => {
      document.body.innerHTML = '<form id="first"><h2>First sign in</h2>'
        + '<label>Username<input id="first-user" name="username" autocomplete="username"></label>'
        + '<label>Password<input id="first-password" name="password" type="password" autocomplete="current-password"></label>'
        + '<button type="submit">Sign in</button></form>'
        + '<form id="second"><h2>Second sign in</h2>'
        + '<label>Username<input id="second-user" name="username" autocomplete="username"></label>'
        + '<label>Password<input id="second-password" name="password" type="password" autocomplete="current-password"></label>'
        + '<button type="submit">Sign in</button></form>';
      (document.getElementById('second-password') as HTMLInputElement).focus();
    });
    const popup = await openPopup(session, page);
    await expect(popup.locator('#forms section')).toHaveCount(1);
    await expect(popup.locator('#forms [role="listbox"]')).toHaveCount(1);
    await expect(names(popup).getByRole('option', { name: primary, exact: true })).toBeVisible();
    await pickCloses(popup, primary);
    await expect(page.locator('#first-user')).toHaveValue('');
    await expect(page.locator('#first-password')).toHaveValue('');
    await expect(page.locator('#second-user')).toHaveValue('synthetic-user');
    await expect(page.locator('#second-password')).toHaveValue('synthetic-password-no-account');
  } finally { await session.close(); }
});

test('native: the list shows every matching name and the picked item is the one filled', async () => {
  const session = await launch({ unlock: true, approve: true, multiple: true });
  try {
    const { page, popup } = await login(session);
    await expect(names(popup).getByRole('option')).toHaveCount(2);
    await expect(names(popup).getByRole('option', { name: alternate, exact: true })).toBeVisible();
    await unchanged(page);
    await pickCloses(popup, alternate);
    await expect(page.locator('#user')).toHaveValue('synthetic-alt-user');
    await expect(page.locator('#password')).toHaveValue('synthetic-alt-password-no-account');
  } finally { await session.close(); }
});

test('native: missing host shows the unavailable line and no list, and fills nothing', async () => {
  const session = await launch({ absent: true });
  try {
    const page = await openPage(session);
    const popup = await openPopup(session, page);
    await expect(popup.locator('#forms [role=status]')).toHaveText(unavailable);
    await expect(names(popup).getByRole('option')).toHaveCount(0);
    await unchanged(page);
  } finally { await session.close(); }
});

test('native: an early host error stays visible in the popup instead of closing it', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const { page, popup } = await login(session);
    // The page navigates after the list is shown. The broker refuses the fill
    // before any Dux prompt, so this early error stays in the popup.
    await page.reload();
    await names(popup).getByRole('option', { name: primary, exact: true }).click();
    // The popup stays open and shows the early error once, in the notice strip.
    await expect(popup.locator('#status')).toHaveClass(/notice-error/);
    await expect(popup.locator('#status')).not.toBeEmpty();
    expect(popup.isClosed()).toBe(false);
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
    await pickCloses(popup, primary);
    await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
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
    await pickCloses(popup, primary);
    await expect(page.locator('#user')).toHaveValue('synthetic-user');
    await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
    expect(await submitCount(page)).toBe(0);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
  } finally { await session.close(); }
});

test('native: arrow, Home and End move between rows and Enter picks the focused row', async () => {
  const session = await launch({ unlock: true, approve: true, multiple: true });
  try {
    const { page, popup } = await login(session);
    const options = names(popup).getByRole('option');
    await expect(options).toHaveCount(2);
    await expect(options.first()).toBeFocused();
    await options.first().press('ArrowDown');
    await expect(options.nth(1)).toBeFocused();
    await options.nth(1).press('Home');
    await expect(options.first()).toBeFocused();
    await options.first().press('End');
    await expect(options.nth(1)).toBeFocused();
    const closed = popup.waitForEvent('close', { timeout: 10_000 });
    await options.nth(1).press('Enter');
    await closed;
    await expect(page.locator('#user')).toHaveValue('synthetic-alt-user');
  } finally { await session.close(); }
});

test('native: Escape closes the popup', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const { popup } = await login(session);
    await Promise.all([
      popup.waitForEvent('close', { timeout: 5000 }),
      popup.keyboard.press('Escape').catch(() => undefined),
    ]);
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
    await pickCloses(popup, primary);
    await expect(page.locator('#fa')).toHaveValue('synthetic-user');
    await expect(page.locator('#fb')).toHaveValue('synthetic-password-no-account');
    expect(await submitCount(page)).toBe(0);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
  } finally { await session.close(); }
});

// An email-first step modelled on a live Amazon report: mixed heading, one
// visible identifier, a country select, hidden inputs and a hidden password.
const amazonHidden = Array.from({ length: 20 }, (_, n) => `<input type="hidden" name="h${n}" value="x">`).join('');
const amazonStep = (opaque = false) => '<form id="login"><h1>Sign in or create account</h1>'
  + (opaque
    ? '<div>Email or mobile phone number</div><input id="claim_field" name="claim" type="text">'
    : '<label for="ap_email">Email or mobile phone number</label><input id="ap_email" name="email" type="text">')
  + '<label for="cc">Country</label><select id="cc" name="countryCode"><option value="1">+1</option><option value="44">+44</option></select>'
  + amazonHidden
  + '<label for="ap_password">Password</label><input id="ap_password" name="password" type="password" autocomplete="current-password" style="display:none">'
  + '<input id="continue" type="submit" value="Continue"></form>';

test('native: email-first step with a mixed heading lists the login and fills only the identifier', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const page = await openPage(session);
    await page.evaluate((markup) => { document.body.innerHTML = markup; }, amazonStep());
    const popup = await openPopup(session, page);
    await expect(names(popup).getByRole('option', { name: primary, exact: true })).toBeVisible();
    // An identifier-only step fills the username with no Dux prompt, and the
    // popup stays open to show the result.
    await names(popup).getByRole('option', { name: primary, exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('Username filled.');
    await expect(page.locator('#ap_email')).toHaveValue('synthetic-user');
    await expect(page.locator('#ap_password')).toHaveValue('');
    expect(await submitCount(page)).toBe(0);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });
    expect(popup.isClosed()).toBe(false);
  } finally { await session.close(); }
});

test('native: Ask Jev identifier role on the email-first step lists the login and the pick fills it', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const page = await openPage(session);
    await page.evaluate((markup) => { document.body.innerHTML = markup; history.replaceState(null, '', '/login'); }, amazonStep(true));
    const popup = await openPopup(session, page);
    const ask = popup.getByRole('button', { name: 'Ask Jev', exact: true });
    await expect(ask).toBeVisible();
    await ask.click();
    await expect(popup.locator('#jev-note')).toContainText('Jev: field 1 = username');
    await expect(names(popup).getByRole('option', { name: primary, exact: true })).toBeVisible();
    await names(popup).getByRole('option', { name: primary, exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('Username filled.');
    await expect(page.locator('#claim_field')).toHaveValue('synthetic-user');
    await expect(page.locator('#ap_password')).toHaveValue('');
    expect(await submitCount(page)).toBe(0);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });
    expect(popup.isClosed()).toBe(false);
  } finally { await session.close(); }
});

test('native: one matching login auto-fills a lone identifier with no click and no prompt', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const page = await openFixture(session, 'S05', 'lone-identifier');
    // The worker fills the empty identifier once the detector settles: no
    // popup, no click and no Dux prompt.
    await expect(page.locator('#doc')).toHaveValue('synthetic-user', { timeout: 15_000 });
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });
    expect(await submitCount(page)).toBe(0);
  } finally { await session.close(); }
});

test('native: auto-fill never overwrites a non-empty identifier field', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const page = await openFixture(session, 'S05', 'lone-identifier-prefilled');
    // Give the detector and the debounced auto-fill more than enough time.
    await page.waitForTimeout(2500);
    await expect(page.locator('#doc')).toHaveValue('typed-by-the-user');
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });
    expect(await submitCount(page)).toBe(0);
  } finally { await session.close(); }
});

test('native: auto-fill does not run when two saved logins match, and the popup lists both', async () => {
  const session = await launch({ unlock: true, approve: true, multiple: true });
  try {
    const page = await openFixture(session, 'S05', 'lone-identifier');
    await page.waitForTimeout(2500);
    await expect(page.locator('#doc')).toHaveValue('');
    const popup = await openPopup(session, page);
    await expect(names(popup).getByRole('option')).toHaveCount(2);
    await expect(names(popup).getByRole('option', { name: primary, exact: true })).toBeVisible();
    await expect(names(popup).getByRole('option', { name: alternate, exact: true })).toBeVisible();
  } finally { await session.close(); }
});

test('native: a lone identifier with no other evidence still offers both rows when two logins match', async () => {
  const session = await launch({ unlock: true, approve: true, multiple: true });
  try {
    const page = await openPage(session);
    // A plain field with a neutral submit: no login word, no autocomplete, no
    // login-name and no password. Only the saved-login count can make this an
    // identifier step, so the popup offer proves the worker passed the fact.
    await page.evaluate(() => { document.body.innerHTML = '<h1>Account</h1><input id="claim" type="text"><button type="submit">Go</button>'; });
    await page.waitForTimeout(2500);
    await expect(page.locator('#claim')).toHaveValue('');
    const popup = await openPopup(session, page);
    await expect(names(popup).getByRole('option')).toHaveCount(2);
    await expect(names(popup).getByRole('option', { name: primary, exact: true })).toBeVisible();
    await expect(names(popup).getByRole('option', { name: alternate, exact: true })).toBeVisible();
  } finally { await session.close(); }
});

test('native: auto-fill never moves focus', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const page = await openFixture(session, 'S05', 'lone-identifier');
    // Put focus on the submit control before the debounced auto-fill runs.
    await page.locator('#submit').focus();
    await expect(page.locator('#doc')).toHaveValue('synthetic-user', { timeout: 15_000 });
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.id ?? '')).toBe('submit');
  } finally { await session.close(); }
});

test('native: a newsletter box on a matching page is never auto-filled', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const page = await openFixture(session, 'G04', 'lone-newsletter');
    await page.waitForTimeout(2500);
    await expect(page.locator('#email')).toHaveValue('');
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });
  } finally { await session.close(); }
});

test('native: auto-fill runs at most once per document, even after a later mutation', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const page = await openFixture(session, 'S05', 'lone-identifier');
    await expect(page.locator('#doc')).toHaveValue('synthetic-user', { timeout: 15_000 });
    // Clear the field and make a genuine change inside the group, so the detector
    // collects again and the worker plans a second time. The once-per-document
    // guard must still block a second automatic fill.
    await page.evaluate(() => {
      (document.querySelector('#doc') as HTMLInputElement).value = '';
      document.querySelector('#submit')!.append(' now');
    });
    await page.waitForTimeout(2500);
    await expect(page.locator('#doc')).toHaveValue('');
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });
  } finally { await session.close(); }
});

test('native: a full login form is never auto-filled, so no password is written without a pick', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const page = await openPage(session);
    await page.waitForTimeout(2500);
    await expect(page.locator('#user')).toHaveValue('');
    await expect(page.locator('#password')).toHaveValue('');
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });
    expect(await submitCount(page)).toBe(0);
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
    await expect(popup.locator('#forms [role=status]')).toHaveText(unavailable);
    await expect(popup.getByRole('button', { name: 'Ask Jev', exact: true })).toHaveCount(0);
  } finally { await session.close(); }
});

test('native: a broker state push shows the locked line and badge, then the list returns', async () => {
  const session = await launch({ unlock: true, approve: true, lockable: true });
  try {
    const { page, popup } = await login(session);
    await expect.poll(() => badgeOf(session, page)).toBe('1');
    await setLock(session, true);
    await expect(popup.locator('#forms [role=status]')).toHaveText(lockedLine, { timeout: 15_000 });
    await expect.poll(() => badgeOf(session, page), { timeout: 15_000 }).toBe('!');
    await setLock(session, false);
    await expect(names(popup).getByRole('option', { name: primary, exact: true })).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => badgeOf(session, page), { timeout: 15_000 }).toBe('1');
  } finally { await session.close(); }
});

test('native: the popup shows the PIN-needed hint under the list', async () => {
  const session = await launch({ unlock: true, approve: true });
  try {
    const { popup } = await login(session);
    await expect(popup.locator('#forms .hint', { hasText: pinHint })).toBeVisible();
  } finally { await session.close(); }
});

test('native: OTP mode fills the one-time code after a login fill with no extra Dux prompt', async () => {
  const session = await launch({ unlock: true, approve: true, totp: true });
  try {
    const { page, popup } = await login(session);
    await pickCloses(popup, primary);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
    await page.goto(`${server.origin}/?id=S09&variant=leading-zero`);
    const otpPopup = await openPopup(session, page);
    await expect(names(otpPopup).getByRole('option', { name: otpRow, exact: true })).toBeVisible();
    await pickCloses(otpPopup, otpRow);
    await expect(page.locator('#f1')).toHaveValue('123456');
    // The continuation approved the OTP fill, so the Dux prompt count did not change.
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
  } finally { await session.close(); }
});

test('native: OTP mode in a different tab asks Dux for approval', async () => {
  const session = await launch({ unlock: true, approve: true, totp: true });
  try {
    const { popup } = await login(session);
    await pickCloses(popup, primary);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
    const otpPage = await openFixture(session, 'S09', 'leading-zero');
    const otpPopup = await openPopup(session, otpPage);
    await pickCloses(otpPopup, otpRow);
    await expect(otpPage.locator('#f1')).toHaveValue('123456');
    // No continuation for this tab, so the Dux prompt path ran once more.
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 2 });
  } finally { await session.close(); }
});

test('native: OTP mode fills six segmented boxes digit by digit', async () => {
  const session = await launch({ unlock: true, approve: true, totp: true });
  try {
    const page = await openFixture(session, 'S10', 'six-slots');
    const popup = await openPopup(session, page);
    await pickCloses(popup, otpRow);
    for (let n = 0; n < 6; n += 1) await expect(page.locator(`#slot-${n}`)).toHaveValue(String(n + 1));
  } finally { await session.close(); }
});

test('native: OTP mode lists no item without TOTP and shows the no-code line', async () => {
  const session = await launch({ unlock: true, approve: true, totp: false });
  try {
    const page = await openFixture(session, 'S09', 'leading-zero');
    const popup = await openPopup(session, page);
    await expect(popup.locator('#forms [role=status]')).toHaveText(otpEmpty);
    await expect(names(popup).getByRole('option')).toHaveCount(0);
    await expect.poll(() => badgeOf(session, page)).toBe('');
  } finally { await session.close(); }
});
