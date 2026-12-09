import { test, expect, chromium, type BrowserContext, type Worker } from '@playwright/test';
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { corpus, initialExpectations } from '../corpus.js';
import { startFixtureServer } from '../fixture-server.js';
import type { FieldObservation, GroupAssessment, FillAssignment } from '../../src/contracts/index.js';

let context: BrowserContext;
let worker: Worker;
let server: Awaited<ReturnType<typeof startFixtureServer>>;
let profile: string;

test.beforeAll(async () => {
  const extension = path.resolve('build/test-extension');
  await access(path.join(extension, 'manifest.json'));
  const profileRoot = path.resolve('tmp/playwright-profiles');
  await mkdir(profileRoot, { recursive: true });
  profile = await mkdtemp(path.join(profileRoot, 'corpus-'));
  server = await startFixtureServer();
  const executablePath = process.env.PASSSMAN_CHROMIUM_EXECUTABLE;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: process.env.PASSSMAN_HEADED !== '1',
      ...(executablePath ? { executablePath } : { channel: 'chromium' }),
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  } catch (error) {
    try { await context?.close(); }
    finally {
      await server.close();
      await rm(profile, { recursive: true, force: true });
    }
    throw error;
  }
});

test.afterAll(async () => {
  try { await context?.close(); }
  finally {
    if (server) await server.close();
    if (profile) await rm(profile, { recursive: true, force: true });
  }
});

async function inspect(url: string) {
  return worker.evaluate(async (targetUrl) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((candidate) => candidate.url === targetUrl);
    if (tab?.id === undefined) throw new Error('Fixture tab not found');
    return chrome.tabs.sendMessage(tab.id, { type: 'fixture:inspect' }, { frameId: 0 });
  }, url) as Promise<{
    fixtureHarness: boolean;
    title: string;
    fields: { id: string; type: string; nativeFormId: string | null; autocomplete: string }[];
    closedRootAvailable: boolean;
    pageMarkerVisible: boolean;
  }>;
}

type EngineGroup = Omit<GroupAssessment, 'fields'> & {
  fields: (FieldObservation & { fixtureId: string | null })[];
  assignment: { assignments: FillAssignment[]; reason: string | null };
};
interface EngineResult { groups: EngineGroup[]; revision: number; pending: boolean; rootCount: number; state: string }
async function engine(url: string, type = 'engine:inspect'): Promise<EngineResult> {
  return worker.evaluate(async ({ targetUrl, messageType }) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === targetUrl);
    if (tab?.id === undefined) throw new Error('Fixture tab not found');
    return chrome.tabs.sendMessage(tab.id, { type: messageType }, { frameId: 0 });
  }, { targetUrl: url, messageType: type });
}

async function settled(url: string): Promise<EngineResult> {
  await expect.poll(async () => {
    const result = await engine(url);
    return result.state === 'active' && !result.pending;
  }).toBe(true);
  return engine(url);
}

async function command(url: string, message: Record<string, unknown>): Promise<{ status: string; reason?: string }> {
  return worker.evaluate(async ({ targetUrl, command }) => {
    const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === targetUrl);
    if (tab?.id === undefined) throw new Error('Fixture tab not found');
    return chrome.tabs.sendMessage(tab.id, command, { frameId: 0 });
  }, { targetUrl: url, command: message });
}

