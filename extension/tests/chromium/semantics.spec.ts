import { test, expect, chromium, type Browser, type Page } from '../cdp/harness.js';
import { build } from 'esbuild';
import { startFixtureServer } from '../fixture-server.js';
import type { FieldObservation, FillAssignment, FillOperation, GroupAssessment } from '../../src/contracts/index.js';

// Real Chromium classification and assignment proof. The fixture exports call
// production lifecycle/detector APIs; they neither release nor fill credentials.
let browser: Browser;
let server: Awaited<ReturnType<typeof startFixtureServer>>;
let script: string;

type ObservedField = FieldObservation & { fixtureId: string | null; hostId: string | null };
type ObservedGroup = Omit<GroupAssessment, 'fields'> & { fields: ObservedField[] };
interface Inspection { groups: ObservedGroup[]; revision: number; pending: boolean; roots: number }
interface Assignment { assignments: FillAssignment[]; reason: string | null }
declare global {
  interface Window {
    SemanticsFixture: {
      inspect(): Inspection;
      assign(groupHandle: string, operation: FillOperation, selectedHandle?: string): Assignment;
      select(selectedHandle?: string): { group: GroupAssessment | null; reason: string | null };
      route(): void;
    };
  }
}

test.beforeAll(async () => {
  const result = await build({ bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'SemanticsFixture',
    stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
      import { DocumentLifecycle } from './src/chrome/index.ts';
      import { collectDocument, assignFields, selectGroup } from './src/detector/index.ts';
      let groups = [], collectedRevision = -1;
      const lifecycle = new DocumentLifecycle({ document,
        onChange: snapshot => { groups = collectDocument(document, snapshot); collectedRevision = snapshot.revision; },
        onInvalidate: () => { groups = []; } });
      lifecycle.start();
      export function inspect() {
        const snapshot = lifecycle.snapshot();
        return { groups: groups.map(group => ({ ...group, fields: group.fields.map(field => {
          const element = lifecycle.resolve(field.handle), root = element?.getRootNode();
          return { ...field, fixtureId:element?.id ?? null, hostId:root && 'host' in root ? root.host.id : null };
        }) })), revision:snapshot.revision, roots:snapshot.roots.length,
          pending:snapshot.pending || collectedRevision !== snapshot.revision };
      }
      export function assign(groupHandle, operation, selectedHandle) {
        const selected = selectGroup(collectDocument(document, lifecycle.flush()), groupHandle);
        return selected.group ? assignFields(selected.group, operation, selectedHandle) : {assignments:[],reason:selected.reason};
      }
      export function select(selectedHandle) { return selectGroup(collectDocument(document, lifecycle.flush()), selectedHandle); }
      export function route() { lifecycle.routeChanged(); }
    ` } });
  script = result.outputFiles[0]!.text;
  server = await startFixtureServer();
  const executablePath = process.env.PASSSMAN_CHROMIUM_EXECUTABLE;
  try {
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chromium' }),
      args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  } catch (error) {
    await server.close();
    throw error;
  }
});

test.afterAll(async () => { try { await browser?.close(); } finally { await server?.close(); } });

const inspect = (page: Page): Promise<Inspection> => page.evaluate(() => window.SemanticsFixture.inspect());
const fields = (inspection: Inspection): ObservedField[] => inspection.groups.flatMap((group) => group.fields);
async function settled(page: Page): Promise<Inspection> {
  await expect.poll(async () => (await inspect(page)).pending).toBe(false);
  return inspect(page);
}
async function fixture(id: string, variant: string): Promise<Page> {
  const page = await browser.newPage();
  try {
    await page.goto(`${server.origin}/?id=${id}&variant=${variant}`);
    await page.addScriptTag({ content: script });
    await settled(page);
    return page;
  } catch (error) { await page.close(); throw error; }
}
const assign = (page: Page, groupHandle: string, operation: FillOperation, selectedHandle?: string): Promise<Assignment> =>
  page.evaluate(({ group, op, field }) => window.SemanticsFixture.assign(group, op, field), { group: groupHandle, op: operation, field: selectedHandle });
const ids = (group: ObservedGroup, assignments: readonly FillAssignment[]): (string | null | undefined)[] =>
  assignments.map((assignment) => group.fields.find((field) => field.handle === assignment.handle)?.fixtureId);

test('behavior: F07/duplicate-shadow-ids', async () => {
  const page = await fixture('F07', 'duplicate-shadow-ids');
  try {
    const before = await inspect(page);
    expect(before.roots).toBe(3);
    const same = fields(before).filter((field) => field.fixtureId === 'same');
    expect(same).toHaveLength(2);
    expect(same.find((field) => field.hostId === 'host')?.semanticRole).toBe('username');
    expect(same.find((field) => field.hostId === 'other')?.semanticRole).toBe('other');
    expect(new Set(same.map((field) => field.rootHandle)).size).toBe(2);
    expect(new Set(same.map((field) => field.handle)).size).toBe(2);
    const login = before.groups.find((group) => group.selectedFlow === 'login')!;
    expect(login).toBeDefined();
    expect(login.fields.every((field) => field.hostId === 'host')).toBe(true);
    const planned = await assign(page, login.groupHandle, 'login');
    expect(planned.reason).toBe(null);
    expect(planned.assignments.map((assignment) => assignment.source)).toEqual(['username', 'saved-password']);
    expect(planned.assignments.every((assignment) => login.fields.some((field) => field.handle === assignment.handle))).toBe(true);
    await page.evaluate(() => { document.getElementById('other')!.shadowRoot!.querySelector('label')!.textContent = 'Recovery code'; });
    await expect.poll(async () => (await inspect(page)).revision).toBeGreaterThan(before.revision);
    expect(fields(await settled(page)).find((field) => field.fixtureId === 'same' && field.hostId === 'host')?.semanticRole).toBe('username');
  } finally { await page.close(); }
});

for (const variant of ['reveal-in-place', 'reveal-then-reclassify']) {
  test(`behavior: F09/${variant}`, async () => {
    const page = await fixture('F09', variant);
    try {
      const before = await inspect(page);
      expect(fields(before).find((field) => field.fixtureId === 'password')?.semanticRole).toBe('current-password');
      await page.evaluate(() => (document.getElementById('password') as HTMLInputElement).type = 'text');
      await expect.poll(async () => (await inspect(page)).revision).toBeGreaterThan(before.revision);
      const revealed = await settled(page);
      const password = fields(revealed).find((field) => field.fixtureId === 'password')!;
      expect(password.inputType).toBe('text');
      expect(password.semanticRole).toBe('current-password');
      expect((await assign(page, password.groupHandle, 'login')).assignments.some((assignment) => assignment.handle === password.handle && assignment.source === 'saved-password')).toBe(true);
      if (variant === 'reveal-then-reclassify') {
        await page.evaluate(() => {
          (document.getElementById('password') as HTMLInputElement).autocomplete = 'one-time-code';
          history.pushState({}, '', '?step=otp');
          window.SemanticsFixture.route();
        });
        await expect.poll(async () => (await inspect(page)).revision).toBeGreaterThan(revealed.revision);
        const after = await settled(page);
        const otp = fields(after).find((field) => field.fixtureId === 'password')!;
        expect(otp.semanticRole).toBe('otp');
        expect(otp.handle).not.toBe(password.handle);
        expect((await assign(page, otp.groupHandle, 'login')).assignments).toEqual([]);
        expect((await assign(page, otp.groupHandle, 'otp')).assignments).toEqual([{ handle: otp.handle, role: 'otp', source: 'otp' }]);
      }
    } finally { await page.close(); }
  });
}

for (const variant of ['sectioned', 'webauthn-last', 'webauthn-wrong-position']) {
  test(`behavior: F14/${variant}`, async () => {
    const page = await fixture('F14', variant);
    try {
      const result = await inspect(page);
      expect(result.groups).toHaveLength(1);
      const group = result.groups[0]!;
      const user = group.fields.find((field) => field.fixtureId === 'user')!;
      if (variant === 'sectioned') {
        expect(group.fields.every((field) => field.autocomplete.valid && field.autocomplete.section === 'section-login')).toBe(true);
        expect(group.selectedFlow).toBe('login');
        expect(ids(group, (await assign(page, group.groupHandle, 'login')).assignments)).toEqual(['user', 'password']);
      } else {
        expect(user.autocomplete).toEqual({ valid: variant === 'webauthn-last', section: null,
          detail: variant === 'webauthn-last' ? 'username' : null, webauthn: variant === 'webauthn-last' });
        expect(group.need).toBe('identifier-only');
        expect(group.fields.some((field) => field.semanticRole === 'current-password')).toBe(false);
        expect((await assign(page, group.groupHandle, 'login')).assignments).toEqual([]);
        expect((await assign(page, group.groupHandle, 'identifier')).assignments).toEqual([{ handle: user.handle, role: 'username', source: 'username' }]);
      }
    } finally { await page.close(); }
  });
}

test('behavior: G07/giant-form', async () => {
  const page = await fixture('G07', 'giant-form');
  try {
    const result = await inspect(page);
    const groups = result.groups.filter((group) => group.selectedFlow === 'login');
    expect(groups).toHaveLength(2);
    expect(new Set(groups.flatMap((group) => group.fields.map((field) => field.nativeFormHandle))).size).toBe(1);
    expect(new Set(groups.map((group) => group.groupHandle)).size).toBe(2);
    expect(await page.evaluate(() => window.SemanticsFixture.select().reason)).toBe('ambiguous-group');
    for (const [userId, passwordId] of [['user', 'password'], ['user2', 'password2']]) {
      const selectedField = fields(result).find((field) => field.fixtureId === passwordId)!;
      const group = groups.find((entry) => entry.groupHandle === selectedField.groupHandle)!;
      expect(await page.evaluate((handle) => window.SemanticsFixture.select(handle).group?.groupHandle, selectedField.handle)).toBe(group.groupHandle);
      expect(ids(group, (await assign(page, group.groupHandle, 'login', selectedField.handle)).assignments)).toEqual([userId, passwordId]);
    }
  } finally { await page.close(); }
});

test('behavior: G09/reauthentication', async () => {
  const page = await fixture('G09', 'reauthentication');
  try {
    const result = await inspect(page);
    expect(result.groups).toHaveLength(1);
    const group = result.groups[0]!;
    expect(group.selectedFlow).toBe('reauthentication');
    expect(group.need).toBe('current-secret-requested');
    const planned = await assign(page, group.groupHandle, 'login');
    expect(planned.reason).toBe(null);
    expect(planned.assignments).toEqual([{ handle: group.fields[0]!.handle, role: 'current-password', source: 'saved-password' }]);
    expect(group.fields[0]!.fixtureId).toBe('password');
  } finally { await page.close(); }
});

test('behavior: S01/single-new-password', async () => {
  const page = await fixture('S01', 'single-new-password');
  try {
    const result = await inspect(page);
    expect(result.groups).toHaveLength(1);
    const group = result.groups[0]!;
    expect(group.selectedFlow).toBe('registration');
    expect(group.need).toBe('new-secret-requested');
    expect((await assign(page, group.groupHandle, 'login')).assignments).toEqual([]);
    const generation = await assign(page, group.groupHandle, 'generate-new-password');
    expect(generation.reason).toBe(null);
    expect(generation.assignments).toEqual([{ handle: group.fields.find((field) => field.fixtureId === 'new')!.handle, role: 'new-password', source: 'generated-password' }]);
  } finally { await page.close(); }
});

for (const [variant, role, flow] of [
  ['recovery-code', 'recovery-code', 'recovery-challenge'], ['otp', 'otp', 'otp-challenge'],
  ['pin', 'pin', 'non-authentication'], ['cvc', 'other', 'non-authentication'], ['postal-code', 'other', 'non-authentication'],
] as const) {
  test(`behavior: S12/${variant}`, async () => {
    const page = await fixture('S12', variant);
    try {
      const result = await inspect(page);
      expect(result.groups).toHaveLength(1);
      const group = result.groups[0]!;
      expect(group.fields).toHaveLength(1);
      expect(group.fields[0]!.semanticRole).toBe(role);
      expect(group.selectedFlow).toBe(flow);
      expect((await assign(page, group.groupHandle, 'login')).assignments).toEqual([]);
      const otp = await assign(page, group.groupHandle, 'otp');
      if (variant === 'otp') expect(otp.assignments).toEqual([{ handle: group.fields[0]!.handle, role: 'otp', source: 'otp' }]);
      else expect(otp.assignments).toEqual([]);
    } finally { await page.close(); }
  });
}

test('behavior: D06/single-input-host', async () => {
  const page = await fixture('D06', 'single-input-host');
  try {
    const result = await inspect(page);
    expect(result.roots).toBe(2);
    expect(fields(result)).toHaveLength(1);
    const input = fields(result)[0]!;
    expect(input.hostId).toBe('host');
    expect(input.semanticRole).toBe('username');
    expect(input.autocomplete.detail).toBe(null);
    expect(input.featureIds).toContain('label-username');
    expect(await page.evaluate(() => document.getElementById('host')!.shadowRoot!.getElementById('user')!.getAttribute('aria-label'))).toBe(null);
  } finally { await page.close(); }
});

test('behavior: D07/multi-input-host', async () => {
  const page = await fixture('D07', 'multi-input-host');
  try {
    const result = await inspect(page);
    expect(result.roots).toBe(2);
    expect(fields(result)).toHaveLength(2);
    expect(fields(result).map((field) => field.semanticRole)).toEqual([null, null]);
    expect(fields(result).every((field) => !field.featureIds.includes('label-current-password'))).toBe(true);
    for (const group of result.groups) expect((await assign(page, group.groupHandle, 'login')).assignments).toEqual([]);
  } finally { await page.close(); }
});

for (const variant of ['canvas', 'unsupported-custom']) {
  test(`behavior: D16/${variant}`, async () => {
    const page = await fixture('D16', variant);
    try {
      const result = await inspect(page);
      expect(fields(result)).toHaveLength(1);
      const control = fields(result)[0]!;
      expect(control.elementKind).toBe('custom');
      expect(control.editable).toBe(false);
      expect(control.featureIds).toContain('unsupported-control');
      expect((await assign(page, control.groupHandle, 'login')).assignments).toEqual([]);
      expect((await assign(page, control.groupHandle, 'manual-single-field')).assignments).toEqual([]);
    } finally { await page.close(); }
  });
}

test('behavior: F05/floating-label is a visible-on-focus login candidate', async () => {
  const page = await fixture('F05', 'floating-label');
  try {
    const result = await settled(page);
    const group = result.groups.find((candidate) => candidate.fields.some((field) => field.fixtureId === 'user') && candidate.fields.some((field) => field.fixtureId === 'password'));
    expect(group).toBeTruthy();
    const user = group!.fields.find((field) => field.fixtureId === 'user')!;
    const pass = group!.fields.find((field) => field.fixtureId === 'password')!;
    // The wrapper inside each label is opacity 0 until :focus-within, so the
    // fields are candidates, not visible at collection time.
    expect(user.visibleAtCollection).toBe(false);
    expect(pass.visibleAtCollection).toBe(false);
    expect(user.visibleOnFocus).toBe(true);
    expect(pass.visibleOnFocus).toBe(true);
    expect(group!.selectedFlow).toBe('login');
  } finally { await page.close(); }
});

test('behavior: S05/lone-identifier is identifier-first', async () => {
  const page = await fixture('S05', 'lone-identifier');
  try {
    const result = await settled(page);
    const group = result.groups.find((candidate) => candidate.fields.some((field) => field.fixtureId === 'doc'));
    expect(group).toBeTruthy();
    expect(group!.selectedFlow).toBe('identifier-first');
    expect(group!.fields.find((field) => field.fixtureId === 'doc')!.semanticRole).toBe('username');
  } finally { await page.close(); }
});
