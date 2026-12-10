// A small browser-test facade over raw CDP. The names and call shapes
// mirror what the ported browser specs use, but every operation is implemented
// with Node 24's built-in WebSocket plus CDP commands. No automation library.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as nt from 'node:test';
import { Connection } from './cdp.js';
import { RESOLVE_SRC, type LocatorStep } from './query.js';

/** The directory that holds package.json / packaging/manifest.json, found by
 * walking up from this module, so paths never depend on the process cwd. */
function findExtensionRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(path.join(dir, 'packaging', 'manifest.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`could not locate the extension root from ${import.meta.url}`);
    dir = parent;
  }
}

const EXTENSION_ROOT = findExtensionRoot();
const TMP_ROOT = path.join(EXTENSION_ROOT, 'tmp');
const PROFILE_ROOT = path.join(TMP_ROOT, 'cdp-profiles');
const ATTACHMENTS_ROOT = path.join(TMP_ROOT, 'cdp-attachments');

/** Every Chromium the harness started, so a fatal signal never leaves one. */
const runningChromiums = new Set<ChildProcess>();
function killRunningChromiums(): void {
  for (const proc of runningChromiums) { try { proc.kill('SIGKILL'); } catch { /* ignore */ } }
  runningChromiums.clear();
}
process.once('exit', killRunningChromiums);
process.once('SIGINT', () => { killRunningChromiums(); process.exit(130); });
process.once('SIGTERM', () => { killRunningChromiums(); process.exit(143); });

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** True when a CDP error means the session/target is gone, which is the only
 * case where a lost input reply is expected rather than a real failure. */
function isTargetDestroyed(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /(target|session).*(destroyed|closed|detached|not found)|No target with given id|Session with given id not found|Inspected target navigated or closed|Cannot find context with specified id/i.test(message);
}

function chromiumExecutable(): string {
  const executable = process.env.PASSSMAN_CHROMIUM_EXECUTABLE;
  if (!executable) throw new Error('PASSSMAN_CHROMIUM_EXECUTABLE is required: set it to a Chromium executable path.');
  if (!existsSync(executable)) throw new Error(`PASSSMAN_CHROMIUM_EXECUTABLE does not exist: ${executable}`);
  return executable;
}

interface LaunchOptions {
  headless?: boolean;
  executablePath?: string;
  args?: string[];
  env?: Record<string, string>;
  ignoreDefaultArgs?: string[];
  channel?: string;
  viewport?: unknown;
}

interface Attached {
  sessionId: string;
  session: CDPSession;
  infoAtAttach: { type: string; url: string };
}

/** Thin wrapper around a flat CDP session. */
export class CDPSession {
  constructor(private readonly connection: Connection, private readonly sessionId: string) {}
  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return this.connection.send(method, params, this.sessionId);
  }
  on(method: string, handler: (params: Record<string, unknown>) => void): () => void {
    return this.connection.onSessionEvent(this.sessionId, method, handler);
  }
}

interface EventWait<T> { resolve: (value: T) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> }

export class Keyboard {
  constructor(private readonly page: Page) {}
  async press(key: string): Promise<void> {
    await this.page.dispatchKey(key);
  }
  async type(text: string): Promise<void> {
    await this.page.session.send('Input.insertText', { text });
  }
}

export class Locator {
  readonly page: Page;
  readonly steps: LocatorStep[];
  readonly hasText: string | null;
  readonly index: number | null;

  constructor(page: Page, steps: LocatorStep[], hasText: string | null = null, index: number | null = null) {
    this.page = page;
    this.steps = steps;
    this.hasText = hasText;
    this.index = index;
  }

  private clone(changes: Partial<{ steps: LocatorStep[]; hasText: string | null; index: number | null }>): Locator {
    return new Locator(this.page, changes.steps ?? this.steps, changes.hasText ?? this.hasText, changes.index ?? this.index);
  }

  locator(selector: string, options?: { hasText?: string }): Locator {
    // A chained locator starts a new match context: the parent's index and
    // hasText applied to the parent element, not the child.
    return new Locator(this.page, [...this.steps, { kind: 'css', selector }], options?.hasText ?? null, null);
  }

  getByRole(role: string, options?: { name?: string; exact?: boolean }): Locator {
    const step: LocatorStep = { kind: 'role', role };
    if (options?.name !== undefined) step.name = options.name;
    if (options?.exact !== undefined) step.exact = options.exact;
    return new Locator(this.page, [...this.steps, step], null, null);
  }

  first(): Locator { return this.clone({ index: 0 }); }
  nth(n: number): Locator { return this.clone({ index: n }); }

  private stepsJson(): string { return JSON.stringify(this.steps); }
  private hasTextJson(): string { return JSON.stringify(this.hasText); }

  async count(): Promise<number> {
    const expr = `(function(){var resolve=${RESOLVE_SRC};return resolve(${this.stepsJson()},${this.hasTextJson()},null).length;})()`;
    return (await this.page.evaluateExpression(expr)) as number;
  }

  private elementExpr(body: string): string {
    const index = this.index === null ? 'null' : String(this.index);
    // A single-element locator is strict: more than one match is an error, the
    // same rule a locator action or element assertion uses.
    const strict = this.index === null ? "if(els.length>1)throw new Error('strict mode violation: locator matched '+els.length+' elements');" : '';
    return `(function(){var resolve=${RESOLVE_SRC};var els=resolve(${this.stepsJson()},${this.hasTextJson()},${index});${strict}var el=els[0];${body}})()`;
  }

  async evaluate(fn: (element: Element, arg?: unknown) => unknown, arg?: unknown): Promise<unknown> {
    const argJson = arg === undefined ? '' : `,${JSON.stringify(arg)}`;
    const body = `if(!el)throw new Error('locator matched no element');return (${fn.toString()})(el${argJson});`;
    return this.page.evaluateExpression(this.elementExpr(body), true);
  }