test('fill: real login writes two exact targets without submission and rejects replay', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F01&variant=labeled`;
  try {
    await page.goto(url); await settled(url);
    expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
    expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
    await expect(page.locator('#user')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
    expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
    expect((await command(url, { type: 'engine:commit' })).status).toBe('cancelled');
  } finally { await page.close(); }
});

for (const delay of [31_000, 121_000]) {
  test(`fill: prepared login after ${delay}ms of host interaction`, async () => {
    const page = await context.newPage();
    const url = `${server.origin}/?id=F01&variant=labeled`;
    try {
      await page.goto(url); await settled(url);
      expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
      expect((await command(url, { type: 'engine:advance-clock', milliseconds: delay })).status).toBe('advanced');
      if (delay === 31_000) {
        expect((await command(url, { type: 'engine:ready' })).status).toBe('prepared');
        expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
        await expect(page.locator('#user')).toHaveValue('fixture-person@example.invalid');
        await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
      } else {
        expect(await command(url, { type: 'engine:ready' })).toEqual({ status: 'abstained', reason: 'expired-or-retired-plan' });
        expect((await command(url, { type: 'engine:commit' })).status).toBe('cancelled');
        await expect(page.locator('#user')).toHaveValue('');
        await expect(page.locator('#password')).toHaveValue('');
      }
      expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
    } finally { await page.close(); }
  });
}

for (const [key, expected] of [['D11/focus-replacement', 'partial'], ['D12/next-target-replacement', 'partial']] as const) {
  test(`behavior: ${key}`, async () => {
    const page = await context.newPage();
    const [id, variant] = key.split('/');
    const url = `${server.origin}/?id=${id}&variant=${variant}`;
    try {
      await page.goto(url); await settled(url);
      expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
      expect((await command(url, { type: 'engine:commit' })).status).toBe(expected);
      await expect(page.locator('#replacement')).toHaveValue('');
    } finally { await page.close(); }
  });
}

for (const key of ['V01/hidden', 'V01/transparent', 'V01/clipped', 'V01/offscreen',
  'V02/readonly', 'V02/disabled', 'V02/inert', 'V04/foreign-overlay', 'V05/forged-tag', 'V05/forged-id']) {
  test(`behavior: ${key}`, async () => {
    const page = await context.newPage();
    const [id, variant] = key.split('/');
    const url = `${server.origin}/?id=${id}&variant=${variant}`;
    try {
      await page.goto(url); await settled(url);
      expect((await command(url, { type: 'engine:prepare' })).status).toBe('abstained');
      expect((await command(url, { type: 'engine:commit' })).status).toBe('cancelled');
      await expect(page.locator('#password')).toHaveValue('');
    } finally { await page.close(); }
  });
}

for (const key of ['V06/hidden-after-approval', 'V08/edit-after-prepare']) {
  test(`behavior: ${key}`, async () => {
    const page = await context.newPage();
    const [id, variant] = key.split('/');
    const url = `${server.origin}/?id=${id}&variant=${variant}`;
    try {
      await page.goto(url); await settled(url);
      expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
      await page.evaluate((action) => (window as unknown as { fixtureActions: Record<string, () => void> }).fixtureActions[action]!(), id === 'V06' ? 'hide' : 'edit');
      expect((await command(url, { type: 'engine:commit' })).status).toBe('cancelled');
      await expect(page.locator('#password')).toHaveValue('');
      if (id === 'V08') await expect(page.locator('#user')).toHaveValue('synthetic-late-edit');
    } finally { await page.close(); }
  });
}

test('behavior: V07/maxlength', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=V07&variant=maxlength`;
  try {
    await page.goto(url); await settled(url);
    expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
    expect((await command(url, { type: 'engine:commit' })).status).toBe('cancelled');
    await expect(page.locator('#password')).toHaveValue('');
    await expect(page.locator('#user')).toHaveValue('');
  } finally { await page.close(); }
});

for (const variant of ['four-slots', 'six-slots', 'eight-slots']) {
  test(`behavior: S10/${variant}`, async () => {
    const page = await context.newPage();
    const url = `${server.origin}/?id=S10&variant=${variant}`;
    const count = variant === 'four-slots' ? 4 : variant === 'six-slots' ? 6 : 8;
    try {
      await page.goto(url); await settled(url);
      expect(await command(url, { type: 'engine:prepare', operation: 'otp' })).toEqual({ status: 'prepared' });
      expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
      const values = await page.locator('input').evaluateAll((fields) => fields.map((field) => (field as HTMLInputElement).value));
      expect(values).toEqual(Array.from({ length: count }, (_, index) => String(index)));
    } finally { await page.close(); }
  });
}

for (const variant of ['select-first', 'select-second', 'no-selection']) {
  test(`behavior: G02/${variant}`, async () => {
    const page = await context.newPage();
    const url = `${server.origin}/?id=G02&variant=${variant}`;
    try {
      await page.goto(url); await settled(url);
      const fieldId = variant === 'select-first' ? 'user' : 'user2';
      const result = await command(url, { type: 'engine:prepare', ...(variant === 'no-selection' ? {} : { fieldId }) });
      if (variant === 'no-selection') expect(result.status).toBe('abstained');
      else {
        expect(result).toEqual({ status: 'prepared' });
        expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
        await expect(page.locator(`#${fieldId}`)).toHaveValue('fixture-person@example.invalid');
      }
      await expect(page.locator(variant === 'select-second' ? '#password' : '#password2')).toHaveValue('');
    } finally { await page.close(); }
  });
}

test('behavior: G03/login-signup', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=G03&variant=login-signup`;
  try {
    await page.goto(url); await settled(url);
    expect(await command(url, { type: 'engine:prepare', fieldId: 'user' })).toEqual({ status: 'prepared' });
    expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
    await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
    await expect(page.locator('#new')).toHaveValue('');
    await expect(page.locator('#signup-email')).toHaveValue('');
  } finally { await page.close(); }
});

test('fill: changed submit control purpose invalidates flow without an attribute mutation', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F01&variant=labeled`;
  try {
    await page.goto(url);
    await page.evaluate(() => {
      const submit = document.createElement('input'); submit.type = 'submit'; submit.value = 'Sign in';
      document.getElementById('submit')!.replaceWith(submit);
      document.getElementById('password')!.addEventListener('focus', () => { submit.value = 'Create account'; }, { once: true });
    });
    await settled(url);
    expect(await command(url, { type: 'engine:prepare' })).toEqual({ status: 'prepared' });
    expect((await command(url, { type: 'engine:commit' })).status).toBe('partial');
    await expect(page.locator('#password')).toHaveValue('');
  } finally { await page.close(); }
});

