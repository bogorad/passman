import { test, expect, chromium, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { startFixtureServer } from '../fixture-server.js';
import { HostDialog } from './host-dialog.js';

// Playwright 1.55 otherwise omits Chrome toolbar popup targets from page events.
// Upstream guidance: https://github.com/microsoft/playwright/issues/26693
process.env.PW_CHROMIUM_ATTACH_TO_OTHER = '1';

// This suite loads the packaged extension, not the instrumented corpus harness.
// Native manifests and browser state exist only under this disposable directory.
const extension = path.resolve('build/extension');
const nativeHost = path.resolve('build/passsman-fixture-host');
const alwaysYesHost = path.resolve('build/passsman-e2e-shim');
const interactiveHost = path.resolve('build/passsman-interactive-host');
const scratchRoot = path.resolve('tmp/playwright-native');
const lockedHint = 'Form detected, but vault locked';
const lockedStatus = 'Vault locked. Choose a form for host approval and PIN entry.';
const unavailable = 'Password manager unavailable. The host connection is not available.';
let server: Awaited<ReturnType<typeof startFixtureServer>>;
let extensionId: string;

interface HostOptions {
  room: 'internet' | 'developer' | 'corporate' | 'research';
  unlock?: boolean;
  approve?: boolean;
  absent?: boolean;
  flows?: boolean;
  confirm?: boolean;
  shim?: boolean;
  confirmDelayMs?: number;
  denyAfterFirst?: boolean;
  interactive?: boolean;
}
interface BrowserSession {
  context: BrowserContext;
  worker: Worker;
  directory: string;
  close(): Promise<void>;
}

function environment(configHome: string, flowDirectory: string, host?: HostOptions): Record<string, string> {
  const inherited = Object.fromEntries(Object.entries(process.env)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  return {
    ...inherited,
    XDG_CONFIG_HOME: configHome,
    PASSSMAN_FIXTURE_MODE: host ? 'synthetic-only' : '',
    PASSSMAN_FIXTURE_EXTENSION_ORIGIN: host ? `chrome-extension://${extensionId}/` : '',
    PASSSMAN_FIXTURE_ORIGIN: host ? server.origin : '',
    PASSSMAN_FIXTURE_ROOM: host?.room ?? '',
    PASSSMAN_FIXTURE_UNLOCK: host?.unlock ? 'allow' : 'deny',
    PASSSMAN_FIXTURE_APPROVAL: host?.approve ? 'allow' : 'deny',
    PASSSMAN_FIXTURE_APPROVAL_AFTER_FIRST: host?.denyAfterFirst ? 'deny' : 'allow',
    PASSSMAN_FIXTURE_EMBEDDING: 'deny',
    PASSSMAN_FIXTURE_TMPDIR: host?.flows || host?.shim || host?.interactive ? flowDirectory : '',
    PASSSMAN_FIXTURE_CONFIRM: host?.confirm ? 'allow' : 'deny',
    PASSSMAN_E2E_CONFIRM_DELAY_MS: String(host?.confirmDelayMs ?? 0),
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
        path: host.interactive ? interactiveHost : host.shim ? alwaysYesHost : nativeHost,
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
      expect(manifest.name).toBe('Passsman development prototype');
      expect(manifest.permissions).toContain('nativeMessaging');
      expect(manifest.action?.default_popup).toBe('popup.html');
    } finally { await discovery.close(); }
  } catch (error) {
    await server.close();
    throw error;
  }
});

test.afterAll(async () => { if (server) await server.close(); });

async function visibleLockedHint(page: Page): Promise<boolean> {
  // The control uses a closed shadow root. Read the browser's accessibility
  // tree, which reflects its visible text, without adding a test API to it.
  const session = await page.context().newCDPSession(page);
  try {
    const { nodes } = await session.send('Accessibility.getFullAXTree');
    return nodes.some((node) => !node.ignored && node.name?.value === lockedHint);
  } finally { await session.detach(); }
}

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

async function fixture(session: BrowserSession, id: string, variant: string, button: string): Promise<{ page: Page; popup: Page }> {
  const page = await session.context.newPage();
  await page.goto(`${server.origin}/?id=${id}&variant=${variant}`);
  await expect.poll(() => visibleLockedHint(page)).toBe(true);
  const popup = await openPopup(session, page);
  await expect(popup.getByRole('button', { name: button, exact: true })).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Unlock vault', exact: true })).toHaveCount(0);
  await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeDisabled();
  return { page, popup };
}