  async evaluateAll(fn: (elements: Element[]) => unknown): Promise<unknown> {
    const expr = `(function(){var resolve=${RESOLVE_SRC};var els=resolve(${this.stepsJson()},${this.hasTextJson()},null);return (${fn.toString()})(els);})()`;
    return this.page.evaluateExpression(expr, true);
  }

  async value(): Promise<unknown> {
    return this.page.evaluateExpression(this.elementExpr('if(!el)throw new Error("locator matched no element");return el.value;'));
  }

  async attr(name: string): Promise<unknown> {
    return this.page.evaluateExpression(this.elementExpr(`if(!el)throw new Error("locator matched no element");return el.getAttribute(${JSON.stringify(name)});`));
  }

  async text(): Promise<string> {
    const value = await this.page.evaluateExpression(this.elementExpr("if(!el)throw new Error('locator matched no element');return el.textContent || '';"));
    return String(value ?? '');
  }

  async className(): Promise<string> {
    const value = await this.page.evaluateExpression(this.elementExpr('if(!el)throw new Error("locator matched no element");return el.className || "";'));
    return String(value ?? '');
  }

  async isVisible(): Promise<boolean> {
    return (await this.page.evaluateExpression(this.elementExpr('if(!el)return false;var r=el.getBoundingClientRect();var s=getComputedStyle(el);return r.width>0&&r.height>0&&s.visibility!=="hidden"&&s.display!=="none";'))) as boolean;
  }

  async isFocused(): Promise<boolean> {
    return (await this.page.evaluateExpression(this.elementExpr('if(!el)throw new Error("locator matched no element");return document.activeElement===el;'))) as boolean;
  }

  private async rect(): Promise<{ x: number; y: number; width: number; height: number } | null> {
    const expr = this.elementExpr('if(!el)return null;if(el.scrollIntoView)el.scrollIntoView({block:"center",inline:"center"});var r=el.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};');
    return (await this.page.evaluateExpression(expr)) as { x: number; y: number; width: number; height: number } | null;
  }

  async click(): Promise<void> {
    const started = Date.now();
    let box = await this.rect();
    while ((!box || box.width === 0 || box.height === 0) && Date.now() - started < 5000) {
      await sleep(50);
      box = await this.rect();
    }
    if (!box || box.width === 0 || box.height === 0) throw new Error('click target is not visible');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await this.page.sendInput('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.page.sendInput('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await this.page.sendInput('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }

  async fill(value: string): Promise<void> {
    await this.waitAttached();
    await this.page.evaluateExpression(this.elementExpr('if(!el)throw new Error("fill target missing");el.focus();if(typeof el.select==="function")el.select();else if("value" in el)el.value="";'));
    await this.page.sendInput('Input.insertText', { text: value });
  }

  async focus(): Promise<void> {
    await this.waitAttached();
    await this.page.evaluateExpression(this.elementExpr('if(!el)throw new Error("focus target missing");el.focus();'));
  }

  private async waitAttached(): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < 5000) {
      if (await this.count() > 0) {
        const present = await this.page.evaluateExpression(this.elementExpr('return !!el;'));
        if (present) return;
      }
      await sleep(50);
    }
  }

  async press(key: string): Promise<void> {
    await this.focus();
    await this.page.dispatchKey(key);
  }
}

export class Page {
  readonly context: BrowserContext;
  readonly targetId: string;
  readonly sessionId: string;
  readonly session: CDPSession;
  readonly keyboard: Keyboard;
  private closed = false;
  private currentUrl = 'about:blank';
  private readonly closeWaiters: EventWait<void>[] = [];
  private readonly errorHandlers: ((error: { message: string }) => void)[] = [];

  constructor(context: BrowserContext, targetId: string, sessionId: string, session: CDPSession) {
    this.context = context;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.session = session;
    this.keyboard = new Keyboard(this);
    session.on('Page.frameNavigated', (params) => {
      const frame = params.frame as { url?: string; parentId?: string } | undefined;
      if (frame && !frame.parentId && frame.url) this.currentUrl = frame.url;
    });
    session.on('Runtime.exceptionThrown', (params) => {
      const details = params.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
      const message = details?.exception?.description ?? details?.text ?? 'page exception';
      for (const handler of this.errorHandlers) handler({ message });
    });
  }

  locator(selector: string, options?: { hasText?: string }): Locator {
    return new Locator(this, [{ kind: 'css', selector }], options?.hasText ?? null);
  }

  getByRole(role: string, options?: { name?: string; exact?: boolean }): Locator {
    return new Locator(this, []).getByRole(role, options);
  }

  on(event: 'pageerror', handler: (error: { message: string }) => void): void {
    if (event === 'pageerror') this.errorHandlers.push(handler);
  }

  async evaluateExpression(expression: string, awaitPromise = true): Promise<unknown> {
    const result = await this.session.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture: true });
    const payload = result as { result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (payload.exceptionDetails) {
      const text = payload.exceptionDetails.exception?.description ?? payload.exceptionDetails.text ?? 'evaluation failed';
      throw new Error(text);
    }
    return payload.result?.value;
  }

  async evaluate<T = unknown>(fn: (...args: never[]) => T | Promise<T>, arg?: unknown): Promise<T> {
    const argExpr = arg === undefined ? '' : JSON.stringify(arg);
    const expression = `(${fn.toString()})(${argExpr})`;
    return (await this.evaluateExpression(expression, true)) as T;
  }

  async addScriptTag(options: { content: string }): Promise<void> {
    const content = JSON.stringify(options.content);
    const expression = `new Promise(function(resolve){var s=document.createElement('script');s.textContent=${content};document.head.appendChild(s);setTimeout(resolve,0);})`;
    await this.evaluateExpression(expression, true);
  }

  async setContent(html: string): Promise<void> {
    const payload = JSON.stringify(html);
    const expression = `new Promise(function(resolve){document.open();document.write(${payload});document.close();setTimeout(resolve,0);})`;
    await this.evaluateExpression(expression, true);
  }

