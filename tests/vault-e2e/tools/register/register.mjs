// register.mjs: drives the official Bitwarden web vault (served by
// Vaultwarden) over raw Chrome DevTools Protocol using Node's built-in
// WebSocket. No browser-automation library is used.
//
//   create      make the throwaway account, log in, and add one login item
//               with two URIs, a text custom field and a favorite star.
//               Report whether the item carries an item key.
//   check-edit  log in with a new browser, open the item, and prove that it
//               decrypts with the new password and keeps URIs, the custom
//               field, the favorite flag and the item key.
//   check-trash log in and prove the item is in the trash.
//
// The Chromium is PASSSMAN_CHROMIUM_EXECUTABLE. Output is one JSON line on
// stdout; diagnostics go to stderr. No secret is printed.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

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

const exe = process.env.PASSSMAN_CHROMIUM_EXECUTABLE;
const mode = process.argv[2] || '';

function log(...a) { console.error('[register]', ...a); }
function out(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// every browser this process starts, so a failed step or a signal never
// leaves Chromium or a profile behind.
const liveLaunches = new Set();
function cleanupLaunches() {
  for (const entry of liveLaunches) {
    try { entry.proc.kill('SIGKILL'); } catch { /* ignore */ }
    try { fs.rmSync(entry.profile, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  liveLaunches.clear();
}
process.on('exit', cleanupLaunches);
process.on('SIGINT', () => { cleanupLaunches(); process.exit(130); });
process.on('SIGTERM', () => { cleanupLaunches(); process.exit(143); });

// ---- Minimal CDP connection -------------------------------------------------
class Connection {
  constructor(ws) { this.ws = ws; this.id = 1; this.pending = new Map(); this.handlers = []; ws.addEventListener('message', (e) => this.onMessage(e.data)); }
  static async connect(url) {
    const ws = new WebSocket(url);
    const conn = new Connection(ws);
    await new Promise((res, rej) => { ws.addEventListener('open', () => res(), { once: true }); ws.addEventListener('error', () => rej(new Error('CDP connect failed')), { once: true }); });
    return conn;
  }
  onMessage(data) {
    let msg; try { msg = JSON.parse(typeof data === 'string' ? data : String(data)); } catch { return; }
    if (typeof msg.id === 'number') { const p = this.pending.get(msg.id); if (p) { this.pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); } return; }
    if (msg.method) for (const h of this.handlers) if (h.method === msg.method && (h.sessionId === undefined || h.sessionId === msg.sessionId)) h.fn(msg.params, msg.sessionId);
  }
  send(method, params = {}, sessionId) {
    const id = this.id++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); const p = { id, method, params }; if (sessionId) p.sessionId = sessionId; this.ws.send(JSON.stringify(p)); });
  }
  on(method, fn, sessionId) { const h = { method, fn, sessionId }; this.handlers.push(h); return () => { const i = this.handlers.indexOf(h); if (i >= 0) this.handlers.splice(i, 1); }; }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

const RESOLVE = `(function(){
  function nameOf(el){var a=el.getAttribute&&el.getAttribute('aria-label');if(a)return a.trim();
    var lb=el.getAttribute&&el.getAttribute('aria-labelledby');if(lb){var j=lb.split(/\\s+/).map(function(id){var n=document.getElementById(id);return n?n.textContent:'';}).join(' ').trim();if(j)return j;}
    return (el.textContent||'').trim();}
  function roleOf(el){var r=el.getAttribute&&el.getAttribute('role');if(r)return r;var t=el.tagName?el.tagName.toLowerCase():'';
    if(t==='button')return 'button';if(t==='a'&&el.hasAttribute('href'))return 'link';if(t==='option')return 'option';
    if(t==='textarea')return 'textbox';if(t==='input'){var ty=(el.type||'').toLowerCase();if(ty==='submit'||ty==='button')return 'button';if(ty==='checkbox')return 'checkbox';return 'textbox';}return '';}
  return function(steps,index){
    var pool=[document];
    for(var s=0;s<steps.length;s++){var step=steps[s];var next=[];
      for(var p=0;p<pool.length;p++){var root=pool[p];var cand;
        if(step.kind==='css'){var scope=(root===document)?document:root;cand=Array.prototype.slice.call(scope.querySelectorAll(step.selector));}
        else if(step.kind==='testid'){var scope2=(root===document)?document:root;cand=Array.prototype.slice.call(scope2.querySelectorAll('[data-testid="'+step.id+'"]'));}
        else if(step.kind==='text'){var scope3=(root===document)?document:root;cand=Array.prototype.slice.call(scope3.querySelectorAll('button,a')).concat(Array.prototype.slice.call(scope3.querySelectorAll('[role="button"],[role="link"]'))).filter(function(el){var t=(el.textContent||'').trim();if(step.regex){return new RegExp(step.name,step.flags||'').test(t);}return t===step.name;});}
        else{cand=Array.prototype.slice.call((root===document?document:root).querySelectorAll('*')).filter(function(el){return roleOf(el)===step.role;});
          if(step.name!==undefined){cand=cand.filter(function(el){var n=nameOf(el);if(step.regex){return new RegExp(step.name,step.flags||'').test(n);}return n===step.name;});}}
        next=next.concat(cand);}
      pool=next;}
    var seen=[],o=[];pool.forEach(function(el){if(seen.indexOf(el)<0){seen.push(el);o.push(el);}});
    if(index!==null&&index!==undefined)return [o[index]].filter(Boolean);return o;};
})()`;

class Page {
  constructor(conn, targetId, sessionId) {
    this.conn = conn; this.targetId = targetId; this.s = sessionId; this.closed = false;
    this.syncBodies = []; this.cipherBodies = [];
    conn.on('Network.responseReceived', (p) => this.onResponse(p), sessionId);
    conn.on('Network.loadingFinished', (p) => this.onFinished(p), sessionId);
    conn.on('Runtime.exceptionThrown', (p) => { log('pageerror', p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'exception'); }, sessionId);
  }
  send(method, params = {}) { return this.conn.send(method, params, this.s); }
  async setup() {
    for (const method of ['Page.enable', 'Runtime.enable', 'Network.enable']) await this.send(method).catch(() => {});
    await this.send('Security.setIgnoreCertificateErrors', { ignore: true }).catch(() => {});
    await this.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 1100, deviceScaleFactor: 1, mobile: false }).catch(() => {});
  }
  onResponse(p) {
    const url = p.response?.url || '';
    if (/\/api\/sync/.test(url)) this.pendingSync = p.requestId;
    if (/\/api\/ciphers/.test(url) && p.response?.status < 400) this.pendingCipher = p.requestId;
  }
  async onFinished(p) {
    if (p.requestId === this.pendingSync) {
      this.pendingSync = null;
      try { const body = await this.send('Network.getResponseBody', { requestId: p.requestId }); this.syncBodies.push(JSON.parse(body.body)); } catch { /* ignore */ }
    }
    if (p.requestId === this.pendingCipher) {
      this.pendingCipher = null;
      try { const body = await this.send('Network.getResponseBody', { requestId: p.requestId }); this.cipherBodies.push(JSON.parse(body.body)); } catch { /* ignore */ }
    }
  }
  lastSync() { return this.syncBodies.length ? this.syncBodies[this.syncBodies.length - 1] : null; }
  async evaluate(expression, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'evaluation failed');
    return r.result?.value;
  }
  async waitForLoad() {
    await new Promise((resolve, reject) => {
      let done = false;
      const off = this.conn.on('Page.loadEventFired', () => { if (done) return; done = true; off(); resolve(); }, this.s);
      setTimeout(async () => { if (done) return; done = true; off(); try { if (await this.evaluate('document.readyState') === 'complete') resolve(); else reject(new Error('load timeout')); } catch (e) { reject(e); } }, 60000);
    });
  }
  async gotoConsumeIdle(url) {
    await this.send('Page.enable');
    const load = this.waitForLoad();
    await this.send('Page.navigate', { url });
    await load;
    await sleep(300);
  }
  locator(selector) { return new Locator(this, [{ kind: 'css', selector }]); }
  getByTestId(id) { return new Locator(this, [{ kind: 'testid', id }]); }
  getByRole(role, options = {}) { const step = { kind: 'role', role }; if (options.name instanceof RegExp) { step.name = options.name.source; step.regex = true; step.flags = options.name.flags; } else if (typeof options.name === 'string') step.name = options.name; return new Locator(this, [step]); }
  getByText(text) { const step = { kind: 'text' }; if (text instanceof RegExp) { step.name = text.source; step.regex = true; step.flags = text.flags; } else { step.name = String(text); } return new Locator(this, [step]); }
  async waitForTimeout(ms) { await sleep(ms); }
  close() { return this.conn.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {}); }
}