async function login(session: BrowserSession): Promise<{ page: Page; popup: Page }> {
  return fixture(session, 'F01', 'labeled', 'Sign in (2 fields)');
}

async function verifySavedLogin(session: BrowserSession, page: Page, expected: string): Promise<Page> {
  await page.goto(`${server.origin}/?id=F01&variant=labeled`);
  const popup = await openPopup(session, page);
  await expect(popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true })).toBeEnabled();
  await popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true }).click();
  await expect(popup.locator('#status')).toHaveText('The selected fields were filled. The form was not submitted.');
  await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
  await expect(page.locator('#password')).toHaveValue(expected);
  expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
  return popup;
}

async function unchanged(page: Page): Promise<void> {
  await expect(page.locator('#user')).toHaveValue('');
  await expect(page.locator('#password')).toHaveValue('');
  expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
}

async function approvalCounts(session: BrowserSession): Promise<{ pinPrompts: number; approvals: number }> {
  const pendingDirectory = (await readdir(session.directory)).find((name) => name.startsWith('passsman-synthetic-pending-'));
  if (!pendingDirectory) throw new Error('The synthetic host state directory is unavailable');
  const events = JSON.parse(await readFile(path.join(session.directory, pendingDirectory, 'events.json'), 'utf8')) as Record<string, unknown>;
  if (!Number.isInteger(events.pinPrompts) || !Number.isInteger(events.approvals)) throw new Error('The synthetic host approval counters are invalid');
  return { pinPrompts: events.pinPrompts as number, approvals: events.approvals as number };
}

for (const room of ['internet', 'developer'] as const) {
  test(`native: ${room} first login request obtains host approval directly from the locked vault`, async ({}, info) => {
    const session = await launch({ room, unlock: true, approve: true });
    try {
      const { page, popup } = await login(session);
      await expect(popup.locator('#status')).toHaveText(lockedStatus);
      await unchanged(page);
      const fill = popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true });
      await expect(fill).toBeEnabled();
      await unchanged(page);
      await fill.click();
      await expect(popup.locator('#status')).toHaveText('The selected fields were filled. The form was not submitted.');
      await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
      await expect(page.locator('#user')).toHaveValue('synthetic-user');
      await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
      expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
      await info.attach('native-browser-environment', {
        body: JSON.stringify({
          chromium: session.context.browser()?.version() ?? 'unavailable',
          extensionId, room, proof: 'packaged-extension-with-synthetic-native-host',
          installedRoom: false, realVault: false,
        }),
        contentType: 'application/json',
      });
    } finally { await session.close(); }
  });
}

test('native: missing host shows locked detection and unavailable popup without filling', async () => {
  const session = await launch({ room: 'internet', absent: true });
  try {
    const { page, popup } = await login(session);
    await expect(popup.locator('#status')).toHaveText(unavailable);
    await expect(popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true })).toBeDisabled();
    await unchanged(page);
  } finally { await session.close(); }
});

for (const room of ['corporate', 'research'] as const) {
  test(`native: ${room} host identity is refused even when synthetic approval is enabled`, async () => {
    const session = await launch({ room, unlock: true, approve: true });
    try {
      const { page, popup } = await login(session);
      await expect(popup.locator('#status')).toHaveText(unavailable);
      await expect(popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true })).toBeDisabled();
      await unchanged(page);
    } finally { await session.close(); }
  });
}

test('native: denied host PIN verification keeps the popup locked and fields empty', async () => {
  const session = await launch({ room: 'internet', approve: true });
  try {
    const { page, popup } = await login(session);
    await expect(popup.locator('#status')).toHaveText(lockedStatus);
    await popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('The host did not approve this fill.');
    await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeDisabled();
    await expect(popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true })).toBeEnabled();
    await unchanged(page);
  } finally { await session.close(); }
});

test('native: denied first host approval keeps the vault locked and both login fields empty', async () => {
  const session = await launch({ room: 'developer', unlock: true });
  try {
    const { page, popup } = await login(session);
    await expect(popup.locator('#status')).toHaveText(lockedStatus);
    await popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('The host did not approve this fill.');
    await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeDisabled();
    await unchanged(page);
  } finally { await session.close(); }
});