  private waitForLoad(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let done = false;
      const off = this.session.on('Page.loadEventFired', () => {
        if (done) return;
        done = true;
        off();
        clearTimeout(timer);
        resolve();
      });
      const timer = setTimeout(async () => {
        if (done) return;
        done = true;
        off();
        try {
          const state = await this.evaluateExpression('document.readyState');
          if (state === 'complete') resolve();
          else reject(new Error('navigation did not reach load'));
        } catch (error) { reject(error instanceof Error ? error : new Error(String(error))); }
      }, 15000);
    });
  }

  async goto(url: string): Promise<void> {
    await this.session.send('Page.enable');
    const loaded = this.waitForLoad();
    const result = (await this.session.send('Page.navigate', { url })) as { errorText?: string };
    if (result.errorText) throw new Error(`navigation failed: ${result.errorText}`);
    this.currentUrl = url;
    await loaded;
  }

  async reload(): Promise<void> {
    const loaded = this.waitForLoad();
    await this.session.send('Page.reload', {});
    await loaded;
  }

  async goBack(options?: { waitUntil?: string }): Promise<void> {
    const history = (await this.session.send('Page.getNavigationHistory')) as { currentIndex: number; entries: { id: number; url: string }[] };
    if (history.currentIndex <= 0) return;
    const target = history.entries[history.currentIndex - 1];
    if (!target) return;
    if (options?.waitUntil === 'commit') {
      await this.session.send('Page.navigateToHistoryEntry', { entryId: target.id });
      await sleep(300);
      this.currentUrl = target.url;
      return;
    }
    const loaded = this.waitForLoad();
    await this.session.send('Page.navigateToHistoryEntry', { entryId: target.id });
    this.currentUrl = target.url;
    await loaded;
  }

  async bringToFront(): Promise<void> {
    await this.context.connection.send('Target.activateTarget', { targetId: this.targetId });
  }

  async title(): Promise<string> {
    return String((await this.evaluateExpression('document.title')) ?? '');
  }

  url(): string { return this.currentUrl; }
  setCurrentUrl(value: string): void { if (value) this.currentUrl = value; }

  async waitForTimeout(ms: number): Promise<void> { await sleep(ms); }

  isClosed(): boolean { return this.closed; }

  async close(): Promise<void> {
    if (this.closed) return;
    try { await this.context.connection.send('Target.closeTarget', { targetId: this.targetId }); } catch { /* already gone */ }
    this.markClosed();
  }

  waitForEvent(event: 'close', options?: { timeout?: number }): Promise<void> {
    if (event !== 'close') return Promise.reject(new Error(`unsupported page event ${event}`));
    if (this.closed) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const waiter: EventWait<void> = { resolve, reject };
      if (options?.timeout !== undefined) {
        waiter.timer = setTimeout(() => {
          const index = this.closeWaiters.indexOf(waiter);
          if (index >= 0) this.closeWaiters.splice(index, 1);
          reject(new Error('timed out waiting for the page to close'));
        }, options.timeout);
      }
      this.closeWaiters.push(waiter);
    });
  }

  markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.closeWaiters.splice(0)) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  async dispatchKey(key: string): Promise<void> {
    const map: Record<string, { code: string; vk: number; text?: string }> = {
      ArrowDown: { code: 'ArrowDown', vk: 40 }, ArrowUp: { code: 'ArrowUp', vk: 38 },
      Home: { code: 'Home', vk: 36 }, End: { code: 'End', vk: 35 },
      Enter: { code: 'Enter', vk: 13, text: '\r' }, Escape: { code: 'Escape', vk: 27 },
      Tab: { code: 'Tab', vk: 9, text: '\t' },
    };
    const info = map[key];
    if (info) {
      const down: Record<string, unknown> = { type: info.text ? 'keyDown' : 'rawKeyDown', key, code: info.code, windowsVirtualKeyCode: info.vk, nativeVirtualKeyCode: info.vk };
      if (info.text) down.text = info.text;
      await this.sendInput('Input.dispatchKeyEvent', down);
      await this.sendInput('Input.dispatchKeyEvent', { type: 'keyUp', key, code: info.code, windowsVirtualKeyCode: info.vk, nativeVirtualKeyCode: info.vk });
      return;
    }
    await this.sendInput('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key, unmodifiedText: key });
    await this.sendInput('Input.dispatchKeyEvent', { type: 'keyUp', key });
  }

  /** Dispatch an input event. A key press can close the popup target before
   * CDP answers, in which case the reply is lost; that is the only error a
   * destroyed target may swallow. Any other error or a timeout fails. */
  async sendInput(method: string, params: Record<string, unknown>): Promise<void> {
    const GRACE_MS = 2000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const send = this.session.send(method, params);
    // Swallow a late rejection once the race has settled.
    send.catch(() => undefined);
    try {
      await Promise.race([
        send,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`input command timed out after ${GRACE_MS}ms: ${method}`)), GRACE_MS);
        }),
      ]);
    } catch (error) {
      if (this.isClosed() || isTargetDestroyed(error)) return;
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export class Worker {
  readonly context: BrowserContext;
  readonly targetId: string;
  readonly sessionId: string;
  readonly session: CDPSession;
  private readonly targetUrl: string;
  manifestName: string | null = null;
  constructor(context: BrowserContext, targetId: string, sessionId: string, session: CDPSession, url: string) {
    this.context = context;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.session = session;
    this.targetUrl = url;
  }
  url(): string { return this.targetUrl; }
  async probeManifestName(): Promise<string | null> {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        const name = await this.evaluate(() => (chrome.runtime.getManifest() as { name: string }).name);
        if (typeof name === 'string') { this.manifestName = name; return name; }
      } catch { /* the worker may not have installed its extension API yet */ }
      await sleep(100);
    }
    this.manifestName = null;
    return null;
  }
  async evaluate<T = unknown>(fn: (...args: never[]) => T | Promise<T>, arg?: unknown): Promise<T> {
    const argExpr = arg === undefined ? '' : JSON.stringify(arg);
    const expression = `(${fn.toString()})(${argExpr})`;
    const result = await this.session.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    const payload = result as { result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (payload.exceptionDetails) throw new Error(payload.exceptionDetails.exception?.description ?? payload.exceptionDetails.text ?? 'worker evaluation failed');
    return payload.result?.value as T;
  }
}

