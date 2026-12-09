// register.mjs: drives the official Bitwarden web vault (served by
// Vaultwarden) with Playwright.
//
//   create      make the throwaway account, log in, and add one login item
//               with two URIs, a text custom field and a favorite star.
//               Report whether the item carries an item key.
//   check-edit  log in with a new browser, open the item, and prove that it
//               decrypts with the new password and keeps URIs, the custom
//               field, the favorite flag and the item key.
//   check-trash log in and prove the item is in the trash.
//
// Playwright comes from extension/node_modules (PASSSMAN_PLAYWRIGHT). The
// Chromium is PASSSMAN_CHROMIUM_EXECUTABLE. Output is one JSON line on
// stdout; diagnostics go to stderr. No secret is printed.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pwPath = process.env.PASSSMAN_PLAYWRIGHT;
if (!pwPath) { console.error('PASSSMAN_PLAYWRIGHT is not set'); process.exit(2); }
const { chromium } = require(pwPath);

const T = process.env.PASSSMAN_VAULT_E2E_T || process.env.T;
if (!T) { console.error('T is not set'); process.exit(2); }
const webUrl = fs.readFileSync(path.join(T, 'web-url'), 'utf8').trim();
const email = fs.readFileSync(path.join(T, 'email'), 'utf8').trim();
const master = fs.readFileSync(path.join(T, 'master'), 'utf8').trim();
const resultFile = path.join(T, 'register-result.json');

const ITEM_NAME = 'webvault-e2e-item';
const ITEM_USER = 'web-user';
const ITEM_PASSWORD = 'WebPass-123456!';
const CUSTOM_LABEL = 'custom-text';
const CUSTOM_VALUE = 'custom-value';
const URI1_HOST = 'web.example.invalid';
const URI2_HOST = 'web2.example.invalid';

const exe = process.env.PASSSMAN_CHROMIUM_EXECUTABLE || undefined;
const mode = process.argv[2] || '';

function log(...a) { console.error('[register]', ...a); }
function out(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }

async function launch() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: exe,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1500, height: 1100 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => log('pageerror', e.message));
  let lastSync = null;
  page.on('response', async (r) => {
    if (/\/api\/sync/.test(r.url())) { try { lastSync = await r.json(); } catch { /* ignore */ } }
  });
  return { browser, context, page, getSync: () => lastSync };
}

async function skipExtension(page) {
  const later = page.getByRole('button', { name: /add it later/i });
  if (await later.count()) { await later.first().click(); await page.waitForTimeout(700); }
  const skip = page.getByRole('link', { name: /skip to web app/i });
  if (await skip.count()) { await skip.first().click(); await page.waitForTimeout(3000); }
  const tour = page.getByRole('button', { name: /^skip$/i });
  if (await tour.count()) { await tour.first().click(); await page.waitForTimeout(700); }
}