test('native: a later denied fill keeps the vault unlocked and asks for no additional PIN', async () => {
  const session = await launch({ room: 'internet', unlock: true, approve: true, flows: true, denyAfterFirst: true });
  try {
    const { page, popup } = await login(session);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });
    await popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('The selected fields were filled. The form was not submitted.');
    await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
    await popup.close();
    await page.goto(`${server.origin}/?id=F01&variant=labeled`);
    const secondPopup = await openPopup(session, page);
    await expect(secondPopup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
    await unchanged(page);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
    await secondPopup.getByRole('button', { name: 'Sign in (2 fields)', exact: true }).click();
    await expect(secondPopup.locator('#status')).toHaveText('The host did not approve this fill.');
    await expect(secondPopup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
    await unchanged(page);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 2 });
  } finally { await session.close(); }
});

for (const scenario of [
  { id: 'S02', variant: 'new-and-confirm', button: 'Create password (2 fields)', decision: 'Save new account' },
  { id: 'S03', variant: 'current-new-confirm', button: 'Change password (3 fields)', decision: 'Update selected account' },
  { id: 'S04', variant: 'reset', button: 'Reset password (2 fields)', decision: 'Update selected account' },
] as const) {
  test(`native: ${scenario.id} generates, captures and confirms a credential write through the popup`, async () => {
    const session = await launch({ room: 'developer', unlock: true, approve: true, flows: true, confirm: true });
    try {
      const { page, popup } = await fixture(session, scenario.id, scenario.variant, scenario.button);
      await popup.getByRole('button', { name: scenario.button, exact: true }).click();
      await expect(popup.locator('#status')).toHaveText('The selected fields were filled. The form was not submitted.');
      await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
      const generated = await page.locator('#new').inputValue();
      expect(generated).toMatch(/^Synthetic[0-9]-Fixture-Words$/);
      await expect(page.locator('#confirm')).toHaveValue(generated);
      if (scenario.id === 'S03') await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
      expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
      await expect(popup.getByRole('button', { name: scenario.decision, exact: true })).toHaveCount(0);
      await popup.getByRole('button', { name: 'Capture current fields', exact: true }).click();
      await expect(popup.locator('#status')).toHaveText('Credentials are waiting for your save decision. The host will confirm any write.');
      await popup.getByRole('button', { name: scenario.decision, exact: true }).click();
      await expect(popup.locator('#status')).toHaveText('The host confirmed that the credentials were saved.');
      await expect(popup.locator('#pending')).toBeHidden();
      await popup.close();
      await verifySavedLogin(session, page, generated);
    } finally { await session.close(); }
  });
}

