import { test, expect, chromium, type Browser, type Page } from '../cdp/harness.js';
import { build } from 'esbuild';
import { startFixtureServer } from '../fixture-server.js';

// Real-DOM proof of the Ask Jev payload builder and of the rules that Jev roles
// become. Fixtures are modelled on a live simulation on seven real sites. They use
// made-up text only. Nothing here calls Jev or the host.
let browser: Browser;
let server: Awaited<ReturnType<typeof startFixtureServer>>;
let fixtureScript: string;

test.beforeAll(async () => {
  const bundle = await build({
    bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'JevFixture',
    stdin: { resolveDir: process.cwd(), loader: 'ts', contents: `
      import { collectDocument, assignFields } from './src/detector/index.ts';
      import { DocumentLifecycle } from './src/chrome/index.ts';
      import { buildJevPayload } from './src/jev/payload.ts';
      import { buildJevRules, persistable, isJevRule } from './src/jev/roles.ts';
      import { applyRuleToAssessment, resolveRule } from './src/rules/index.ts';
      let groups = [];
      const lifecycle = new DocumentLifecycle({ document, onChange: snapshot => { groups = collectDocument(document, snapshot); }, onInvalidate: () => { groups = []; } });
      lifecycle.start();
      let payload = null;
      function identity() { return { documentId:'fixture', registeredNonce:'fixture-nonce', navigationEpoch:1, topOrigin:location.origin, frameOrigin:location.origin, privateContext:false }; }
      export function load(html, path) {
        document.body.innerHTML = html;
        if (path) history.replaceState(null, '', path);
        lifecycle.retry();
        payload = buildJevPayload(document);
        return payload ? { form: payload.form, count: payload.elements.size } : null;
      }
      export function elementId(index) { return payload.elements.get(index)?.id ?? null; }
      export function apply(username, password, path) {
        const snapshot = lifecycle.flush();
        const raw = collectDocument(document, snapshot);
        const observe = element => raw.flatMap(g => g.fields).find(f => f.handle === snapshot.handleFor(element));
        const pathname = path ?? location.pathname;
        const built = buildJevRules({ document, topOrigin: location.origin, frameOrigin: location.origin, pathname, now: 100,
          observe, username: username ? payload.elements.get(username) : null, password: password ? payload.elements.get(password) : null });
        const context = () => ({ document, identity: identity(), pathname, now: 200, observe,
          group: field => raw.find(g => g.groupHandle === field.groupHandle), shadowRoot: host => host.shadowRoot });
        const states = built.map(rule => { const r = resolveRule(rule.definition, context()); return { id: rule.definition.id, role: rule.role, state: r.state, same: r.state === 'targeted' && r.element === rule.element, reason: r.reason ?? null, persistable: persistable(rule.definition), jev: isJevRule(rule.definition), selector: rule.definition.selector, path: rule.definition.rule.pathPrefix ?? null }; });
        const accepted = built.filter(rule => { const r = resolveRule(rule.definition, context()); return r.state === 'targeted' && r.element === rule.element; });
        let projected = raw;
        for (const rule of accepted) projected = projected.map(g => applyRuleToAssessment(g, rule.definition, context()));
        const fields = new Map(projected.flatMap(g => g.fields).map(f => [f.handle, f]));
        const mapped = collectDocument(document, { ...snapshot, mapField: f => fields.get(f.handle) ?? f });
        const group = mapped.find(g => g.fields.length) ?? null;
        return { states, flow: group?.selectedFlow ?? null,
          identifier: !!group?.fields.some(f => f.semanticRole === 'username' || f.semanticRole === 'email-identifier'),
          before: raw[0]?.selectedFlow ?? null,
          assignment: group ? assignFields(group, 'login').assignments.map(a => ({ role: a.role, id: lifecycle.resolve(a.handle)?.id })) : [] };
      }
    ` },
  });
  fixtureScript = bundle.outputFiles[0]!.text;
  server = await startFixtureServer();
  try {
    const executablePath = process.env.PASSSMAN_CHROMIUM_EXECUTABLE;
    browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: 'chromium' }) });
  } catch (error) { await server.close(); throw error; }
});
test.afterAll(async () => { try { await browser?.close(); } finally { await server?.close(); } });

async function fixture(): Promise<Page> {
  const page = await browser.newPage();
  await page.goto(`${server.origin}/?id=F01&variant=labeled`);
  await page.addScriptTag({ content: fixtureScript });
  return page;
}