test('fill: overwrite approval cannot refresh an edit made while approval is pending', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=V08&variant=existing-value`;
  try {
    await page.goto(url); await settled(url);
    expect(await command(url, { type: 'engine:prepare', overwrite: true })).toEqual({ status: 'prepared' });
    expect(await command(url, { type: 'engine:ready' })).toEqual({ status: 'prepared' });
    await page.locator('#user').fill('synthetic-edited-during-approval');
    expect((await command(url, { type: 'engine:ready' })).status).toBe('abstained');
    expect((await command(url, { type: 'engine:commit' })).status).toBe('cancelled');
    await expect(page.locator('#user')).toHaveValue('synthetic-edited-during-approval');
    await expect(page.locator('#password')).toHaveValue('');
  } finally { await page.close(); }
});

for (const variant of ['existing-value', 'explicit-overwrite']) {
  test(`behavior: V08/${variant}`, async () => {
    const page = await context.newPage();
    const url = `${server.origin}/?id=V08&variant=${variant}`;
    try {
      await page.goto(url);
      await page.locator('#user').fill('synthetic-existing-edit');
      await settled(url);
      const allowed = variant === 'explicit-overwrite';
      expect((await command(url, { type: 'engine:prepare', overwrite: allowed })).status).toBe(allowed ? 'prepared' : 'abstained');
      expect((await command(url, { type: 'engine:commit' })).status).toBe(allowed ? 'filled' : 'cancelled');
      await expect(page.locator('#user')).toHaveValue(allowed ? 'fixture-person@example.invalid' : 'synthetic-existing-edit');
      await expect(page.locator('#password')).toHaveValue(allowed ? 'Fixture-Current-Secret-42' : '');
    } finally { await page.close(); }
  });
}

for (const variant of ['action-change', 'submitter-change']) {
  test(`behavior: A14/${variant}`, async () => {
    const page = await context.newPage();
    const url = `${server.origin}/?id=A14&variant=${variant}`;
    try {
      await page.goto(url); await settled(url);
      expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
      await page.evaluate(() => (window as unknown as { fixtureActions: { change(): void } }).fixtureActions.change());
      expect((await command(url, { type: 'engine:commit' })).status).toBe('cancelled');
      await expect(page.locator('#user')).toHaveValue('');
      await expect(page.locator('#password')).toHaveValue('');
      expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
    } finally { await page.close(); }
  });
}

test('behavior: G06/external-submitter', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=G06&variant=external-submitter`;
  try {
    await page.goto(url); await settled(url);
    expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
    expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
    await expect(page.locator('#user')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
    expect(await page.locator('#external-submit').evaluate((button) => (button as HTMLButtonElement).form?.id)).toBe('login');
    expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
  } finally { await page.close(); }
});

for (const [key, operation] of [['S02/new-and-confirm', 'generate-new-password'],
  ['S03/current-new-confirm', 'change-password'], ['S04/reset', 'generate-new-password'], ['S09/leading-zero', 'otp']] as const) {
  test(`behavior: ${key}`, async () => {
    const page = await context.newPage();
    const [id, variant] = key.split('/');
    const url = `${server.origin}/?id=${id}&variant=${variant}`;
    try {
      await page.goto(url); await settled(url);
      expect((await command(url, { type: 'engine:prepare', operation })).status).toBe('prepared');
      expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
      if (id === 'S09') await expect(page.locator('#f1')).toHaveValue('012345');
      else {
        await expect(page.locator('#new')).toHaveValue('Fixture-New-Secret-42');
        await expect(page.locator('#confirm')).toHaveValue('Fixture-New-Secret-42');
        if (id === 'S03') await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
      }
      expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
    } finally { await page.close(); }
  });
}