for (const confirm of [true, false]) {
  test(`native: entered login capture ${confirm ? 'updates after host confirmation' : 'keeps the stored password when host confirmation is denied'}`, async () => {
    const session = await launch({ room: 'internet', unlock: true, approve: true, flows: true, confirm });
    try {
      const { page, popup } = await login(session);
      await popup.close();
      const entered = '  synthetic-typed-password-no-account  ';
      await page.locator('#user').fill('synthetic-user');
      await page.locator('#password').fill(entered);
      const capturePopup = await openPopup(session, page);
      await capturePopup.getByRole('button', { name: 'Capture entered credentials', exact: true }).click();
      await expect(capturePopup.locator('#status')).toHaveText('Credentials are waiting for your save decision. The host will confirm any write.');
      await expect(capturePopup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
      await expect(page.locator('#password')).toHaveValue(entered);
      await capturePopup.getByRole('button', { name: 'Update selected account', exact: true }).click();
      await expect(capturePopup.locator('#status')).toHaveText(confirm
        ? 'The host confirmed that the credentials were saved.'
        : 'The pending credentials were discarded. Values already on the page remain there.');
      await expect(capturePopup.locator('#pending')).toBeHidden();
      await capturePopup.close();
      await verifySavedLogin(session, page, confirm ? entered : 'synthetic-password-no-account');
    } finally { await session.close(); }
  });
}

test('native: discarding a generated password keeps the prior stored credential', async () => {
  const session = await launch({ room: 'developer', unlock: true, approve: true, flows: true, confirm: true });
  try {
    const { page, popup } = await fixture(session, 'S04', 'reset', 'Reset password (2 fields)');
    await popup.getByRole('button', { name: 'Reset password (2 fields)', exact: true }).click();
    await expect(page.locator('#new')).toHaveValue(/^Synthetic[0-9]-Fixture-Words$/);
    const generated = await page.locator('#new').inputValue();
    await popup.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('The pending credentials were discarded. Values already on the page remain there.');
    await expect(page.locator('#new')).toHaveValue(generated);
    await expect(popup.locator('#pending')).toBeHidden();
    await popup.close();
    await verifySavedLogin(session, page, 'synthetic-password-no-account');
  } finally { await session.close(); }
});

test('native: an approved one-time code keeps its leading zero and offers no password save', async () => {
  const session = await launch({ room: 'developer', unlock: true, approve: true, flows: true, confirm: true });
  try {
    const { page, popup } = await fixture(session, 'S09', 'leading-zero', 'Fill one-time code (1 fields)');
    await popup.getByRole('button', { name: 'Fill one-time code (1 fields)', exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('The selected fields were filled. The form was not submitted.');
    await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
    await expect(page.locator('#otp')).toHaveValue('012345');
    await expect(popup.getByRole('button', { name: 'Capture entered credentials', exact: true })).toHaveCount(0);
    await expect(popup.locator('#pending')).toBeHidden();
    expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
  } finally { await session.close(); }
});

test('native shim: always YES approves the first locked fill despite disabled fixture approval switches', async () => {
  const session = await launch({ room: 'internet', shim: true, unlock: false, approve: false, confirm: false });
  try {
    const { page, popup } = await login(session);
    await expect(popup.locator('#status')).toHaveText(lockedStatus);
    await unchanged(page);
    await popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('The selected fields were filled. The form was not submitted.');
    await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
    await expect(page.locator('#user')).toHaveValue('synthetic-user');
    await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
    expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
  } finally { await session.close(); }
});

test('native shim: explicit requests ask for PIN once until vault lock, with no page-load approval', async () => {
  const session = await launch({ room: 'internet', shim: true });
  try {
    const { page, popup } = await login(session);
    await expect(popup.locator('#status')).toHaveText(lockedStatus);
    await unchanged(page);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });
    await popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('The selected fields were filled. The form was not submitted.');
    await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
    await popup.close();
    const secondPopup = await verifySavedLogin(session, page, 'synthetic-password-no-account');
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 2 });
    await secondPopup.getByRole('button', { name: 'Lock vault', exact: true }).click();
    await expect(secondPopup.locator('#status')).toHaveText(lockedStatus);
    await expect(secondPopup.getByRole('button', { name: 'Lock vault', exact: true })).toBeDisabled();
    await secondPopup.close();
    await page.goto(`${server.origin}/?id=F01&variant=labeled`);
    await expect.poll(() => visibleLockedHint(page)).toBe(true);
    const relockedPopup = await openPopup(session, page);
    await expect(relockedPopup.locator('#status')).toHaveText(lockedStatus);
    await unchanged(page);
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 2 });
    await relockedPopup.getByRole('button', { name: 'Sign in (2 fields)', exact: true }).click();
    await expect(relockedPopup.locator('#status')).toHaveText('The selected fields were filled. The form was not submitted.');
    await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
    await expect(relockedPopup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
    expect(await approvalCounts(session)).toEqual({ pinPrompts: 2, approvals: 3 });
  } finally { await session.close(); }
});