class Locator {
  constructor(page, steps, index = null) { this.page = page; this.steps = steps; this.index = index; }
  nth(i) { return new Locator(this.page, this.steps, i); }
  first() { return this.nth(0); }
  _expr(body) { const idx = this.index === null ? 'null' : String(this.index); return `(function(){var resolve=${RESOLVE};var els=resolve(${JSON.stringify(this.steps)},${idx});var el=els[0];${body}})()`; }
  async count() { return this.page.evaluate(`(function(){var resolve=${RESOLVE};return resolve(${JSON.stringify(this.steps)},null).length;})()`); }
  async waitFor() {
    const start = Date.now();
    while (Date.now() - start < 30000) { if (await this.count() > 0) return; await sleep(100); }
    let where = '';
    try { where = await this.page.evaluate('location.href.split("?")[0]'); } catch { /* ignore */ }
    throw new Error('element did not appear: ' + JSON.stringify(this.steps) + ' at ' + where);
  }
  async visible() {
    const start = Date.now();
    while (Date.now() - start < 30000) {
      const rect = await this.page.evaluate(this._expr('if(!el)return null;var r=el.getBoundingClientRect();return {w:r.width,h:r.height};'));
      if (rect && rect.w > 0 && rect.h > 0) return rect;
      await sleep(100);
    }
    throw new Error('element not visible');
  }
  async click() {
    await this.waitFor();
    // Actionability contract: wait for a visible and enabled match (Bitwarden
    // disables forms until async validation finishes). Native submit buttons
    // get a real mouse click so the browser form submission runs; other
    // controls get a direct click so off-screen or covered sidebar/menu items
    // still fire their handler.
    let action = null;
    const start = Date.now();
    while (Date.now() - start < 30000) {
      action = await this.page.evaluate(`(function(){var resolve=${RESOLVE};var els=resolve(${JSON.stringify(this.steps)},${this.index === null ? 'null' : String(this.index)});for(var i=0;i<els.length;i++){var el=els[i];if(el.disabled===true)continue;el.scrollIntoView({block:"center"});var r=el.getBoundingClientRect();if(r.width<=0||r.height<=0)continue;var submit=el.tagName==='BUTTON'&&String(el.type||'').toLowerCase()==='submit'&&!!el.form;if(submit){return {submit:true,x:r.x,y:r.y,w:r.width,h:r.height};}el.click();return {submit:false};}return null;})()`);
      if (action) break;
      await sleep(100);
    }
    if (!action) throw new Error('click target not actionable: ' + JSON.stringify(this.steps));
    if (action.submit) {
      const x = action.x + action.w / 2, y = action.y + action.h / 2;
      await this.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await this.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await this.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    }
  }
  async fill(value) {
    await this.waitFor();
    const payload = JSON.stringify(value);
    await this.page.evaluate(this._expr(`if(!el)throw new Error('fill target missing');var proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;var setter=Object.getOwnPropertyDescriptor(proto,'value').set;setter.call(el,${payload});el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));el.focus();`));
  }
  async inputValue() { return this.page.evaluate(this._expr('return el?el.value:undefined;')); }
  async isChecked() { return this.page.evaluate(this._expr('return !!el&&!!el.checked;')); }
  async uncheck() { if (await this.isChecked()) await this.click(); }
  async evaluateAll(fn) { return this.page.evaluate(`(function(){var resolve=${RESOLVE};var els=resolve(${JSON.stringify(this.steps)},null);return (${fn.toString()})(els);})()`); }
}