export class Browser {
  constructor(private readonly context: BrowserContext) {}
  newPage(): Promise<Page> { return this.context.newPage(); }
  newBrowserCDPSession(): { send: (method: string, params?: Record<string, unknown>) => Promise<any> } {
    return { send: (method: string, params: Record<string, unknown> = {}) => this.context.connection.send(method, params) };
  }
  async version(): Promise<string> {
    const result = (await this.context.connection.send('Browser.getVersion')) as { product?: string };
    return result.product ?? 'unknown';
  }
  close(): Promise<void> { return this.context.close(); }
}

export class BrowserContext {
  readonly connection: Connection;
  private readonly process: ChildProcess;
  private readonly profileDir: string;
  private readonly ownsProfile: boolean;
  private readonly expectedExtensionName: string | null;
  private readonly viewport: { width: number; height: number } | null;
  private readonly attachments = new Map<string, Promise<Attached>>();
  private readonly pages = new Map<string, Page>();
  private readonly workers: Worker[] = [];
  private readonly pageWaiters: EventWait<Page>[] = [];
  private readonly workerWaiters: EventWait<Worker>[] = [];
  private browserWrapper: Browser | null = null;
  private closed = false;

  constructor(connection: Connection, proc: ChildProcess, profileDir: string, ownsProfile: boolean, expectedExtensionName: string | null, viewport: { width: number; height: number } | null) {
    this.connection = connection;
    this.process = proc;
    this.profileDir = profileDir;
    this.ownsProfile = ownsProfile;
    this.expectedExtensionName = expectedExtensionName;
    this.viewport = viewport;
    connection.on('Target.targetCreated', (params) => { void this.onTargetCreated(params); });
    connection.on('Target.targetInfoChanged', (params) => { void this.onTargetChanged(params); });
    connection.on('Target.targetDestroyed', (params) => { this.onTargetDestroyed(String(params.targetId)); });
  }

  browser(): Browser {
    if (!this.browserWrapper) this.browserWrapper = new Browser(this);
    return this.browserWrapper;
  }

  private async onTargetCreated(params: Record<string, unknown>): Promise<void> {
    const info = params.targetInfo as { targetId: string; type: string; url: string } | undefined;
    if (!info) return;
    await this.handleTarget(info);
  }

  // An action popup can first appear as an "other" target and only later
  // change to type "page"; handle the transition so the real toolbar popup is
  // discovered the same way a page target would be.
  private async onTargetChanged(params: Record<string, unknown>): Promise<void> {
    const info = params.targetInfo as { targetId: string; type: string; url: string } | undefined;
    if (!info || info.type !== 'page') return;
    const existing = this.pages.get(info.targetId);
    if (existing) { existing.setCurrentUrl(info.url); return; }
    await this.handleTarget(info);
  }

  private async handleTarget(info: { targetId: string; type: string; url: string }): Promise<void> {
    if (info.type === 'page') {
      if (this.pages.has(info.targetId)) return;
      try {
        const attached = await this.attach(info.targetId);
        const page = this.pageFor(info.targetId, attached);
        page.setCurrentUrl(info.url);
        if (info.url.startsWith('chrome-extension://')) {
          for (const waiter of this.pageWaiters.splice(0)) { if (waiter.timer) clearTimeout(waiter.timer); waiter.resolve(page); }
        }
      } catch { /* target may have vanished before attach */ }
    } else if (info.type === 'service_worker' || info.type === 'worker' || info.type === 'shared_worker') {
      try {
        const attached = await this.attach(info.targetId);
        const worker = this.workerFor(info.targetId, attached, info.url);
        if (info.type === 'service_worker') await worker.probeManifestName();
        if (this.workerMatches(worker)) {
          for (const waiter of this.workerWaiters.splice(0)) { if (waiter.timer) clearTimeout(waiter.timer); waiter.resolve(worker); }
        }
      } catch { /* ignore vanished workers */ }
    }
  }

  private workerMatches(worker: Worker): boolean {
    if (this.expectedExtensionName === null) return true;
    return worker.manifestName === this.expectedExtensionName;
  }

  private onTargetDestroyed(targetId: string): void {
    const page = this.pages.get(targetId);
    if (page) { page.markClosed(); this.pages.delete(targetId); }
    const workerIndex = this.workers.findIndex((worker) => worker.targetId === targetId);
    if (workerIndex >= 0) this.workers.splice(workerIndex, 1);
    this.attachments.delete(targetId);
  }