declare global {
  interface Window {
    JevFixture: {
      load(html: string, path?: string): { form: { title: string; submit: string; inputs: { index: number; tag: string; type: string; name: string; id: string; autocomplete: string; placeholder: string; ariaLabel: string; label: string; inContainer: boolean; flags: string[] }[] }; count: number } | null;
      elementId(index: number): string | null;
      apply(username: number | null, password: number | null, path?: string): { states: { id: string; role: string; state: string; same: boolean; reason: string | null; persistable: boolean; jev: boolean; selector: string; path: string | null }[]; flow: string | null; identifier: boolean; before: string | null; assignment: { role: string; id: string | null }[] };
    };
  }
}

// ---- Fixtures modelled on the simulation. All text is made up.
/** A gov-portal style form: a label that holds a link, an icon-only button, a real submit button. */
const esia = `<main><h1>Portal</h1><form id="auth"><h2>Вход</h2>
  <label for="u">Телефон / Email / СНИЛС</label><input id="u" name="login_field" type="text" autocomplete="off" placeholder="+7">
  <label for="p">Пароль <a href="#">Восстановить пароль</a></label><input id="p" type="password" name="pwd_field" value="">
  <button type="button" id="eye"><svg width="8" height="8"></svg></button>
  <button type="submit" id="go"><span>Войти</span></button><a href="#">Войти через госуслуги</a></form></main>`;
/** A telecom style form: the submit is a button with no type, and a role=button sits beside it. */
const pepephone = `<div id="area"><form><h2>Acceso clientes</h2>
  <div><span>Teléfono o email</span><input id="u" name="user" type="text"></div>
  <div><span>Contraseña</span><input id="p" name="pass" type="password"></div>
  <div role="button" id="join">Crear cuenta</div><button id="go">Entrar</button></form></div>`;
/** A utility portal: a header search box next to the login form. */
const aigues = `<header><form role="search" action="/s"><input id="q" type="search" name="q" placeholder="Buscar"><button type="submit">Buscar</button></form></header>
  <section id="client"><form id="login"><h3>Área privada</h3><label for="u">Usuario o NIF</label><input id="u" name="nif" type="text">
  <label for="p">Contraseña</label><input id="p" name="clave" type="password"><input type="submit" value="Acceder"></form></section>`;
/** A shop: a newsletter box in the footer, and a login block with no form that uses a role=button. */
const elnaturalista = `<div id="login-block"><h4>Mi cuenta</h4><span>Tu email</span><input id="u" name="email" type="email">
  <span>Clave</span><input id="p" name="password" type="password"><div role="button" id="enter">Entrar</div></div>
  <footer><form id="news"><input id="n" name="newsletter" type="email" placeholder="Tu email"><button type="submit">Suscribirse</button></form></footer>`;

test('jev payload: label text skips links, submit skips icon-only buttons', async () => {
  const page = await fixture();
  try {
    const result = await page.evaluate((html) => window.JevFixture.load(html), esia);
    expect(result!.form.title).toBe('Вход');
    expect(result!.form.submit).toBe('Войти');
    expect(result!.form.inputs).toHaveLength(2);
    const [user, password] = result!.form.inputs;
    expect(user).toMatchObject({ index: 1, tag: 'input', type: 'text', name: 'login_field', id: 'u', autocomplete: 'off', placeholder: '+7', label: 'Телефон / Email / СНИЛС', inContainer: true, flags: [] });
    expect(password).toMatchObject({ index: 2, type: 'password', label: 'Пароль', inContainer: true });
  } finally { await page.close(); }
});

test('jev payload: submit text is type=submit first, then a button with no type, then role=button', async () => {
  const page = await fixture();
  try {
    expect((await page.evaluate((html) => window.JevFixture.load(html), pepephone))!.form.submit).toBe('Entrar');
    // No button at all: the role=button text is used.
    const onlyRole = pepephone.replace('<button id="go">Entrar</button>', '');
    expect((await page.evaluate((html) => window.JevFixture.load(html), onlyRole))!.form.submit).toBe('Crear cuenta');
    // A type=submit wins over a button with no type.
    const both = pepephone.replace('<button id="go">Entrar</button>', '<button id="go">Entrar</button><button type="submit">Continuar</button>');
    expect((await page.evaluate((html) => window.JevFixture.load(html), both))!.form.submit).toBe('Continuar');
    // The label is the short text before the field. It is not taken from a heading or a link.
    const headingLabel = '<form><h3>Identificación</h3><input id="u" name="a"><a href="#">Ayuda</a><input id="p" type="password"><button type="submit">Ir</button></form>';
    const labels = (await page.evaluate((html) => window.JevFixture.load(html), headingLabel))!.form.inputs.map((input) => input.label);
    expect(labels).toEqual(['', '']);
  } finally { await page.close(); }
});