test('native shim: always YES generates, captures and saves with login read-back', async ({}, info) => {
  const session = await launch({ room: 'developer', shim: true, flows: true, unlock: false, approve: false, confirm: false });
  try {
    const { page, popup } = await fixture(session, 'S03', 'current-new-confirm', 'Change password (3 fields)');
    await popup.getByRole('button', { name: 'Change password (3 fields)', exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('The selected fields were filled. The form was not submitted.');
    await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
    const generated = await page.locator('#new').inputValue();
    expect(generated).toMatch(/^Synthetic[0-9]-Fixture-Words$/);
    await expect(page.locator('#confirm')).toHaveValue(generated);
    await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
    await popup.getByRole('button', { name: 'Capture current fields', exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('Credentials are waiting for your save decision. The host will confirm any write.');
    const pendingScreenshot = info.outputPath('always-yes-pending-popup.png');
    await popup.screenshot({ path: pendingScreenshot });
    await info.attach('always-yes-pending-popup', { path: pendingScreenshot, contentType: 'image/png' });
    await popup.getByRole('button', { name: 'Update selected account', exact: true }).click();
    await expect(popup.locator('#status')).toHaveText('The host confirmed that the credentials were saved.');
    await expect(popup.locator('#pending')).toBeHidden();
    const savedScreenshot = info.outputPath('always-yes-saved-popup.png');
    await popup.screenshot({ path: savedScreenshot });
    await info.attach('always-yes-saved-popup', { path: savedScreenshot, contentType: 'image/png' });
    await popup.close();
    await verifySavedLogin(session, page, generated);
  } finally { await session.close(); }
});

for (const duplicate of ['Update selected account', 'Capture entered credentials']) {
  test(`native shim: reopening the popup and choosing ${duplicate} preserves the save awaiting host confirmation`, async () => {
    const session = await launch({ room: 'developer', shim: true, flows: true, confirmDelayMs: 2000 });
    try {
      const { page, popup } = await fixture(session, 'S03', 'current-new-confirm', 'Change password (3 fields)');
      await popup.getByRole('button', { name: 'Change password (3 fields)', exact: true }).click();
      await expect(page.locator('#new')).toHaveValue(/^Synthetic[0-9]-Fixture-Words$/);
      const generated = await page.locator('#new').inputValue();
      await popup.getByRole('button', { name: 'Capture current fields', exact: true }).click();
      await expect(popup.locator('#status')).toHaveText('Credentials are waiting for your save decision. The host will confirm any write.');
      await popup.getByRole('button', { name: 'Update selected account', exact: true }).click();
      // The marker is written by the actual shim before its bounded delay.
      // Reopen the real popup while the original host confirmation is pending.
      await expect.poll(async () => {
        const pendingDirectory = (await readdir(session.directory)).find((name) => name.startsWith('passsman-synthetic-pending-'));
        return pendingDirectory !== undefined && (await readdir(path.join(session.directory, pendingDirectory))).includes('confirmation-started');
      }).toBe(true);
      await popup.close();
      const reopened = await openPopup(session, page);
      await reopened.getByRole('button', { name: duplicate, exact: true }).click();
      await expect(reopened.locator('#status')).toHaveText(duplicate === 'Capture entered credentials'
        ? 'Finish or discard the pending action for this frame first.'
        : 'No fields were filled. Refresh the form or select it again.');
      await expect(reopened.locator('#pending')).toBeVisible();
      await expect.poll(async () => {
        await reopened.getByRole('button', { name: 'Refresh forms', exact: true }).click();
        return reopened.locator('#pending').isVisible();
      }).toBe(false);
      await reopened.close();
      await verifySavedLogin(session, page, generated);
    } finally { await session.close(); }
  });
}

test.describe('native interactive:', () => {
  test.skip(process.env.PASSSMAN_INTERACTIVE_UI_TESTS !== '1', 'Requires real Zenity on an isolated X display');
  test.setTimeout(60_000);

  test.beforeAll(async () => {
    await access(interactiveHost);
    const zenity = process.env.PASSSMAN_INTERACTIVE_ZENITY;
    expect(zenity && path.isAbsolute(zenity)).toBe(true);
    expect(process.env.DISPLAY).toBeTruthy();
    expect(process.env.GDK_BACKEND).toBe('x11');
    await access(zenity!);
    await HostDialog.absent();
  });

  // A real host window takes focus from the actual toolbar popup. Chromium
  // can close that popup; the worker must still finish the approved request.
  async function nextPopup(session: BrowserSession, page: Page, previous: Page): Promise<Page> {
    if (!previous.isClosed()) await previous.close();
    return openPopup(session, page);
  }

  async function request(popup: Page): Promise<HostDialog> {
    await popup.getByRole('button', { name: 'Sign in (2 fields)', exact: true }).click();
    return HostDialog.open();
  }

  test('one combined PIN and decision window, later approval without PIN, and lock reset', async ({}, info) => {
    const session = await launch({ room: 'internet', interactive: true });
    try {
      const opened = await login(session);
      const page = opened.page;
      let popup = opened.popup;
      await HostDialog.absent();
      expect(await approvalCounts(session)).toEqual({ pinPrompts: 0, approvals: 0 });

      const deniedFirst = await request(popup);
      await deniedFirst.screenshot(info, 'first-request-pin-allow-deny-empty');
      await unchanged(page);
      await deniedFirst.decide('deny');
      await unchanged(page);
      popup = await nextPopup(session, page, popup);
      await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeDisabled();

      const allowedFirst = await request(popup);
      await unchanged(page);
      await allowedFirst.pin('123456');
      await allowedFirst.screenshot(info, 'first-request-pin-allow-deny-masked');
      await unchanged(page);
      await allowedFirst.decide('allow');
      await expect(page.locator('#user')).toHaveValue('synthetic-user');
      await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
      expect(await approvalCounts(session)).toEqual({ pinPrompts: 2, approvals: 2 });

      if (!popup.isClosed()) await popup.close();
      await page.goto(`${server.origin}/?id=F01&variant=labeled`);
      popup = await openPopup(session, page);
      await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
      const deniedLater = await request(popup);
      await deniedLater.screenshot(info, 'later-request-allow-deny-without-pin');
      await unchanged(page);
      await deniedLater.decide('deny');
      await unchanged(page);
      expect(await approvalCounts(session)).toEqual({ pinPrompts: 2, approvals: 3 });

      popup = await nextPopup(session, page, popup);
      await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeEnabled();
      const allowedLater = await request(popup);
      await unchanged(page);
      await allowedLater.firstAccount();
      await allowedLater.decide('allow');
      await expect(page.locator('#user')).toHaveValue('synthetic-user');
      await expect(page.locator('#password')).toHaveValue('synthetic-password-no-account');
      expect(await approvalCounts(session)).toEqual({ pinPrompts: 2, approvals: 4 });
      expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);

      popup = await nextPopup(session, page, popup);
      await popup.getByRole('button', { name: 'Lock vault', exact: true }).click();
      await expect(popup.locator('#status')).toHaveText(lockedStatus);
      await popup.close();
      await page.goto(`${server.origin}/?id=F01&variant=labeled`);
      popup = await openPopup(session, page);
      const relocked = await request(popup);
      await relocked.screenshot(info, 'relocked-request-pin-and-decision');
      await relocked.decide('escape');
      await unchanged(page);
      expect(await approvalCounts(session)).toEqual({ pinPrompts: 3, approvals: 5 });
      popup = await nextPopup(session, page, popup);
      await expect(popup.getByRole('button', { name: 'Lock vault', exact: true })).toBeDisabled();
      await info.attach('interactive-host-boundary', {
        body: JSON.stringify({
          chromium: session.context.browser()?.version() ?? 'unavailable',
          extensionId, room: 'internet', proof: 'real-zenity-dialog-with-packaged-extension',
          separateHostPIN: true, syntheticCredentials: true, realVault: false,
          installedRoom: false, desktopEvents: 'synthetic-initial-unlock-and-explicit-vault-lock',
        }),
        contentType: 'application/json',
      });
    } finally { await session.close(); }
  });

  test('wrong PIN in the combined ALLOW dialog releases neither login field', async ({}, info) => {
    const session = await launch({ room: 'developer', interactive: true });
    try {
      const { page, popup } = await login(session);
      const dialog = await request(popup);
      await dialog.pin('654321');
      await dialog.screenshot(info, 'wrong-pin-same-allow-deny-dialog');
      await unchanged(page);
      await dialog.decide('allow');
      const reopened = await nextPopup(session, page, popup);
      await expect(reopened.getByRole('button', { name: 'Lock vault', exact: true })).toBeDisabled();
      await unchanged(page);
      expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
    } finally { await session.close(); }
  });

  test('Escape closes the first combined dialog with no approval or fill', async () => {
    const session = await launch({ room: 'developer', interactive: true });
    try {
      const { page, popup } = await login(session);
      const dialog = await request(popup);
      await dialog.decide('escape');
      const reopened = await nextPopup(session, page, popup);
      await expect(reopened.getByRole('button', { name: 'Lock vault', exact: true })).toBeDisabled();
      await unchanged(page);
      expect(await approvalCounts(session)).toEqual({ pinPrompts: 1, approvals: 1 });
    } finally { await session.close(); }
  });
});