  private attach(targetId: string): Promise<Attached> {
    const existing = this.attachments.get(targetId);
    if (existing) return existing;
    const promise = (async (): Promise<Attached> => {
      const result = (await this.connection.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
      const session = new CDPSession(this.connection, result.sessionId);
      let type = 'page';
      let url = 'about:blank';
      try {
        const target = (await this.connection.send('Target.getTargetInfo', { targetId })) as { targetInfo?: { type: string; url: string } };
        if (target.targetInfo) { type = target.targetInfo.type; url = target.targetInfo.url; }
      } catch { /* ignore */ }
      if (type === 'page') {
        try { await session.send('Page.enable'); } catch { /* ignore */ }
        try { await session.send('Runtime.enable'); } catch { /* ignore */ }
        if (this.viewport) {
          try { await session.send('Emulation.setDeviceMetricsOverride', { width: this.viewport.width, height: this.viewport.height, deviceScaleFactor: 1, mobile: false }); } catch { /* ignore */ }
        }
      } else {
        try { await session.send('Runtime.enable'); } catch { /* ignore */ }
      }
      return { sessionId: result.sessionId, session, infoAtAttach: { type, url } };
    })();
    this.attachments.set(targetId, promise);
    return promise;
  }

  private pageFor(targetId: string, attached: Attached): Page {
    const existing = this.pages.get(targetId);
    if (existing) return existing;
    const page = new Page(this, targetId, attached.sessionId, attached.session);
    this.pages.set(targetId, page);
    return page;
  }

  private workerFor(targetId: string, attached: Attached, url: string): Worker {
    const existing = this.workers.find((worker) => worker.targetId === targetId);
    if (existing) return existing;
    const worker = new Worker(this, targetId, attached.sessionId, attached.session, url);
    this.workers.push(worker);
    return worker;
  }

  async newPage(): Promise<Page> {
    const result = (await this.connection.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const attached = await this.attach(result.targetId);
    const page = this.pageFor(result.targetId, attached);
    return page;
  }

  serviceWorkers(): Worker[] { return this.workers.filter((worker) => this.workerMatches(worker)); }

  waitForEvent(event: 'serviceworker', options?: { timeout?: number }): Promise<Worker>;
  waitForEvent(event: 'page', options?: { timeout?: number }): Promise<Page>;
  async waitForEvent(event: 'serviceworker' | 'page', options?: { timeout?: number }): Promise<Worker | Page> {
    const timeout = options?.timeout ?? 30000;
    if (event === 'serviceworker') {
      const existing = this.serviceWorkers();
      if (existing.length > 0) return existing[0]!;
      await this.refreshTargets();
      const refreshed = this.serviceWorkers();
      if (refreshed.length > 0) return refreshed[0]!;
      return this.waitForWorker(timeout);
    }
    return new Promise<Page>((resolve, reject) => {
      const waiter: EventWait<Page> = { resolve, reject };
      waiter.timer = setTimeout(() => {
        const index = this.pageWaiters.indexOf(waiter);
        if (index >= 0) this.pageWaiters.splice(index, 1);
        reject(new Error('timed out waiting for a new page'));
      }, timeout);
      this.pageWaiters.push(waiter);
    });
  }

  private waitForWorker(timeout: number): Promise<Worker> {
    return new Promise<Worker>((resolve, reject) => {
      const waiter: EventWait<Worker> = { resolve, reject };
      waiter.timer = setTimeout(() => {
        const index = this.workerWaiters.indexOf(waiter);
        if (index >= 0) this.workerWaiters.splice(index, 1);
        reject(new Error('timed out waiting for the service worker'));
      }, timeout);
      this.workerWaiters.push(waiter);
    });
  }

  async refreshTargets(): Promise<void> {
    const result = (await this.connection.send('Target.getTargets')) as { targetInfos?: { targetId: string; type: string; url: string }[] };
    for (const info of result.targetInfos ?? []) {
      if (info.type === 'service_worker' || info.type === 'worker' || info.type === 'shared_worker') {
        if (this.workers.some((worker) => worker.targetId === info.targetId)) continue;
        try {
          const attached = await this.attach(info.targetId);
          const worker = this.workerFor(info.targetId, attached, info.url);
          if (info.type === 'service_worker') await worker.probeManifestName();
          if (this.workerMatches(worker)) {
            for (const waiter of this.workerWaiters.splice(0)) { if (waiter.timer) clearTimeout(waiter.timer); waiter.resolve(worker); }
          }
        } catch { /* ignore */ }
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try { await this.connection.send('Browser.close'); } catch { /* ignore */ }
    await this.stopProcess();
    this.connection.close();
    if (this.ownsProfile) await removeProfile(this.profileDir);
  }

  private async stopProcess(): Promise<void> {
    const proc = this.process;
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => proc.once('exit', () => resolve()));
    await Promise.race([exited, sleep(5000)]);
    if (proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      await Promise.race([exited, sleep(2000)]);
    }
  }
}

async function spawnChromium(profileDir: string, options: LaunchOptions): Promise<BrowserContext> {
  await mkdir(PROFILE_ROOT, { recursive: true });
  await mkdir(profileDir, { recursive: true });
  const executable = options.executablePath ?? process.env.PASSSMAN_CHROMIUM_EXECUTABLE ?? chromiumExecutable();
  const headless = options.headless ?? (process.env.PASSSMAN_HEADED !== '1');
  const expectedExtensionName = await extensionNameOf(options.args ?? []);
  const viewport = options.viewport === null ? null
    : (typeof options.viewport === 'object' && options.viewport !== null && 'width' in options.viewport && 'height' in options.viewport)
      ? { width: Number((options.viewport as { width: number }).width), height: Number((options.viewport as { height: number }).height) }
      : { width: 1280, height: 720 };
  const args = [
    ...(headless ? ['--headless=new'] : []),
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    // Keep Chromium's built-in component extensions (for example the Hangouts
    // worker) from starting, so the only extension service worker is the one
    // the test loads.
    '--disable-component-extensions-with-background-pages',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    ...(options.args ?? []),
  ];
  const env: Record<string, string> = { ...(options.env ?? Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))) };
  const proc = spawn(executable, args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
  runningChromiums.add(proc);
  proc.once('exit', () => runningChromiums.delete(proc));
  let stderr = '';
  proc.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8000); });
  try {
    const portFile = path.join(profileDir, 'DevToolsActivePort');
    let content: string | null = null;
    for (let attempt = 0; attempt < 600; attempt += 1) {
      if (proc.exitCode !== null) break;
      if (existsSync(portFile)) {
        try { content = await readFile(portFile, 'utf8'); if (content.trim()) break; } catch { /* retry */ }
      }
      await sleep(50);
    }
    if (!content || !content.trim()) throw new Error(`Chromium did not expose a DevTools port. stderr:\n${stderr}`);
    const [port, wsPath] = content.split('\n');
    const url = `ws://127.0.0.1:${port}${wsPath ?? ''}`;
    const connection = await Connection.connect(url);
    const context = new BrowserContext(connection, proc, profileDir, true, expectedExtensionName, viewport);
    // Register event handlers first, then ask for discovery, so existing targets
    // are reported to a fully wired context.
    await connection.send('Target.setDiscoverTargets', { discover: true });
    return context;
  } catch (error) {
    // Anything after spawn that fails must not leak a browser or a profile.
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    runningChromiums.delete(proc);
    await removeProfile(profileDir);
    throw error;
  }
}