test('jev payload: the container of the password drops the header search box', async () => {
  const page = await fixture();
  try {
    const result = await page.evaluate((html) => window.JevFixture.load(html), aigues);
    expect(result!.form.inputs.map((input) => input.name)).toEqual(['nif', 'clave']);
    expect(result!.form.submit).toBe('Acceder');
    expect(result!.form.title).toBe('Área privada');
    expect(result!.form.inputs.map((input) => input.label)).toEqual(['Usuario o NIF', 'Contraseña']);
    // Without a submit control with text the whole frame is sent and the search box is flagged.
    const bare = aigues.replace('<input type="submit" value="Acceder">', '<input type="submit" value=""><button type="button"><svg width="4" height="4"></svg></button>').replace('<button type="submit">Buscar</button>', '');
    const whole = await page.evaluate((html) => window.JevFixture.load(html), bare);
    expect(whole!.form.submit).toBe('');
    expect(whole!.form.title).toBe('');
    expect(whole!.form.inputs.map((input) => input.name)).toEqual(['q', 'nif', 'clave']);
    expect(whole!.form.inputs[0]).toMatchObject({ type: 'search', flags: ['search'] });
    expect(whole!.form.inputs.map((input) => input.inContainer)).toEqual([false, true, true]);
  } finally { await page.close(); }
});

test('jev payload: a newsletter box beside a login block is left out', async () => {
  const page = await fixture();
  try {
    const result = await page.evaluate((html) => window.JevFixture.load(html), elnaturalista);
    expect(result!.form.submit).toBe('Entrar');
    expect(result!.form.inputs.map((input) => input.name)).toEqual(['email', 'password']);
    expect(result!.form.inputs.map((input) => input.label)).toEqual(['Tu email', 'Clave']);
  } finally { await page.close(); }
});

test('jev payload: at most 32 inputs, only visible editable text-like inputs', async () => {
  const page = await fixture();
  try {
    const many = `<form>${Array.from({ length: 40 }, (_, n) => `<input name="f${n}" type="text">`).join('')}<button type="submit">Send</button></form>`;
    const capped = await page.evaluate((html) => window.JevFixture.load(html), many);
    expect(capped!.form.inputs).toHaveLength(32);
    expect(capped!.form.inputs.at(-1)!.name).toBe('f31');
    expect(capped!.form.inputs.map((input) => input.index)).toEqual(Array.from({ length: 32 }, (_, n) => n + 1));
    const mixed = `<form><input name="shown" type="text"><input name="hid" type="hidden"><input name="off" type="text" disabled><input name="ro" type="text" readonly>
      <input name="gone" type="text" style="display:none"><input name="box" type="checkbox"><input name="radio" type="radio"><input name="file" type="file">
      <input name="range" type="range"><input name="date" type="date"><input name="pw" type="password"><button type="submit">Go</button></form>`;
    const result = await page.evaluate((html) => window.JevFixture.load(html), mixed);
    expect(result!.form.inputs.map((input) => input.name)).toEqual(['shown', 'pw']);
    expect(await page.evaluate(() => window.JevFixture.load('<p>No inputs</p>'))).toBeNull();
  } finally { await page.close(); }
});

test('jev payload: no value, no address and no site name', async () => {
  const page = await fixture();
  try {
    const html = esia.replace('type="text" autocomplete="off"', 'type="text" value="typed-secret-ABC123" autocomplete="off"').replace('name="pwd_field" value=""', 'name="pwd_field" value="hunter2-DEF456"');
    await page.evaluate((markup) => {
      window.JevFixture.load(markup);
      (document.getElementById('u') as HTMLInputElement).value = 'later-typed-GHI789';
    }, html);
    const result = await page.evaluate((markup) => window.JevFixture.load(markup), html);
    const text = JSON.stringify(result!.form);
    for (const forbidden of ['typed-secret-ABC123', 'hunter2-DEF456', 'later-typed-GHI789', '127.0.0.1', 'http://', 'F01', 'labeled', await page.title()]) {
      if (forbidden) expect(text).not.toContain(forbidden);
    }
    expect(Object.keys(result!.form).sort()).toEqual(['inputs', 'submit', 'title']);
    expect(Object.keys(result!.form.inputs[0]!).sort()).toEqual(['ariaLabel', 'autocomplete', 'flags', 'id', 'inContainer', 'index', 'label', 'name', 'placeholder', 'tag', 'type']);
  } finally { await page.close(); }
});