async function launch() {
  if (!exe) throw new Error('PASSSMAN_CHROMIUM_EXECUTABLE is not set');
  // the profile lives under T so stop.sh and this process both own it.
  const profilesDir = path.join(T, 'tmp');
  await fs.promises.mkdir(profilesDir, { recursive: true });
  const profile = await fs.promises.mkdtemp(path.join(profilesDir, 'vault-e2e-'));
  let proc = null;
  const entry = { proc: null, profile };
  try {
    proc = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--disable-component-extensions-with-background-pages'], { stdio: ['ignore', 'ignore', 'pipe'] });
    entry.proc = proc;
    liveLaunches.add(entry);
    let stderr = ''; proc.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-4000); });
    const portFile = path.join(profile, 'DevToolsActivePort');
    let content = null;
    for (let i = 0; i < 600; i += 1) { if (proc.exitCode !== null) break; try { content = fs.readFileSync(portFile, 'utf8'); if (content.trim()) break; } catch { /* retry */ } await sleep(50); }
    if (!content || !content.trim()) throw new Error('Chromium did not expose a DevTools port: ' + stderr);
    const [port, wsPath] = content.split('\n');
    const conn = await Connection.connect(`ws://127.0.0.1:${port}${wsPath}`);
    const target = await conn.send('Target.createTarget', { url: 'about:blank' });
    const attached = await conn.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    const page = new Page(conn, target.targetId, attached.sessionId);
    await page.setup();
    const close = async () => {
      try { await conn.send('Browser.close'); } catch { /* ignore */ }
      await sleep(300);
      if (proc.exitCode === null) { try { proc.kill('SIGKILL'); } catch { /* ignore */ } }
      conn.close();
      liveLaunches.delete(entry);
      for (let i = 0; i < 20; i += 1) { try { await fs.promises.rm(profile, { recursive: true, force: true }); break; } catch { await sleep(100); } }
    };
    return { page, close };
  } catch (error) {
    if (proc) { try { proc.kill('SIGKILL'); } catch { /* ignore */ } }
    liveLaunches.delete(entry);
    try { await fs.promises.rm(profile, { recursive: true, force: true }); } catch { /* ignore */ }
    throw error;
  }
}