/** Read the loaded extension's manifest name so the context can tell its own
 * service worker apart from Chromium's built-in component extension workers. */
async function extensionNameOf(args: string[]): Promise<string | null> {
  const flag = args.find((arg) => arg.startsWith('--load-extension='));
  if (!flag) return null;
  const firstPath = flag.slice('--load-extension='.length).split(',')[0];
  if (!firstPath) return null;
  try {
    const raw = await readFile(path.join(firstPath, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(raw) as { name?: string };
    return typeof manifest.name === 'string' ? manifest.name : null;
  } catch { return null; }
}

/** Refuse to delete anything whose real path escapes <extension>/tmp/. */
async function assertInsideTmp(dir: string): Promise<void> {
  let real: string;
  try { real = await realpath(dir); } catch { real = path.resolve(dir); }
  const rel = path.relative(TMP_ROOT, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`refusing to delete a user-data-dir outside ${TMP_ROOT}: ${real}`);
  }
}

/** Remove a Chromium profile, retrying because the browser writes cache files
 * for a moment after it closes. */
async function removeProfile(dir: string): Promise<void> {
  await assertInsideTmp(dir);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { await rm(dir, { recursive: true, force: true }); return; } catch { await sleep(100); }
  }
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

export const chromium = {
  async launch(options: LaunchOptions = {}): Promise<Browser> {
    const profileDir = await mkdtemp(path.join(await ensureProfileRoot(), 'launch-'));
    try {
      const context = await spawnChromium(profileDir, options);
      return context.browser();
    } catch (error) {
      // A failed launch must not leave a launch-* directory behind.
      await removeProfile(profileDir);
      throw error;
    }
  },
  async launchPersistentContext(userDataDir: string, options: LaunchOptions = {}): Promise<BrowserContext> {
    return spawnChromium(path.resolve(userDataDir), options);
  },
};

async function ensureProfileRoot(): Promise<string> {
  await mkdir(PROFILE_ROOT, { recursive: true });
  return PROFILE_ROOT;
}

// ---- Assertions -----------------------------------------------------------

interface PollOptions { timeout?: number }

function deepEqual(actual: unknown, expected: unknown): boolean {
  if (isAsymmetric(expected)) return matchesAsymmetric(actual, expected);
  if (Object.is(actual, expected)) return true;
  if (typeof actual !== typeof expected) return false;
  if (actual === null || expected === null) return false;
  if (typeof actual !== 'object') return false;
  if (Array.isArray(actual) || Array.isArray(expected)) {
    if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length !== expected.length) return false;
    return actual.every((value, index) => deepEqual(value, expected[index]));
  }
  const a = actual as Record<string, unknown>;
  const e = expected as Record<string, unknown>;
  const aKeys = Object.keys(a);
  const eKeys = Object.keys(e);
  if (aKeys.length !== eKeys.length) return false;
  return eKeys.every((key) => deepEqual(a[key], e[key]));
}

interface Asymmetric { __asym: 'objectContaining'; sample: Record<string, unknown> }
function isAsymmetric(value: unknown): value is Asymmetric {
  return typeof value === 'object' && value !== null && '__asym' in value;
}
function matchesAsymmetric(actual: unknown, expected: Asymmetric): boolean {
  if (expected.__asym === 'objectContaining') {
    if (typeof actual !== 'object' || actual === null) return false;
    const target = actual as Record<string, unknown>;
    return Object.entries(expected.sample).every(([key, value]) => deepEqual(target[key], value));
  }
  return false;
}

function subsetMatch(actual: unknown, expected: unknown): boolean {
  if (isAsymmetric(expected)) return matchesAsymmetric(actual, expected);
  if (expected === null || typeof expected !== 'object') return Object.is(actual, expected);
  if (typeof actual !== 'object' || actual === null) return false;
  if (Array.isArray(expected)) {
    // Jest toMatchObject semantics: arrays must have the same length.
    if (!Array.isArray(actual) || actual.length !== expected.length) return false;
    return expected.every((value, index) => subsetMatch(actual[index], value));
  }
  const a = actual as Record<string, unknown>;
  const e = expected as Record<string, unknown>;
  return Object.entries(e).every(([key, value]) => subsetMatch(a[key], value));
}

function describe(value: unknown): string {
  try { return JSON.stringify(value); } catch { return String(value); }
}

function fail(message: string): never { throw new Error(message); }

interface ValueAssertions {
  readonly not: ValueAssertions;
  toBe(expected: unknown): void;
  toEqual(expected: unknown): void;
  toMatchObject(expected: unknown): void;
  toContain(expected: unknown): void;
  toHaveLength(expected: number): void;
  toBeGreaterThan(expected: number): void;
  toBeLessThanOrEqual(expected: number): void;
  toMatch(expected: RegExp | string): void;
  toBeNull(): void;
  toBeDefined(): void;
  toBeTruthy(): void;
}