test('jev payload: search and captcha inputs carry flags', async () => {
  const page = await fixture();
  try {
    const html = `<form><input id="q" name="q" type="text"><input id="c" name="captcha_code" type="text"><div class="g-recaptcha-box"><input id="r" name="code" type="text"></div>
      <input id="u" name="who" type="text"><input id="p" type="password"><button type="submit">Go</button></form>`;
    const flags = (await page.evaluate((markup) => window.JevFixture.load(markup), html))!.form.inputs.map((input) => input.flags);
    expect(flags).toEqual([['search'], ['captcha'], ['captcha'], [], []]);
  } finally { await page.close(); }
});

test('jev roles become mapping rules: login with an identifier, scoped to the page path', async () => {
  const page = await fixture();
  try {
    // An opaque form that the heuristics read as no login at all.
    const opaque = `<form id="gate"><h2>Acceso</h2><label>Código de cliente<input id="u" name="cc" type="text"></label>
      <label>Clave<input id="p" name="kk" type="text"></label><button type="submit">Entrar</button></form>`;
    const loaded = await page.evaluate((html) => window.JevFixture.load(html, '/login'), opaque);
    expect(loaded!.count).toBe(2);
    // The password pick must be type=password for the broker; here the page lets the rule path be tested with a text field too.
    const result = await page.evaluate(() => window.JevFixture.apply(1, 2, '/login'));
    expect(result.states.map((state) => [state.role, state.state, state.same, state.jev])).toEqual([['username', 'targeted', true, true], ['current-password', 'targeted', true, true]]);
    expect(result.states.every((state) => state.persistable && state.path === '/login')).toBe(true);
    expect(new Set(result.states.map((state) => state.id)).size).toBe(2);
    expect(result.states.every((state) => state.id.startsWith('jev-') && state.id.length <= 96)).toBe(true);
    expect(result.before).not.toBe('login');
    expect(result.flow).toBe('login');
    expect(result.identifier).toBe(true);
    expect(result.assignment).toEqual([{ role: 'username', id: 'u' }, { role: 'current-password', id: 'p' }]);
    // The same answer again gives the same IDs, so a saved rule is replaced and not repeated.
    const again = await page.evaluate(() => window.JevFixture.apply(1, 2, '/login'));
    expect(again.states.map((state) => state.id)).toEqual(result.states.map((state) => state.id));
    // At the site root a rule is not stored: it would apply to every page of the site.
    const root = await page.evaluate(() => window.JevFixture.apply(1, 2, '/'));
    expect(root.states.map((state) => state.persistable)).toEqual([false, false]);
  } finally { await page.close(); }
});

test('jev roles: a search box never becomes a username, and a selector must be unique', async () => {
  const page = await fixture();
  try {
    await page.evaluate((html) => window.JevFixture.load(html, '/login'), aigues.replace('<button type="submit">Buscar</button>', '').replace('<input type="submit" value="Acceder">', '<input type="submit" value=""><button type="button"><svg width="4" height="4"></svg></button>'));
    // The search box is input 1 in the whole-frame payload.
    const wrong = await page.evaluate(() => window.JevFixture.apply(1, 3, '/login'));
    const search = wrong.states.find((state) => state.role === 'username');
    expect(search === undefined || search.state === 'blocked').toBe(true);
    // Inputs with no id and no name still get a unique structural selector.
    const bare = '<form><div><input type="text"></div><div><input type="password"></div><button type="submit">Ok</button></form>';
    await page.evaluate((html) => window.JevFixture.load(html, '/in'), bare);
    const result = await page.evaluate(() => window.JevFixture.apply(1, 2, '/in'));
    expect(result.states.map((state) => [state.state, state.same])).toEqual([['targeted', true], ['targeted', true]]);
    expect(result.states.every((state) => state.selector.length <= 256)).toBe(true);
  } finally { await page.close(); }
});