async function register(page) {
  await page.goto(webUrl, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(1500);
  await page.getByRole('link', { name: /create account/i }).click();
  await page.waitForTimeout(1000);
  await page.locator('input[formcontrolname="email"]').fill(email);
  await page.locator('input[formcontrolname="name"]').fill('E2E User');
  await page.getByRole('button', { name: /continue/i }).click();
  await page.waitForTimeout(1500);
  await page.locator('input[formcontrolname="newPassword"]').fill(master);
  await page.locator('input[formcontrolname="newPasswordConfirm"]').fill(master);
  const breach = page.locator('input[formcontrolname="checkForBreaches"]');
  if (await breach.isChecked().catch(() => false)) await breach.uncheck().catch(() => {});
  await page.getByRole('button', { name: /create account/i }).click();
  await page.waitForTimeout(4000);
  await skipExtension(page);
}

async function login(page) {
  await page.goto(webUrl, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(1500);
  const emailInput = page.getByTestId('login-email-input');
  if (await emailInput.count()) await emailInput.fill(email);
  else await page.locator('input#email').fill(email);
  await page.getByRole('button', { name: /continue/i }).click();
  await page.waitForTimeout(1500);
  await page.locator('#masterPassword').fill(master);
  await page.getByRole('button', { name: /log in/i }).click();
  await page.waitForTimeout(4000);
  await skipExtension(page);
}

async function createItem(page) {
  await page.locator('#newItemDropdown').click();
  await page.waitForTimeout(1000);
  await page.getByRole('menuitem', { name: 'Login' }).click();
  await page.waitForTimeout(2000);
  await page.locator('input[formcontrolname="name"]').fill(ITEM_NAME);
  await page.locator('input[formcontrolname="username"]').fill(ITEM_USER);
  await page.locator('input[formcontrolname="password"]').fill(ITEM_PASSWORD);
  await page.locator('input[formcontrolname="uri"]').fill('https://' + URI1_HOST);
  await page.getByRole('button', { name: /add website/i }).click();
  await page.waitForTimeout(400);
  await page.locator('input[formcontrolname="uri"]').nth(1).fill(URI2_HOST);
  await page.locator('textarea[formcontrolname="notes"]').fill('web-notes');
  await page.getByRole('checkbox', { name: /favorite/i }).click();
  await page.getByRole('button', { name: /add field/i }).click();
  await page.waitForTimeout(700);
  await page.locator('#fieldLabel').fill(CUSTOM_LABEL);
  await page.getByRole('button', { name: /^Add$/ }).click();
  await page.waitForTimeout(800);
  await page.locator('input[formcontrolname="value"]').fill(CUSTOM_VALUE);
  const saved = page.waitForResponse((r) => /\/api\/ciphers/.test(r.url()) && r.request().method() === 'POST', { timeout: 30000 });
  await page.getByRole('button', { name: /^save$/i }).click();
  const resp = await saved;
  return resp.json();
}

function findCipher(sync, id) {
  if (!sync || !Array.isArray(sync.ciphers)) return null;
  return sync.ciphers.find((c) => c.id === id) || null;
}

async function cmdCreate() {
  const { browser, page } = await launch();
  try {
    await register(page);
    const saved = await createItem(page);
    const itemKey = typeof saved.key === 'string' && saved.key.length > 0;
    const result = { itemName: ITEM_NAME, itemId: saved.id, itemKey, itemKeyLength: itemKey ? saved.key.length : 0 };
    fs.writeFileSync(resultFile, JSON.stringify(result) + '\n', { mode: 0o600 });
    out({ ok: true, ...result });
    return 0;
  } finally { await browser.close(); }
}

async function openItem(page) {
  const row = page.getByRole('button', { name: ITEM_NAME });
  await row.first().click();
  await page.waitForTimeout(2500);
}

async function cmdCheckEdit() {
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  const newPassword = fs.readFileSync(path.join(T, 'tmp', 'web-newpass'), 'utf8').trim();
  const { browser, page, getSync } = await launch();
  try {
    await login(page);
    await page.waitForTimeout(1500);
    const cipher = findCipher(getSync(), result.itemId);
    await openItem(page);
    const username = await page.locator('input#userName').inputValue();
    // Reveal the password and compare it in memory; never print it.
    await page.getByRole('button', { name: /toggle visibility/i }).first().click();
    await page.waitForTimeout(300);
    const shownPassword = await page.locator('input#password').inputValue();
    const detailTexts = await page.locator('textarea').evaluateAll((els) => els.map((e) => e.value));
    const uriValues = await page.locator('input[type="text"]').evaluateAll((els) => els.map((e) => e.value));
    const check = {
      ok: true,
      decrypted: shownPassword === newPassword,
      passwordChanged: shownPassword === newPassword,
      username: username === ITEM_USER,
      uri1: uriValues.includes(URI1_HOST),
      uri2: uriValues.includes(URI2_HOST),
      customField: detailTexts.includes(CUSTOM_VALUE),
      favorite: !!(cipher && cipher.favorite === true),
      itemKey: !!(cipher && typeof cipher.key === 'string' && cipher.key.length > 0),
      active: !!(cipher && !cipher.deletedDate),
    };
    check.ok = check.decrypted && check.username && check.uri1 && check.uri2 && check.customField && check.favorite && check.itemKey && check.active;
    if (!check.ok) log('check-edit failed', JSON.stringify(check));
    out(check);
    return check.ok ? 0 : 1;
  } finally { await browser.close(); }
}

async function cmdCheckTrash() {
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  const { browser, page, getSync } = await launch();
  try {
    await login(page);
    await page.waitForTimeout(1500);
    const cipher = findCipher(getSync(), result.itemId);
    await page.getByRole('button', { name: /filter: trash/i }).click();
    await page.waitForTimeout(2000);
    const row = page.getByRole('button', { name: ITEM_NAME });
    const inTrashView = (await row.count()) > 0;
    const deletedDate = !!(cipher && cipher.deletedDate);
    const check = { ok: inTrashView && deletedDate, inTrashView, deletedDate };
    if (!check.ok) log('check-trash failed', JSON.stringify(check));
    out(check);
    return check.ok ? 0 : 1;
  } finally { await browser.close(); }
}

let code;
try {
  if (mode === 'create') code = await cmdCreate();
  else if (mode === 'check-edit') code = await cmdCheckEdit();
  else if (mode === 'check-trash') code = await cmdCheckTrash();
  else { console.error('usage: register.mjs create|check-edit|check-trash'); code = 2; }
} catch (e) {
  log('error', e && e.message ? e.message : String(e));
  out({ ok: false, error: e && e.message ? e.message : String(e) });
  code = 1;
}
process.exit(code);