function valueAssert(actual: unknown, negate: boolean): ValueAssertions {
  const decide = (condition: boolean, message: string): void => {
    const ok = condition !== negate;
    if (!ok) fail(negate ? `negated assertion failed: ${message}` : `assertion failed: ${message}`);
  };
  const object: ValueAssertions = {
    get not() { return valueAssert(actual, !negate); },
    toBe(expected) { decide(Object.is(actual, expected), `expected ${describe(actual)} to be ${describe(expected)}`); },
    toEqual(expected) { decide(deepEqual(actual, expected), `expected ${describe(actual)} to equal ${describe(expected)}`); },
    toMatchObject(expected) { decide(subsetMatch(actual, expected), `expected ${describe(actual)} to match ${describe(expected)}`); },
    toContain(expected) {
      const condition = typeof actual === 'string' ? actual.includes(String(expected)) : Array.isArray(actual) ? actual.some((item) => deepEqual(item, expected)) : false;
      decide(condition, `expected ${describe(actual)} to contain ${describe(expected)}`);
    },
    toHaveLength(expected) { decide(Array.isArray(actual) && actual.length === expected, `expected length ${expected}, got ${Array.isArray(actual) ? actual.length : 'non-array'}`); },
    toBeGreaterThan(expected) { decide(typeof actual === 'number' && actual > expected, `expected ${describe(actual)} > ${expected}`); },
    toBeLessThanOrEqual(expected) { decide(typeof actual === 'number' && actual <= expected, `expected ${describe(actual)} <= ${expected}`); },
    toMatch(expected) { const condition = typeof expected === 'string' ? String(actual).includes(expected) : expected.test(String(actual)); decide(condition, `expected ${describe(actual)} to match ${String(expected)}`); },
    toBeNull() { decide(actual === null, `expected ${describe(actual)} to be null`); },
    toBeDefined() { decide(actual !== undefined, 'expected value to be defined'); },
    toBeTruthy() { decide(Boolean(actual), `expected ${describe(actual)} to be truthy`); },
  };
  return object;
}

interface LocatorAssertions {
  readonly not: LocatorAssertions;
  toHaveValue(expected: unknown, options?: PollOptions): Promise<void>;
  toBeVisible(options?: PollOptions): Promise<void>;
  toHaveText(expected: string, options?: PollOptions): Promise<void>;
  toContainText(expected: string, options?: PollOptions): Promise<void>;
  toHaveCount(expected: number, options?: PollOptions): Promise<void>;
  toBeFocused(options?: PollOptions): Promise<void>;
  toHaveAttribute(name: string, options?: PollOptions): Promise<void>;
  toHaveClass(expected: string | RegExp, options?: PollOptions): Promise<void>;
  toBeEmpty(options?: PollOptions): Promise<void>;
}