const simpleLogins = [
  ['F01/labeled', 'user', 'password'], ['F02/opaque-identifiers', 'x17', 'z42'],
  ['F03/native-labels', 'user', 'password'], ['F04/external-labels', 'user', 'password'],
  ['F05/nested-labels', 'user', 'password'], ['F06/aria-label', 'user', 'password'],
  ['F06/aria-references', 'user', 'password'], ['F06/bounded-references', 'user', 'password'],
  ['F08/implicit-text', 'user', 'password'], ['F12/autocomplete-off', 'user', 'password'],
  ['F16/utility-class', 'user', 'password'], ['F16/renamed-utility-class', 'user', 'password'],
  ['G01/modal', 'user', 'password'], ['G04/newsletter-decoy', 'user', 'password'],
  ['G05/external-owner', 'user', 'password'], ['G08/checkbox-between', 'user', 'password'],
  ['G08/search-between', 'user', 'password'],
] as const;

for (const [key, username, password] of simpleLogins) {
  test(`behavior: ${key}`, async () => {
    const page = await context.newPage();
    const [id, variant] = key.split('/');
    const url = `${server.origin}/?id=${id}&variant=${variant}`;
    try {
      await page.goto(url);
      const result = await settled(url);
      const groups = result.groups.filter((group) => group.selectedFlow === 'login');
      expect(groups).toHaveLength(1);
      const group = groups[0]!;
      const roles = Object.fromEntries(group.fields.filter((field) => field.fixtureId).map((field) => [field.fixtureId, field.semanticRole]));
      expect(roles[username]).toBe('username');
      expect(roles[password]).toBe('current-password');
      const assigned = group.assignment.assignments.map((assignment) => ({
        id: group.fields.find((field) => field.handle === assignment.handle)?.fixtureId,
        source: assignment.source,
      }));
      expect(assigned).toEqual([{ id: username, source: 'username' }, { id: password, source: 'saved-password' }]);
      expect(JSON.stringify(result)).not.toContain('fixture-person@example.invalid');
      expect(group.fields.every((field) => !('value' in field))).toBe(true);
    } finally { await page.close(); }
  });
}

const submitCountOf = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount);

test('behavior: F15/russian-table', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F15&variant=russian-table`;
  try {
    await page.goto(url);
    const result = await settled(url);
    expect(result.groups).toHaveLength(1);
    const group = result.groups[0]!;
    expect(group.selectedFlow).toBe('login');
    const roles = Object.fromEntries(group.fields.filter((field) => field.fixtureId).map((field) => [field.fixtureId, field.semanticRole]));
    expect(roles).toEqual({ who: 'username', secret: 'current-password' });
    expect(group.fields.find((field) => field.fixtureId === 'who')!.featureIds).toContain('identifier-compound-username');
    expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
    expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
    await expect(page.locator('#who')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#secret')).toHaveValue('Fixture-Current-Secret-42');
    expect(await submitCountOf(page)).toBe(0);
  } finally { await page.close(); }
});

test('behavior: F15/russian-registration', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F15&variant=russian-registration`;
  try {
    await page.goto(url);
    const group = (await settled(url)).groups[0]!;
    expect(group.selectedFlow).toBe('registration');
    const roles = Object.fromEntries(group.fields.filter((field) => field.fixtureId).map((field) => [field.fixtureId, field.semanticRole]));
    expect(roles).toEqual({ r1: null, r2: 'username', r3: 'new-password', r4: 'confirm-new-password' });
    expect(group.assignment.assignments).toEqual([]);
    expect((await command(url, { type: 'engine:prepare' })).status).toBe('abstained');
    for (const id of ['r1', 'r2', 'r3', 'r4']) await expect(page.locator(`#${id}`)).toHaveValue('');
    expect(await submitCountOf(page)).toBe(0);
  } finally { await page.close(); }
});

const rolesOf = (group: { fields: { fixtureId: string | null; semanticRole: string | null }[] }) =>
  Object.fromEntries(group.fields.filter((field) => field.fixtureId).map((field) => [field.fixtureId, field.semanticRole]));

for (const [key, identifierRole, code] of [
  ['F15/russian-tab-login', 'email-identifier', 'localized:ru.email-full-acc'],
  ['F15/russian-tab-tie', 'username', 'identifier-tie'],
] as const) {
  test(`behavior: ${key}`, async () => {
    const page = await context.newPage();
    const [id, variant] = key.split('/');
    const url = `${server.origin}/?id=${id}&variant=${variant}`;
    try {
      await page.goto(url);
      const result = await settled(url);
      expect(result.groups).toHaveLength(1);
      const group = result.groups[0]!;
      expect(group.selectedFlow).toBe('login');
      expect(rolesOf(group)).toEqual({ login: identifierRole, password: 'current-password' });
      expect(group.fields.find((field) => field.fixtureId === 'login')!.featureIds).toContain(code);
      expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
      expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
      await expect(page.locator('#login')).toHaveValue('fixture-person@example.invalid');
      await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
      expect(await submitCountOf(page)).toBe(0);
    } finally { await page.close(); }
  });
}

