import { test, expect, chromium, type Browser, type Page } from '../cdp/harness.js';
import { build } from 'esbuild';
import { startFixtureServer } from '../fixture-server.js';

// Real Chromium DOM proof. Privileged closed-root discovery is covered by the
// installed extension harness; this suite injects no credentials or vault APIs.
let browser: Browser;
let server: Awaited<ReturnType<typeof startFixtureServer>>;
let script: string;

test.beforeAll(async () => {
  const result = await build({ bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'LifecycleFixture',
    stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
      import { DocumentLifecycle, RootRegistry } from './src/chrome/index.ts';
      import { collectDocument } from './src/detector/index.ts';
      let fields = [], changes = 0, invalidations = 0, collectedRevision = -1;
      const throwing = new URL(location.href).searchParams.get('variant') === 'throwing-probe';
      const lifecycle = new DocumentLifecycle({ document,
        probeShadowRoot: host => { if (throwing) throw new Error('unsupported probe'); return host.shadowRoot; },
        onInvalidate: () => { invalidations++; },
        onChange: snapshot => {
          changes++;
          fields = collectDocument(document, snapshot).flatMap(group => group.fields).map(field => ({
            handle:field.handle, id:lifecycle.resolve(field.handle)?.id ?? null, role:field.semanticRole, group:field.groupHandle,
            inputType:field.inputType, editable:field.editable, visible:field.visibleAtCollection }));
          collectedRevision = snapshot.revision;
        } });
      lifecycle.start();
      export function inspect() { const s = lifecycle.snapshot(); return { fields, changes, invalidations,
        revision:s.revision, pending:s.pending || collectedRevision !== s.revision, state:s.state, roots:s.roots.length,
        focusedId:s.focusedElement?.id ?? null, scanStats:s.scanStats }; }
      export function resolve(handle) { return lifecycle.resolve(handle) !== null; }
      export function stop() { lifecycle.stop(); }
      export function start() { lifecycle.start(); }
      export function destroy() { lifecycle.destroy(); }
      export function route() { lifecycle.routeChanged(); }
      export function flush() { lifecycle.flush(); }
      export function ownHint() {
        const host = document.createElement('div'); lifecycle.own(host);
        host.attachShadow({mode:'open'}).innerHTML='<input id="owned-password" type="password" autocomplete="current-password">';
        (document.getElementById('login') ?? document.body).append(host); return host;
      }
      export async function adoptQueued() {
        const frame = document.createElement('iframe');
        const ready = new Promise(resolve => frame.addEventListener('load', resolve, {once:true}));
        frame.srcdoc = '<!doctype html><body></body>'; document.body.append(frame); await ready;
        const host = document.createElement('div'); host.innerHTML = '<div></div>'.repeat(1000); document.body.append(host);
        let probes = 0;
        const registry = new RootRegistry(document, () => { probes++; return null; });
        registry.enqueue(host); frame.contentDocument.body.append(host);
        const result = registry.discoverSlice(); registry.clear();
        return {visited:result.visited,pending:result.pending,probes};
      }
    ` } });
  script = result.outputFiles[0]!.text;
  server = await startFixtureServer();
  const executablePath = process.env.PASSSMAN_CHROMIUM_EXECUTABLE;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chromium' }),
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

test.afterAll(async () => { try { await browser?.close(); } finally { await server?.close(); } });

interface Inspection {
  fields: { handle: string; id: string | null; role: string | null; group: string; inputType: string | null; editable: boolean; visible: boolean }[];
  changes: number; invalidations: number; revision: number; pending: boolean;
  state: string; roots: number; focusedId: string | null; scanStats: { visited: number; slices: number; maxSliceVisits: number };
}
declare global {
  interface Window {
    LifecycleFixture: { inspect(): Inspection; resolve(handle: string): boolean; stop(): void; start(): void;
      destroy(): void; route(): void; flush(): void; ownHint(): Element;
      adoptQueued(): Promise<{ visited: number; pending: boolean; probes: number }> };
  }
}
async function fixture(id = 'F01', variant = 'labeled', html?: string): Promise<Page> {
  const page = await browser.newPage();
  await page.goto(`${server.origin}/?id=${id}&variant=${variant}`);
  if (html !== undefined) await page.evaluate((markup) => { document.body.innerHTML = markup; }, html);
  await page.addScriptTag({ content: script });
  await expect.poll(async () => (await inspect(page)).pending).toBe(false);
  return page;
}
const inspect = (page: Page): Promise<Inspection> => page.evaluate(() => window.LifecycleFixture.inspect());

for (const variant of ['unsupported-probe', 'throwing-probe']) {
  test(`behavior: D03/${variant}`, async () => {
    const page = await fixture('D03', variant);
    try {
      const result = await inspect(page);
      expect(result.roots).toBe(1);
      expect(result.fields).toEqual([]);
      expect(result.state).toBe('active');
      expect(result.scanStats.maxSliceVisits).toBeLessThanOrEqual(200);
    } finally { await page.close(); }
  });
}

test('behavior: D04/late-root', async () => {
  const page = await fixture('D04', 'late-root');
  try {
    expect((await inspect(page)).fields).toEqual([]);
    await page.evaluate(() => {
      document.getElementById('host')!.attachShadow({ mode: 'open' }).innerHTML = '<form><label>Password<input id="late" type="password" autocomplete="current-password"></label></form>';
    });
    await expect.poll(async () => (await inspect(page)).fields.map((field) => field.id)).toContain('late');
    expect((await inspect(page)).roots).toBe(2);
  } finally { await page.close(); }
});

test('behavior: D04/focus-repair', async () => {
  const page = await fixture('D04', 'focus-repair');
  try {
    await page.waitForTimeout(1100);
    await page.evaluate(() => {
      const host = document.getElementById('host')!;
      host.attachShadow({ mode: 'open' }).innerHTML = '<input id="focused-late" type="password" autocomplete="current-password">';
      host.focus();
    });
    await expect.poll(async () => (await inspect(page)).fields.map((field) => field.id)).toContain('focused-late');
  } finally { await page.close(); }
});

for (const variant of ['move-between-groups', 'slot-reassignment']) test(`behavior: D08/${variant}`, async () => {
  const page = await fixture('D08', variant);
  try {
    const before = (await inspect(page)).fields.find((field) => field.id === 'user')!;
    await page.evaluate((operation) => {
      if (operation === 'move-between-groups') document.getElementById('other')!.append(document.getElementById('user')!);
      else document.getElementById('user')!.slot = 'alternate';
    }, variant);
    expect(await page.evaluate((handle) => window.LifecycleFixture.resolve(handle), before.handle)).toBe(false);
    await expect.poll(async () => (await inspect(page)).fields.find((field) => field.id === 'user')?.handle).not.toBe(before.handle);
  } finally { await page.close(); }
});

test('lifecycle browser: remove and reinsert shadow host retires its control handles', async () => {
  const page = await fixture('D01', 'open-root');
  try {
    const before = (await inspect(page)).fields.find((field) => field.id === 'password')!;
    await page.evaluate(() => { const host = document.getElementById('host')!; host.remove(); document.body.prepend(host); });
    expect(await page.evaluate((handle) => window.LifecycleFixture.resolve(handle), before.handle)).toBe(false);
    await expect.poll(async () => (await inspect(page)).fields.find((field) => field.id === 'password')?.handle).not.toBe(before.handle);
    expect((await inspect(page)).roots).toBe(2);
  } finally { await page.close(); }
});

test('lifecycle browser: adopted shadow root leaves its former document registry', async () => {
  const page = await fixture('D01', 'open-root');
  try {
    const before = (await inspect(page)).fields.find((field) => field.id === 'password')!;
    await page.evaluate(async () => {
      (document.getElementById('host')!.shadowRoot!.getElementById('password') as HTMLInputElement).focus();
      const frame = document.createElement('iframe');
      const ready = new Promise<void>((resolve) => frame.addEventListener('load', () => resolve(), { once: true }));
      frame.srcdoc = '<!doctype html><body></body>'; document.body.append(frame); await ready;
      frame.contentDocument!.body.append(document.getElementById('host')!);
    });
    await expect.poll(async () => (await inspect(page)).roots).toBe(1);
    expect(await page.evaluate((handle) => window.LifecycleFixture.resolve(handle), before.handle)).toBe(false);
    expect((await inspect(page)).fields).toEqual([]);
    expect((await inspect(page)).focusedId).toBe(null);
  } finally { await page.close(); }
});

test('lifecycle browser: queued scans do not follow adopted nodes into another document', async () => {
  const page = await fixture();
  try {
    expect(await page.evaluate(() => window.LifecycleFixture.adoptQueued())).toEqual({ visited: 0, pending: false, probes: 0 });
  } finally { await page.close(); }
});

test('lifecycle browser: owned UI mutations inside a form preserve pending target identity', async () => {
  const page = await fixture();
  try {
    const before = await inspect(page);
    await page.evaluate(() => {
      const host = window.LifecycleFixture.ownHint();
      (host as HTMLElement).style.display = 'none'; host.remove(); window.LifecycleFixture.flush();
    });
    const after = await inspect(page);
    expect(after.revision).toBe(before.revision);
    expect(after.invalidations).toBe(before.invalidations);
    expect(await page.evaluate((handle) => window.LifecycleFixture.resolve(handle), before.fields[0]!.handle)).toBe(true);
  } finally { await page.close(); }
});

test('behavior: D09/type-change', async () => {
  const page = await fixture();
  try {
    const before = await inspect(page);
    await page.locator('#password').evaluate((element) => { (element as HTMLInputElement).type = 'hidden'; });
    await expect.poll(async () => (await inspect(page)).revision).toBeGreaterThan(before.revision);
    await expect.poll(async () => (await inspect(page)).fields.find((field) => field.id === 'password')?.inputType).toBe('hidden');
    expect((await inspect(page)).fields.find((field) => field.id === 'password')?.visible).toBe(false);
  } finally { await page.close(); }
});

test('behavior: D10/label-change', async () => {
  const page = await fixture('D10', 'label-change');
  try {
    const before = await inspect(page);
    await page.evaluate(() => { document.querySelector('label[for=password]')!.textContent = 'One-time verification code'; });
    await expect.poll(async () => (await inspect(page)).revision).toBeGreaterThan(before.revision);
    await expect.poll(async () => (await inspect(page)).fields.find((field) => field.id === 'password')?.role).not.toBe('current-password');
  } finally { await page.close(); }
});

test('lifecycle browser: nested external ARIA label text invalidates classification', async () => {
  const page = await fixture('F01', 'labeled', '<span id="label"><b>Username</b></span><form><input id="user" aria-labelledby="label"><input id="password" type="password" autocomplete="current-password"></form>');
  try {
    const before = await inspect(page);
    await page.evaluate(() => { document.querySelector('#label b')!.firstChild!.textContent = 'One-time verification code'; });
    await expect.poll(async () => (await inspect(page)).revision).toBeGreaterThan(before.revision);
  } finally { await page.close(); }
});

test('lifecycle browser: real back-forward-cache restoration retires old handles', async () => {
  const page = await fixture();
  try {
    const before = await inspect(page);
    await page.evaluate(() => {
      Object.assign(window, { fixtureRestored: false });
      window.addEventListener('pageshow', (event) => { Object.assign(window, { fixtureRestored: event.persisted }); });
    });
    await page.goto(`${server.origin}/?id=F02&variant=opaque-identifiers`);
    await page.goBack({ waitUntil: 'commit' });
    expect(await page.evaluate(() => (window as unknown as { fixtureRestored: boolean }).fixtureRestored)).toBe(true);
    await expect.poll(async () => (await inspect(page)).pending).toBe(false);
    expect(await page.evaluate((handle) => window.LifecycleFixture.resolve(handle), before.fields[0]!.handle)).toBe(false);
    expect((await inspect(page)).fields[0]!.handle).not.toBe(before.fields[0]!.handle);
  } finally { await page.close(); }
});

test('behavior: D13/unrelated-mutation-storm', async () => {
  const page = await fixture('D13', 'unrelated-mutation-storm');
  try {
    const before = await inspect(page);
    await page.evaluate(async () => {
      const feed = document.getElementById('feed')!;
      for (let i = 0; i < 40; i++) {
        const span = document.createElement('span'); span.textContent = `unrelated ${i}`;
        feed.replaceChildren(span); feed.className = `ticker-${i}`;
        await new Promise<void>((resolve) => setTimeout(resolve, 2));
      }
    });
    await page.locator('#user').focus();
    await expect.poll(async () => (await inspect(page)).pending).toBe(false);
    const after = await inspect(page);
    expect(after.revision).toBe(before.revision);
    expect(after.changes - before.changes).toBeLessThanOrEqual(2);
    expect(after.scanStats.maxSliceVisits).toBeLessThanOrEqual(200);
    expect(after.fields.find((field) => field.id === 'password')?.handle).toBe(before.fields.find((field) => field.id === 'password')?.handle);
  } finally { await page.close(); }
});

test('lifecycle browser: stop and repeated start replace handles and keep one active lifecycle', async () => {
  const page = await fixture();
  try {
    const before = await inspect(page);
    await page.evaluate(() => { window.LifecycleFixture.stop(); window.LifecycleFixture.stop(); });
    expect((await inspect(page)).roots).toBe(0);
    expect(await page.evaluate((handle) => window.LifecycleFixture.resolve(handle), before.fields[0]!.handle)).toBe(false);
    await page.evaluate(() => { window.LifecycleFixture.start(); window.LifecycleFixture.start(); });
    await expect.poll(async () => (await inspect(page)).pending).toBe(false);
    const restarted = await inspect(page);
    expect(restarted.roots).toBe(1);
    expect(restarted.fields).toHaveLength(before.fields.length);
    expect(restarted.fields[0]!.handle).not.toBe(before.fields[0]!.handle);
    await page.evaluate(() => window.LifecycleFixture.destroy());
    expect((await inspect(page)).state).toBe('destroyed');
    expect((await inspect(page)).roots).toBe(0);
  } finally { await page.close(); }
});

test('lifecycle browser: route retires handles and extension-owned roots are excluded by identity', async () => {
  const page = await fixture();
  try {
    const before = await inspect(page);
    await page.evaluate(() => { window.LifecycleFixture.ownHint(); window.LifecycleFixture.route(); });
    expect(await page.evaluate((handle) => window.LifecycleFixture.resolve(handle), before.fields[0]!.handle)).toBe(false);
    await expect.poll(async () => (await inspect(page)).pending).toBe(false);
    const after = await inspect(page);
    expect(after.roots).toBe(1);
    expect(after.fields.map((field) => field.id)).not.toContain('owned-password');
  } finally { await page.close(); }
});

// 2026-12-10: Gigya rewrites its required-field text in a form on each blur and
// change (carrefour.es). Message text and decoration inside a form must not
// invalidate a prepared fill; structure and naming changes still must.
const loginForm = '<form id="login"><h2>Sign in</h2>'
  + '<label for="user">Username</label><input id="user" name="username" type="text" autocomplete="username">'
  + '<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">'
  + '<input type="submit" value="Sign in"></form>';

async function noisePage(html = loginForm): Promise<Page> {
  return fixture('F01', 'labeled', html);
}
async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(120);
  await expect.poll(async () => (await inspect(page)).pending).toBe(false);
}

test('lifecycle mutation-noise: error text added, removed and re-added in a form span keeps the revision', async () => {
  const page = await noisePage(loginForm.replace('<input type="submit"', '<span id="err" class="error"></span><input type="submit"'));
  try {
    const before = await inspect(page);
    await page.evaluate(() => {
      const err = document.getElementById('err')!;
      err.textContent = 'Este campo es obligatorio';
      err.textContent = '';
      err.textContent = 'Este campo es obligatorio';
    });
    await settle(page);
    const after = await inspect(page);
    expect(after.revision).toBe(before.revision);
    expect(after.invalidations).toBe(before.invalidations);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: text toggled in a span named by aria-describedby keeps the revision', async () => {
  const page = await noisePage(loginForm.replace('<label for="user">Username</label>', '<label for="user">Username</label><span id="help">Enter your e-mail</span>').replace('autocomplete="username"', 'autocomplete="username" aria-describedby="help"'));
  try {
    const before = await inspect(page);
    await page.evaluate(() => { const help = document.getElementById('help')!; help.firstChild!.textContent = 'Enter another value'; });
    await settle(page);
    const after = await inspect(page);
    expect(after.revision).toBe(before.revision);
    expect(after.invalidations).toBe(before.invalidations);
    expect(after.fields.find((field) => field.id === 'user')?.handle).toBe(before.fields.find((field) => field.id === 'user')?.handle);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: characterData change in a form message keeps the revision', async () => {
  const page = await noisePage(loginForm.replace('<input type="submit"', '<span id="msg">Loading</span><input type="submit"'));
  try {
    const before = await inspect(page);
    await page.evaluate(() => { document.getElementById('msg')!.firstChild!.textContent = 'Loading, please wait'; });
    await settle(page);
    const after = await inspect(page);
    expect(after.revision).toBe(before.revision);
    expect(after.invalidations).toBe(before.invalidations);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: id and aria-describedby on a message span, and aria-describedby on the input, keep the revision', async () => {
  const page = await noisePage(loginForm.replace('<input type="submit"', '<span id="hint">Help</span><input type="submit"'));
  try {
    const before = await inspect(page);
    await page.evaluate(() => {
      const hint = document.getElementById('hint')!;
      hint.id = 'hint-renamed';
      hint.setAttribute('aria-describedby', 'user');
      document.getElementById('user')!.setAttribute('aria-describedby', 'hint-renamed');
    });
    await settle(page);
    const after = await inspect(page);
    expect(after.revision).toBe(before.revision);
    expect(after.invalidations).toBe(before.invalidations);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: a new button in the form still invalidates', async () => {
  const page = await noisePage(loginForm);
  try {
    const before = await inspect(page);
    await page.evaluate(() => { const button = document.createElement('button'); button.id = 'extra'; button.type = 'button'; button.textContent = 'More'; document.getElementById('login')!.append(button); });
    await settle(page);
    expect((await inspect(page)).revision).toBeGreaterThan(before.revision);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: a wrapper div that holds a button still invalidates', async () => {
  const page = await noisePage(loginForm);
  try {
    const before = await inspect(page);
    // The wrapper is not itself in the structure set; only its content is.
    await page.evaluate(() => { const wrapper = document.createElement('div'); wrapper.innerHTML = '<button id="wrapped" type="button">More</button>'; document.getElementById('login')!.prepend(wrapper); });
    await settle(page);
    expect((await inspect(page)).revision).toBeGreaterThan(before.revision);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: an added element with a shadow root and none in the light DOM still invalidates', async () => {
  const page = await noisePage(loginForm);
  try {
    const before = await inspect(page);
    // The shadow root holds no field, so only the shadowRoot check makes this structural.
    await page.evaluate(() => { const host = document.createElement('div'); host.id = 'shadow-host'; host.attachShadow({ mode: 'open' }).innerHTML = '<span>inside</span>'; document.getElementById('login')!.append(host); });
    await settle(page);
    expect((await inspect(page)).revision).toBeGreaterThan(before.revision);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: an added heading in the form still invalidates', async () => {
  const page = await noisePage(loginForm);
  try {
    const before = await inspect(page);
    await page.evaluate(() => { const heading = document.createElement('h3'); heading.textContent = 'Other sign-in'; document.getElementById('login')!.prepend(heading); });
    await settle(page);
    expect((await inspect(page)).revision).toBeGreaterThan(before.revision);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: an added iframe in the form still invalidates', async () => {
  const page = await noisePage(loginForm);
  try {
    const before = await inspect(page);
    await page.evaluate(() => { const frame = document.createElement('iframe'); frame.id = 'captcha-frame'; document.getElementById('login')!.append(frame); });
    await settle(page);
    expect((await inspect(page)).revision).toBeGreaterThan(before.revision);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: a hidden toggle on a message span keeps the revision', async () => {
  const page = await noisePage(loginForm.replace('<input type="submit"', '<span id="msg">Loading</span><input type="submit"'));
  try {
    const before = await inspect(page);
    await page.evaluate(() => { document.getElementById('msg')!.hidden = true; });
    await settle(page);
    const after = await inspect(page);
    expect(after.revision).toBe(before.revision);
    expect(after.invalidations).toBe(before.invalidations);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: a label text change still invalidates', async () => {
  const page = await noisePage(loginForm);
  try {
    const before = await inspect(page);
    await page.evaluate(() => { document.querySelector('label[for=password]')!.textContent = 'One-time code'; });
    await settle(page);
    expect((await inspect(page)).revision).toBeGreaterThan(before.revision);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: text change in a span named by aria-labelledby still invalidates', async () => {
  const page = await noisePage(loginForm.replace('<label for="user">Username</label>', '<span id="label">Username</span>').replace('autocomplete="username"', 'autocomplete="username" aria-labelledby="label"'));
  try {
    const before = await inspect(page);
    await page.evaluate(() => { document.getElementById('label')!.firstChild!.textContent = 'Account name'; });
    await settle(page);
    expect((await inspect(page)).revision).toBeGreaterThan(before.revision);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: removing a target still invalidates', async () => {
  const page = await noisePage(loginForm);
  try {
    const before = await inspect(page);
    await page.evaluate(() => { document.getElementById('password')!.remove(); });
    await settle(page);
    expect((await inspect(page)).revision).toBeGreaterThan(before.revision);
  } finally { await page.close(); }
});

test('lifecycle mutation-noise: a type change on the password field still invalidates', async () => {
  const page = await noisePage(loginForm);
  try {
    const before = await inspect(page);
    await page.evaluate(() => { (document.getElementById('password') as HTMLInputElement).type = 'hidden'; });
    await settle(page);
    expect((await inspect(page)).revision).toBeGreaterThan(before.revision);
  } finally { await page.close(); }
});