function locatorAssert(locator: Locator, negate: boolean): LocatorAssertions {
  async function poll(predicate: () => Promise<{ ok: boolean; detail: string }>, options?: PollOptions): Promise<void> {
    const timeout = options?.timeout ?? 5000;
    const start = Date.now();
    let last = 'no attempt';
    for (;;) {
      try {
        const outcome = await predicate();
        if (outcome.ok !== negate) return;
        last = outcome.detail;
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
      if (Date.now() - start >= timeout) fail(negate ? `negated locator assertion failed after ${timeout}ms: ${last}` : `locator assertion failed after ${timeout}ms: ${last}`);
      await sleep(50);
    }
  }
  const positive = (condition: boolean, detail: string): { ok: boolean; detail: string } => ({ ok: condition, detail });
  return {
    get not() { return locatorAssert(locator, !negate); },
    toHaveValue(expected, options) { return poll(async () => { const value = await locator.value(); return positive(deepEqual(value, expected), `value ${describe(value)} != ${describe(expected)}`); }, options); },
    toBeVisible(options) { return poll(async () => positive(await locator.isVisible(), 'element not visible'), options); },
    toHaveText(expected, options) { return poll(async () => { const text = (await locator.text()).trim(); return positive(text === expected.trim(), `text ${describe(text)} != ${describe(expected)}`); }, options); },
    toContainText(expected, options) { return poll(async () => { const text = await locator.text(); return positive(text.includes(expected), `text ${describe(text)} lacks ${describe(expected)}`); }, options); },
    toHaveCount(expected, options) { return poll(async () => { const count = await locator.count(); return positive(count === expected, `count ${count} != ${expected}`); }, options); },
    toBeFocused(options) { return poll(async () => positive(await locator.isFocused(), 'element not focused'), options); },
    toHaveAttribute(name, options) { return poll(async () => { const value = await locator.attr(name); return positive(value !== null && value !== undefined, `attribute ${name} missing`); }, options); },
    toHaveClass(expected, options) {
      return poll(async () => { const value = await locator.className(); const condition = expected instanceof RegExp ? expected.test(value) : value.split(/\s+/).includes(expected); return positive(condition, `class ${describe(value)} lacks ${String(expected)}`); }, options);
    },
    toBeEmpty(options) { return poll(async () => { const text = (await locator.text()).trim(); return positive(text === '', `expected empty text, got ${describe(text)}`); }, options); },
  };
}

interface PageAssertions {
  readonly not: PageAssertions;
  toHaveURL(expected: string, options?: PollOptions): Promise<void>;
  toHaveTitle(expected: string, options?: PollOptions): Promise<void>;
}

function pageAssert(page: Page, negate: boolean): PageAssertions {
  async function poll(getter: () => string | Promise<string>, expected: string, options: PollOptions | undefined, label: string): Promise<void> {
    const timeout = options?.timeout ?? 5000;
    const start = Date.now();
    let last = '';
    for (;;) {
      try {
        last = await getter();
        if ((last === expected) !== negate) return;
      } catch (error) { last = error instanceof Error ? error.message : String(error); }
      if (Date.now() - start >= timeout) fail(`${label} assertion failed: ${describe(last)} != ${describe(expected)}`);
      await sleep(50);
    }
  }
  return {
    get not() { return pageAssert(page, !negate); },
    toHaveURL(expected, options) { return poll(() => page.url(), expected, options, 'url'); },
    toHaveTitle(expected, options) { return poll(() => page.title(), expected, options, 'title'); },
  };
}

interface PollAssertions {
  readonly not: PollAssertions;
  toBe(expected: unknown): Promise<void>;
  toEqual(expected: unknown): Promise<void>;
  toContain(expected: unknown): Promise<void>;
  toBeGreaterThan(expected: number): Promise<void>;
  toBeGreaterThanOrEqual(expected: number): Promise<void>;
  toBeLessThan(expected: number): Promise<void>;
  toBeLessThanOrEqual(expected: number): Promise<void>;
  toBeTruthy(): Promise<void>;
  toBeFalsy(): Promise<void>;
}

function pollAssert(getValue: () => unknown | Promise<unknown>, options: PollOptions, negate: boolean): PollAssertions {
  async function poll(predicate: (value: unknown) => boolean): Promise<void> {
    const timeout = options.timeout ?? 5000;
    const start = Date.now();
    let last: unknown;
    for (;;) {
      try {
        last = await getValue();
        if (predicate(last) !== negate) return;
      } catch (error) { last = error instanceof Error ? error.message : error; }
      if (Date.now() - start >= timeout) fail(`poll assertion failed after ${timeout}ms: last value ${describe(last)}`);
      await sleep(50);
    }
  }
  return {
    get not() { return pollAssert(getValue, options, !negate); },
    toBe(expected) { return poll((value) => Object.is(value, expected)); },
    toEqual(expected) { return poll((value) => deepEqual(value, expected)); },
    toContain(expected) { return poll((value) => typeof value === 'string' ? value.includes(String(expected)) : Array.isArray(value) ? value.some((item) => deepEqual(item, expected)) : false); },
    toBeGreaterThan(expected) { return poll((value) => typeof value === 'number' && value > expected); },
    toBeGreaterThanOrEqual(expected) { return poll((value) => typeof value === 'number' && value >= expected); },
    toBeLessThan(expected) { return poll((value) => typeof value === 'number' && value < expected); },
    toBeLessThanOrEqual(expected) { return poll((value) => typeof value === 'number' && value <= expected); },
    toBeTruthy() { return poll((value) => Boolean(value)); },
    toBeFalsy() { return poll((value) => !value); },
  };
}

interface ExpectFn {
  // The concrete assertion object depends on the argument kind (value, locator
  // or page); the union is intentionally loose so a spec reads naturally.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (actual: unknown): any;
  objectContaining(sample: Record<string, unknown>): Asymmetric;
  poll(getValue: () => unknown | Promise<unknown>, options?: PollOptions): PollAssertions;
}

const expectBase = (actual: unknown): unknown => {
  if (actual instanceof Locator) return locatorAssert(actual, false);
  if (actual instanceof Page) return pageAssert(actual, false);
  return valueAssert(actual, false);
};
export const expect: ExpectFn = Object.assign(expectBase, {
  objectContaining: (sample: Record<string, unknown>): Asymmetric => ({ __asym: 'objectContaining', sample }),
  poll: (getValue: () => unknown | Promise<unknown>, options: PollOptions = {}): PollAssertions => pollAssert(getValue, options, false),
});

// ---- Test facade ----------------------------------------------------------

interface TestInfo { attach(name: string, options: { body: string; contentType?: string }): Promise<void> }

function makeInfo(t: nt.TestContext): TestInfo {
  return {
    async attach(name: string, options: { body: string }): Promise<void> {
      try {
        await mkdir(ATTACHMENTS_ROOT, { recursive: true });
        const { writeFile } = await import('node:fs/promises');
        await writeFile(path.join(ATTACHMENTS_ROOT, `${name}.json`), options.body);
      } catch { /* attachments are best effort */ }
      void t;
    },
  };
}

type TestFn = (fixtures: Record<string, never>, info: TestInfo) => Promise<void> | void;

interface TestFunction {
  (name: string, fn: TestFn): void;
  beforeAll(fn: () => Promise<void> | void): void;
  afterAll(fn: () => Promise<void> | void): void;
  beforeEach(fn: () => Promise<void> | void): void;
  afterEach(fn: () => Promise<void> | void): void;
  setTimeout(milliseconds: number): void;
}

const DEFAULT_TEST_TIMEOUT_MS = 30_000;
// node:test's own timeout is only a backstop (Node 24 has no
// TestContext.setTimeout); the facade enforces the real 30 s default so that
// test.setTimeout() can extend it for a single test.
const NODE_TEST_BACKSTOP_MS = 30 * 60 * 1000;
let fileDefaultTimeoutMs = DEFAULT_TEST_TIMEOUT_MS;
let activeTimeout: { reset(milliseconds: number): void } | null = null;

const testImpl = (name: string, fn: TestFn): void => {
  nt.test(name, { timeout: NODE_TEST_BACKSTOP_MS }, async (t) => {
    let timeoutMs = fileDefaultTimeoutMs;
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const arm = () => { timer = setTimeout(() => reject(new Error(`test timed out after ${timeoutMs}ms`)), timeoutMs); };
      arm();
      activeTimeout = { reset(milliseconds: number): void { timeoutMs = milliseconds; clearTimeout(timer); arm(); } };
      Promise.resolve()
        .then(() => fn({}, makeInfo(t)))
        .then(() => { clearTimeout(timer); resolve(); }, (error) => { clearTimeout(timer); reject(error); });
    }).finally(() => { activeTimeout = null; });
  });
};
export const test: TestFunction = Object.assign(testImpl, {
  beforeAll(fn: () => Promise<void> | void): void { nt.before(async () => { await fn(); }); },
  afterAll(fn: () => Promise<void> | void): void { nt.after(async () => { await fn(); }); },
  beforeEach(fn: () => Promise<void> | void): void { nt.beforeEach(async () => { await fn(); }); },
  afterEach(fn: () => Promise<void> | void): void { nt.afterEach(async () => { await fn(); }); },
  setTimeout(milliseconds: number): void { if (activeTimeout) activeTimeout.reset(milliseconds); else fileDefaultTimeoutMs = milliseconds; },
});