test('behavior: F15/tie-registration', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F15&variant=tie-registration`;
  try {
    await page.goto(url);
    const group = (await settled(url)).groups[0]!;
    expect(group.selectedFlow).toBe('registration');
    expect(rolesOf(group).user).toBe('username');
    expect((await command(url, { type: 'engine:prepare' })).status).toBe('abstained');
    for (const id of ['login', 'new', 'confirm']) await expect(page.locator(`#${id}`)).toHaveValue('');
    expect(await submitCountOf(page)).toBe(0);
  } finally { await page.close(); }
});

test('behavior: F16/fieldset-per-input', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F16&variant=fieldset-per-input`;
  try {
    await page.goto(url);
    const result = await settled(url);
    expect(result.groups).toHaveLength(1);
    const group = result.groups[0]!;
    expect(group.selectedFlow).toBe('login');
    expect(rolesOf(group)).toEqual({ email: 'email-identifier', password: 'current-password' });
    expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
    expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
    await expect(page.locator('#email')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
    expect(await submitCountOf(page)).toBe(0);
  } finally { await page.close(); }
});

// A controlled-input framework rewrites attributes of the input on every input event, in one batch.
// The page ends with the values it began with, so the prepared fill must stay valid.
for (const variant of ['react-controlled-name', 'react-placeholder-flip']) {
  test(`behavior: F16/${variant} keeps the fill when a framework rewrites an attribute and restores it`, async () => {
    const page = await context.newPage();
    const url = `${server.origin}/?id=F16&variant=${variant}`;
    try {
      await page.goto(url);
      const group = (await settled(url)).groups[0]!;
      expect(group.selectedFlow).toBe('login');
      expect(rolesOf(group)).toEqual({ email: 'email-identifier', password: 'current-password' });
      expect((await command(url, { type: 'engine:prepare', overwrite: true })).status).toBe('prepared');
      expect(await command(url, { type: 'engine:commit' })).toEqual(expect.objectContaining({ status: 'filled' }));
      await expect(page.locator('#email')).toHaveValue('fixture-person@example.invalid');
      await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
      expect(await submitCountOf(page)).toBe(0);
    } finally { await page.close(); }
  });
}

test('behavior: F16/name-change a real name change between prepare and write still cancels', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F16&variant=name-change`;
  try {
    await page.goto(url); await settled(url);
    expect((await command(url, { type: 'engine:prepare', overwrite: true })).status).toBe('prepared');
    await page.evaluate(() => (window as unknown as { fixtureActions: { rename(): void } }).fixtureActions.rename());
    const result = await command(url, { type: 'engine:commit' });
    expect(['cancelled', 'partial', 'abstained']).toContain(result.status);
    await expect(page.locator('#email')).toHaveValue('');
    await expect(page.locator('#password')).toHaveValue('');
  } finally { await page.close(); }
});

test('behavior: F16/role-button-context reads a role=button label', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F16&variant=role-button-context`;
  try {
    await page.goto(url);
    const group = (await settled(url)).groups[0]!;
    expect(group.selectedFlow).toBe('identifier-first');
    expect(rolesOf(group)).toEqual({ email: 'email-identifier' });
  } finally { await page.close(); }
});

test('behavior: F16/newsletter-fieldset is never filled by a login in another fieldset', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F16&variant=newsletter-fieldset`;
  try {
    await page.goto(url);
    const result = await settled(url);
    const login = result.groups.find((group) => group.fields.some((field) => field.fixtureId === 'password'))!;
    expect(login.fields.map((field) => field.fixtureId)).not.toContain('newsletter');
    expect(login.selectedFlow).toBe('login');
    expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
    expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
    await expect(page.locator('#newsletter')).toHaveValue('');
    await expect(page.locator('#email')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
  } finally { await page.close(); }
});