async function clickAny(page, re) {
  for (const loc of [page.getByRole('button', { name: re }), page.getByRole('link', { name: re }), page.getByText(re)]) {
    if (await loc.count()) { await loc.first().click(); return true; }
  }
  return false;
}

async function skipExtension(page) {
  // The web vault shows onboarding (extension setup / tour) before the vault.
  // Dismiss whatever is offered until the vault item controls appear, polling
  // because the post-registration route can take a while to render.
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (await page.locator('#newItemDropdown').count()) return;
    if (await clickAny(page, /^skip$/i)) { await page.waitForTimeout(800); continue; }
    if (await clickAny(page, /skip to web app/i)) { await page.waitForTimeout(1200); continue; }
    if (await clickAny(page, /add it later/i)) { await page.waitForTimeout(1200); continue; }
    // The onboarding can cover the "Add it later" control, so if we are still
    // on the setup page with nothing clickable, go straight to the vault.
    if (await page.evaluate('location.href.indexOf("setup-extension") >= 0')) {
      await page.evaluate('location.hash = "#/vault"');
      await page.waitForTimeout(1500);
      continue;
    }
    await page.waitForTimeout(300);
  }
}

async function register(page) {
  await page.gotoConsumeIdle(webUrl);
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
  await page.gotoConsumeIdle(webUrl);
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
  // After the first sign-in the web vault shows a "You're in! Welcome to
  // Bitwarden" tour that renders a backdrop over the vault. Dismiss it.
  const dismissWelcome = async () => {
    for (let i = 0; i < 20; i += 1) {
      const closed = await page.evaluate('(function(){var p=[].filter.call(document.querySelectorAll(".cdk-overlay-pane"),function(x){return (x.innerText||"").indexOf("Welcome to Bitwarden")>=0;});if(!p.length)return true;var b=[].filter.call(p[0].querySelectorAll("button"),function(x){return (x.textContent||"").trim().toLowerCase()==="skip";});if(b[0])b[0].click();return false;})()');
      if (closed) return;
      await page.waitForTimeout(600);
    }
  };
  const waitForLoginMenu = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await page.getByRole('menuitem', { name: /^Login$/ }).count()) return true;
      await page.waitForTimeout(200);
    }
    return false;
  };
  await dismissWelcome();
  await page.locator('#newItemDropdown').click();
  // The Add menu opens lazily. If a stray overlay covered the mouse click,
  // close the welcome tour and fire the handler directly on the element.
  let opened = await waitForLoginMenu(4000);
  if (!opened) {
    await dismissWelcome();
    await page.locator('#newItemDropdown').evaluateAll((els) => { if (els[0]) els[0].click(); });
    opened = await waitForLoginMenu(8000);
  }
  if (!opened) throw new Error('the Add menu did not open');
  await page.getByRole('menuitem', { name: /^Login$/ }).first().click();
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
  // Confirm the custom field with the dialog's "Add" button, not the header
  // Add button (which carries aria-label "Add" and would close the form).
  await page.evaluate('(function(){function nm(b){return (b.getAttribute("aria-label")||b.textContent||"").trim().toLowerCase();}var bs=[].slice.call(document.querySelectorAll("button"));var pick=null;for(var i=0;i<bs.length;i++){var b=bs[i];if(b.id==="newItemDropdown")continue;if(nm(b)!=="add")continue;if(b.offsetParent===null||b.disabled)continue;pick=b;}if(pick)pick.click();})()');
  await page.waitForTimeout(800);
  await page.locator('input[formcontrolname="value"]').fill(CUSTOM_VALUE);
  const before = page.cipherBodies.length;
  await page.getByRole('button', { name: /^save$/i }).click();
  const started = Date.now();
  while (page.cipherBodies.length <= before && Date.now() - started < 30000) await page.waitForTimeout(200);
  if (page.cipherBodies.length <= before) throw new Error('the saved cipher response did not arrive');
  return page.cipherBodies[page.cipherBodies.length - 1];
}