test('behavior: F16/search-fieldset search never receives the identifier', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F16&variant=search-fieldset`;
  try {
    await page.goto(url);
    const group = (await settled(url)).groups.find((candidate) => candidate.fields.some((field) => field.fixtureId === 'password'))!;
    expect(rolesOf(group).search).toBe('other');
    expect(group.selectedFlow).toBe('login');
    expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
    expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
    await expect(page.locator('#search')).toHaveValue('');
    await expect(page.locator('#email')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
  } finally { await page.close(); }
});

for (const [variant, decoy, decoyId] of [['captcha-row', 'captcha_login', 'c1'], ['search-row', 'searchuser', 's1']] as const) {
  test(`behavior: F15/${variant}`, async () => {
    const page = await context.newPage();
    const url = `${server.origin}/?id=F15&variant=${variant}`;
    try {
      await page.goto(url);
      const group = (await settled(url)).groups[0]!;
      const roles = Object.fromEntries(group.fields.filter((field) => field.fixtureId).map((field) => [field.fixtureId, field.semanticRole]));
      expect(roles).toEqual({ [decoyId]: null, p1: 'current-password' });
      expect(group.selectedFlow).toBe('reauthentication');
      expect(group.assignment.assignments.map((assignment) => assignment.source)).toEqual(['saved-password']);
      expect((await command(url, { type: 'engine:prepare' })).status).toBe('prepared');
      expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
      await expect(page.locator(`[name=${decoy}]`)).toHaveValue('');
      await expect(page.locator('#p1')).toHaveValue('Fixture-Current-Secret-42');
      expect(await submitCountOf(page)).toBe(0);
    } finally { await page.close(); }
  });
}

for (const [key, expectedRole] of [
  ['F10/masked-otp', 'otp'], ['F11/required-search', 'other'],
  ['F11/required-contact', 'email-identifier'], ['F11/required-payment', 'other'],
] as const) {
  test(`behavior: ${key}`, async () => {
    const page = await context.newPage();
    const [id, variant] = key.split('/');
    const url = `${server.origin}/?id=${id}&variant=${variant}`;
    try {
      await page.goto(url);
      const { groups } = await settled(url);
      expect(groups.flatMap((group) => group.fields).map((field) => field.semanticRole)).toContain(expectedRole);
      expect(groups.flatMap((group) => group.assignment.assignments)).toEqual([]);
    } finally { await page.close(); }
  });
}

for (const variant of ['unknown-token', 'wrong-token-order', 'duplicate-detail']) {
  test(`behavior: F13/${variant}`, async () => {
    const page = await context.newPage();
    const url = `${server.origin}/?id=F13&variant=${variant}`;
    try {
      await page.goto(url);
      const fields = (await settled(url)).groups.flatMap((group) => group.fields);
      expect(fields.find((field) => field.fixtureId === 'password')?.autocomplete.valid).toBe(false);
      expect(fields.find((field) => field.fixtureId === 'password')?.autocomplete.detail).toBe(null);
    } finally { await page.close(); }
  });
}

for (const [key, roots] of [['D01/open-root', 2], ['D02/closed-root', 2], ['D05/nested-roots', 3]] as const) {
  test(`behavior: ${key}`, async () => {
    const page = await context.newPage();
    const [id, variant] = key.split('/');
    const url = `${server.origin}/?id=${id}&variant=${variant}`;
    try {
      await page.goto(url);
      const result = await settled(url);
      expect(result.rootCount).toBe(roots);
      expect(result.groups.filter((group) => group.selectedFlow === 'login')).toHaveLength(1);
      const fields = result.groups.flatMap((group) => group.fields);
      expect(new Set(fields.map((field) => field.handle)).size).toBe(fields.length);
      expect(fields.find((field) => field.fixtureId === 'password')?.semanticRole).toBe('current-password');
    } finally { await page.close(); }
  });
}

test('behavior: D09/autocomplete-change', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=D09&variant=autocomplete-change`;
  try {
    await page.goto(url);
    const before = await settled(url);
    expect(before.groups.flatMap((group) => group.fields).find((field) => field.fixtureId === 'password')?.semanticRole).toBe('current-password');
    await page.evaluate(() => (window as unknown as { fixtureActions: { change(): void } }).fixtureActions.change());
    await expect.poll(async () => (await engine(url)).revision).toBeGreaterThan(before.revision);
    const after = await settled(url);
    expect(after.groups.flatMap((group) => group.fields).find((field) => field.fixtureId === 'password')?.semanticRole).toBe('new-password');
    expect(after.groups.flatMap((group) => group.assignment.assignments).some((assignment) => assignment.source === 'saved-password')).toBe(false);
  } finally { await page.close(); }
});

test('infrastructure: installed extension reaches the actual fixture in an isolated world', async ({}, info) => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=G05&variant=external-owner`;
  try {
    await page.goto(url);
    await page.evaluate(() => { Object.assign(globalThis, { fixturePageWorldMarker: 'page-world' }); });
    // Poll only for initial content-script readiness; failures still fail the test.
    await expect.poll(async () => (await inspect(url)).fixtureHarness).toBe(true);
    const result = await inspect(url);
    expect(result.title).toBe('Passsman fixture G05/external-owner');
    expect(result.fields.find((field) => field.id === 'user')?.nativeFormId).toBe('login');
    expect(result.pageMarkerVisible).toBe(false);
    expect(Object.keys(result.fields[0] ?? {})).not.toContain('value');
    const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
    expect(manifest.name).toBe('Passsman fixture harness only');
    expect(manifest.permissions).not.toContain('nativeMessaging');
    await info.attach('browser-environment', {
      body: JSON.stringify({ chromium: context.browser()?.version() ?? 'unavailable', extensionId: new URL(worker.url()).host, proof: 'test-harness-only' }),
      contentType: 'application/json',
    });
  } finally { await page.close(); }
});

test('infrastructure: closed root is accessible to the extension capability', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=D02&variant=closed-root`;
  try {
    await page.goto(url);
    expect(await page.evaluate(() => document.getElementById('host')?.shadowRoot)).toBe(null);
    await expect.poll(async () => (await inspect(url)).closedRootAvailable).toBe(true);
  } finally { await page.close(); }
});

test('infrastructure: first input event replaces the next synthetic target', async () => {
  const page = await context.newPage();
  try {
    await page.goto(`${server.origin}/?id=D12&variant=next-target-replacement`);
    await page.locator('#user').fill('synthetic-event-trigger');
    await expect(page.locator('#password')).toHaveCount(0);
    await expect(page.locator('#replacement')).toHaveValue('');
    // This proves the adversarial fixture works, not that the filler refuses it.
  } finally { await page.close(); }
});

test('infrastructure: all declared synthetic variants load without page exceptions', async () => {
  test.setTimeout(120_000);
  const page = await context.newPage();
  let currentFixture = '';
  const errors: { fixture: string; error: string }[] = [];
  page.on('pageerror', (error) => errors.push({ fixture: currentFixture, error: error.message }));
  try {
    for (const row of corpus) {
      for (const variant of row.variants) {
        currentFixture = `${row.id}/${variant}`;
        await page.goto(`${server.origin}/?id=${row.id}&variant=${variant}`);
        await expect(page).toHaveTitle(`Passsman fixture ${currentFixture}`);
      }
    }
    expect(errors).toEqual([]);
  } finally { await page.close(); }
});

// Page code that changes classes and styles inside the form when focus moves.
// Some writes change nothing (as on PayPal sign-in); the floating label change is real.
async function addFocusNoise(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(() => {
    const form = document.getElementById('login')!;
    const user = document.getElementById('user')!, pass = document.getElementById('password')!;
    for (const [input, wrapId] of [[user, 'user-wrap'], [pass, 'pass-wrap']] as const) {
      const wrap = document.createElement('div'); wrap.id = wrapId;
      input.previousElementSibling!.before(wrap);
      wrap.append(input.previousElementSibling!, input);
    }
    const error = document.createElement('div'); error.id = 'emailErrorMessage'; error.textContent = 'x'; error.hidden = false;
    const toggles = document.createElement('span'); toggles.className = 'showPassword';
    const toggles2 = document.createElement('span'); toggles2.className = 'hidePassword';
    form.append(error, toggles, toggles2);
    const userWrap = document.getElementById('user-wrap')!, passWrap = document.getElementById('pass-wrap')!;
    user.addEventListener('blur', () => { error.classList.remove('show'); userWrap.style.zIndex = '1'; userWrap.classList.remove('focused'); });
    user.addEventListener('focus', () => { userWrap.classList.add('focused'); });
    pass.addEventListener('focus', () => { toggles.classList.add('hide'); toggles2.classList.add('hide'); passWrap.classList.toggle('focused'); });
    pass.addEventListener('blur', () => { passWrap.classList.remove('focused'); });
  });
}

test('fill: class and style writes inside the form on focus and blur do not cancel a list fill', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F01&variant=labeled`;
  try {
    await page.goto(url);
    await addFocusNoise(page);
    await settled(url);
    expect(await command(url, { type: 'engine:prepare', overwrite: true })).toEqual({ status: 'prepared' });
    expect(await command(url, { type: 'engine:commit' })).toEqual(expect.objectContaining({ status: 'filled' }));
    await expect(page.locator('#user')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
    expect(await page.evaluate(() => (window as unknown as { fixtureSubmitCount: number }).fixtureSubmitCount)).toBe(0);
  } finally { await page.close(); }
});

test('fill: a target hidden by a class change after approval is not filled', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F01&variant=labeled`;
  try {
    await page.goto(url);
    await addFocusNoise(page);
    await page.evaluate(() => {
      const css = document.createElement('style'); css.textContent = '.gone{display:none}'; document.head.append(css);
    });
    await settled(url);
    expect(await command(url, { type: 'engine:prepare', overwrite: true })).toEqual({ status: 'prepared' });
    await page.evaluate(() => document.getElementById('pass-wrap')!.classList.add('gone'));
    const result = await command(url, { type: 'engine:commit' });
    expect(['cancelled', 'partial', 'abstained']).toContain(result.status);
    expect(result.reason).toMatch(/hidden|changed-flow|changed-group|changed-target|offscreen|occluded/);
    await expect(page.locator('#password')).toHaveValue('');
  } finally { await page.close(); }
});