function findCipher(sync, id) {
  if (!sync || !Array.isArray(sync.ciphers)) return null;
  return sync.ciphers.find((c) => c.id === id) || null;
}

async function cmdCreate() {
  const { page, close } = await launch();
  try {
    await register(page);
    const saved = await createItem(page);
    const itemKey = typeof saved.key === 'string' && saved.key.length > 0;
    const result = { itemName: ITEM_NAME, itemId: saved.id, itemKey, itemKeyLength: itemKey ? saved.key.length : 0 };
    fs.writeFileSync(resultFile, JSON.stringify(result) + '\n', { mode: 0o600 });
    out({ ok: true, ...result });
    return 0;
  } finally { await close(); }
}

async function openItem(page) {
  const row = page.getByRole('button', { name: ITEM_NAME });
  await row.first().click();
  await page.waitForTimeout(2500);
}

async function cmdCheckEdit() {
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  const newPassword = fs.readFileSync(path.join(T, 'tmp', 'web-newpass'), 'utf8').trim();
  const { page, close } = await launch();
  try {
    await login(page);
    await page.waitForTimeout(1500);
    const cipher = findCipher(page.lastSync(), result.itemId);
    await openItem(page);
    const username = await page.locator('input#userName').inputValue();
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
  } finally { await close(); }
}

async function cmdCheckTrash() {
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  const { page, close } = await launch();
  try {
    await login(page);
    await page.waitForTimeout(1500);
    const cipher = findCipher(page.lastSync(), result.itemId);
    await page.getByRole('button', { name: /filter: trash/i }).click();
    await page.waitForTimeout(2000);
    const row = page.getByRole('button', { name: ITEM_NAME });
    const inTrashView = (await row.count()) > 0;
    const deletedDate = !!(cipher && cipher.deletedDate);
    const check = { ok: inTrashView && deletedDate, inTrashView, deletedDate };
    if (!check.ok) log('check-trash failed', JSON.stringify(check));
    out(check);
    return check.ok ? 0 : 1;
  } finally { await close(); }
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