test('fill: a floating label that reveals on :focus-within is filled', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F05&variant=floating-label`;
  try {
    await page.goto(url);
    await settled(url);
    // The wrapper is opacity 0 until focus, so the pre-focus exposure check
    // tolerates it; the commit focuses each target, re-checks strict exposure,
    // then writes.
    expect(await command(url, { type: 'engine:prepare', overwrite: true })).toEqual({ status: 'prepared' });
    expect((await command(url, { type: 'engine:commit' })).status).toBe('filled');
    await expect(page.locator('#user')).toHaveValue('fixture-person@example.invalid');
    await expect(page.locator('#password')).toHaveValue('Fixture-Current-Secret-42');
    expect(await submitCountOf(page)).toBe(0);
  } finally { await page.close(); }
});

test('fill: a floating label that stays transparent after focus is refused', async () => {
  const page = await context.newPage();
  const url = `${server.origin}/?id=F01&variant=labeled`;
  await page.goto(url);
  // A wrapper that never reveals, even on focus. The field is a visible-on-focus
  // candidate, so the strict post-focus check must refuse it.
  await page.evaluate(() => {
    document.body.innerHTML = '<form id="login"><h2>Sign in</h2>'
      + '<label class="float"><span class="row" style="opacity:0"><input id="user" type="text" autocomplete="username"></span><span>Username</span></label>'
      + '<label class="float"><span class="row" style="opacity:0"><input id="password" type="password" autocomplete="current-password"></span><span>Password</span></label>'
      + '<button type="submit">Sign in</button></form>';
  });
  try {
    await settled(url);
    expect(await command(url, { type: 'engine:prepare', overwrite: true })).toEqual({ status: 'prepared' });
    const result = await command(url, { type: 'engine:commit' });
    expect(['cancelled', 'partial']).toContain(result.status);
    expect(result.reason).toBe('hidden-control');
    await expect(page.locator('#user')).toHaveValue('');
    await expect(page.locator('#password')).toHaveValue('');
  } finally { await page.close(); }
});

// Data-driven detector check for the OTP and delivery variants that have no
// per-variant browser test yet. It loads each fixture in the real DOM and
// compares the group roles, flow, membership and delivery flags with the
// recorded initial expectation.
const detectorExpectationCases = [
  'F05/floating-label', 'F11/lone-search', 'G04/lone-newsletter',
  'S05/lone-identifier', 'S05/lone-identifier-prefilled', 'S12/lone-coupon',
  'F10/masked-authenticator',
  'S09/autocomplete-only', 'S09/label-2fa', 'S09/id-mfa', 'S09/data-form-type-otp',
  'S09/number-one-time', 'S09/numeric-heading', 'S09/code-inputmode', 'S09/code-no-shape',
  'S09/name-otp-heading', 'S09/name-totp', 'S09/authenticator-phone',
  'S10/five-slots', 'S10/seven-slots', 'S10/ten-slots', 'S10/hidden-csrf', 'S10/submit-input',
  'S10/numeric-heading', 'S10/mixed-type', 'S10/first-slot-autocomplete', 'S10/name-otp-slots',
  'S12/sms-resend', 'S12/authenticator-app', 'S12/totp-sms-fallback', 'S12/recovery-link',
  'S12/verify-phone', 'S12/zip-five-digit', 'S12/payment-security-code', 'S12/product-code-search',
  'S12/promo-code', 'S12/split-phone', 'S12/split-date', 'S12/pin-boxes',
  'S12/passcode-login', 'S12/passcode-autocomplete',
] as const;

for (const key of detectorExpectationCases) {
  test(`behavior: ${key}`, async () => {
    const page = await context.newPage();
    const [id, variant] = key.split('/');
    const url = `${server.origin}/?id=${id}&variant=${variant}`;
    try {
      await page.goto(url);
      const result = await settled(url);
      const expected = initialExpectations[key];
      if (!expected) throw new Error(`Missing initial expectation for ${key}`);
      const holding = result.groups.filter((group) => expected.sameGroup.every((fixture) => group.fields.some((field) => field.fixtureId === fixture)));
      expect(holding).toHaveLength(1);
      const group = holding[0]!;
      expect(group.selectedFlow).toBe(expected.flow);
      const roles = new Map(group.fields.filter((field) => field.fixtureId).map((field) => [field.fixtureId, field.semanticRole]));
      for (const fixture of expected.sameGroup) expect(roles.get(fixture) ?? null).toBe(expected.roles[fixture] ?? null);
      for (const fixture of expected.outsideGroup) expect(roles.has(fixture)).toBe(false);
      expect(group.delivered === true).toBe(expected.delivered === true);
      expect(group.authenticator === true).toBe(expected.authenticator === true);
    } finally { await page.close(); }
  });
}
