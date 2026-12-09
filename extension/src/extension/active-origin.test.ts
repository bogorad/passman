import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTRACT_VERSION } from '../contracts/index.js';
import { activeOriginAnswer, parseActiveOriginAnswer, parseActiveOriginQuery } from '../contracts/broker.js';
import { FocusTracker, answerActiveOrigin, type ActiveOriginChrome } from './active-origin.js';
import { NativeClient } from './native.js';

const query = { version: CONTRACT_VERSION, type: 'native-active-origin-query', requestId: 'h-abc-123' };

test('query validation accepts only the exact shape', () => {
  assert.deepEqual(parseActiveOriginQuery(query), query);
  assert.equal(parseActiveOriginQuery({ ...query, extra: 1 }), null);
  assert.equal(parseActiveOriginQuery({ ...query, requestId: 'x-1' }), null);
  assert.equal(parseActiveOriginQuery({ ...query, requestId: 'h-' }), null);
  assert.equal(parseActiveOriginQuery({ ...query, requestId: 'h-' + 'a'.repeat(65) }), null);
  assert.equal(parseActiveOriginQuery({ ...query, requestId: 'h-a_b' }), null);
  assert.equal(parseActiveOriginQuery({ ...query, version: 'passsman/1' }), null);
  assert.equal(parseActiveOriginQuery({ version: query.version, type: query.type }), null);
  assert.equal(parseActiveOriginQuery(null), null);
  assert.equal(parseActiveOriginQuery([query]), null);
  assert.ok(parseActiveOriginQuery({ ...query, requestId: 'h-' + 'a'.repeat(64) }));
});

test('answer shape is fixed and URL must be fragment-free HTTP(S)', () => {
  const answer = activeOriginAnswer('h-1', { url: 'https://example.com/path?q=1', focusedAt: 5 });
  assert.deepEqual(Object.keys(answer).sort(), ['focusedAt', 'requestId', 'type', 'url', 'version']);
  assert.deepEqual(activeOriginAnswer('h-1', null), { version: CONTRACT_VERSION, type: 'native-active-origin', requestId: 'h-1', url: null, focusedAt: null });
  const base = { version: CONTRACT_VERSION, type: 'native-active-origin', requestId: 'h-1' };
  for (const url of ['https://example.com/path#fragment', 'https://example.com?q=1#fragment', 'ftp://example.com', 'https://example.com:443', 'chrome://settings', 'https://u:p@example.com', 'example.com'])
    assert.throws(() => parseActiveOriginAnswer({ ...base, url, focusedAt: 1 }), TypeError, url);
  assert.throws(() => parseActiveOriginAnswer({ ...base, url: 'https://example.com/path', focusedAt: null }));
  assert.throws(() => parseActiveOriginAnswer({ ...base, url: null, focusedAt: 1 }));
  assert.throws(() => parseActiveOriginAnswer({ ...base, url: null, focusedAt: null, tabId: 1 }));
  assert.throws(() => parseActiveOriginAnswer({ ...base, url: 'https://example.com', focusedAt: 1.5 }));
});

interface FakeTab { url?: string | undefined; incognito: boolean }
function fake(over: Partial<ActiveOriginChrome> & { tabs?: FakeTab[]; windows?: Record<number, { incognito: boolean; type: string }> } = {}): ActiveOriginChrome {
  const windows = over.windows ?? { 1: { incognito: false, type: 'normal' } };
  return {
    incognitoContext: over.incognitoContext ?? false,
    getWindow: over.getWindow ?? (async (id) => windows[id]),
    activeTabs: over.activeTabs ?? (async () => over.tabs ?? [{ url: 'https://example.com/a/b?q=secret#h', incognito: false }]),
  };
}

test('answer carries the fragment-free URL and focus time', async () => {
  const tracker = new FocusTracker(fake(), () => 1234);
  await tracker.focusChanged(1);
  const answer = await answerActiveOrigin(parseActiveOriginQuery(query)!, tracker);
  assert.deepEqual(answer, { version: CONTRACT_VERSION, type: 'native-active-origin', requestId: 'h-abc-123', url: 'https://example.com/a/b?q=secret', focusedAt: 1234 });
  const text = JSON.stringify(answer);
  assert.ok(text.includes('secret') && text.includes('/a/b') && !text.includes('#h') && !text.includes('tab'));
});

test('private window and private tab answer null', async () => {
  const privateWindow = new FocusTracker(fake({ windows: { 1: { incognito: true, type: 'normal' } } }));
  await privateWindow.focusChanged(1);
  assert.equal(await privateWindow.current(), null);
  const privateTab = new FocusTracker(fake({ tabs: [{ url: 'https://example.com/', incognito: true }] }));
  await privateTab.focusChanged(1);
  assert.equal(await privateTab.current(), null);
});

test('the incognito instance always answers null', async () => {
  const tracker = new FocusTracker(fake({ incognitoContext: true }));
  await tracker.focusChanged(1);
  const answer = await answerActiveOrigin(parseActiveOriginQuery(query)!, tracker);
  assert.equal(answer.url, null);
  assert.equal(answer.focusedAt, null);
});

test('non-HTTP(S) pages, popup windows and missing URLs answer null', async () => {
  for (const url of ['chrome://settings/', 'file:///etc/passwd', 'about:blank', 'chrome-extension://abc/popup.html', 'data:text/html,x', undefined, 'https://u:p@example.com/']) {
    const tracker = new FocusTracker(fake({ tabs: [{ url, incognito: false }] }));
    await tracker.focusChanged(1);
    assert.equal(await tracker.current(), null, String(url));
  }
  const popup = new FocusTracker(fake({ windows: { 1: { incognito: false, type: 'popup' } } }));
  await popup.focusChanged(1);
  assert.equal(await popup.current(), null);
});

test('focus loss keeps the last normal window; a private window does not replace it', async () => {
  const windows = { 1: { incognito: false, type: 'normal' }, 2: { incognito: true, type: 'normal' } };
  let clock = 10;
  const tracker = new FocusTracker(fake({ windows }), () => clock);
  await tracker.focusChanged(1);
  clock = 20;
  await tracker.focusChanged(-1);
  await tracker.focusChanged(2);
  assert.deepEqual(await tracker.current(), { url: 'https://example.com/a/b?q=secret', focusedAt: 10 });
});

test('a hung Chrome call answers null within the timeout', async () => {
  const tracker = new FocusTracker(fake({ activeTabs: () => new Promise(() => {}) }));
  await tracker.focusChanged(1);
  const answer = await answerActiveOrigin(parseActiveOriginQuery(query)!, tracker, 20);
  assert.equal(answer.url, null);
});

class FakePort {
  sent: unknown[] = [];
  disconnected = 0;
  messageListeners: ((m: unknown) => void)[] = [];
  disconnectListeners: (() => void)[] = [];
  onMessage = { addListener: (fn: (m: unknown) => void) => { this.messageListeners.push(fn); } };
  onDisconnect = { addListener: (fn: () => void) => { this.disconnectListeners.push(fn); } };
  postMessage(m: unknown): void { this.sent.push(m); }
  disconnect(): void { this.disconnected += 1; }
  deliver(m: unknown): void { for (const fn of this.messageListeners) fn(m); }
}

function client(port: FakePort, handler?: ConstructorParameters<typeof NativeClient>[1]): { native: NativeClient; drops: number[] } {
  const drops: number[] = [];
  (globalThis as unknown as { chrome: unknown }).chrome = { runtime: { connectNative: () => port, lastError: undefined } };
  return { native: new NativeClient(() => { drops.push(1); }, handler), drops };
}

test('queries and unknown frames do not disturb a pending request', async () => {
  const port = new FakePort();
  const tracker = new FocusTracker(fake(), () => 7);
  await tracker.focusChanged(1);
  const { native, drops } = client(port, (q) => answerActiveOrigin(q, tracker));
  const pending = native.request({ type: 'native-status' });
  const sent = port.sent[0] as { requestId: string };
  // A frame that carries the pending request ID but is a query must not resolve it. Its ID is invalid, so it is ignored.
  port.deliver({ ...query, requestId: sent.requestId });
  port.deliver({ ...query, extra: true });
  port.deliver({ version: CONTRACT_VERSION, type: 'native-unknown', requestId: 'zzz' });
  port.deliver('garbage');
  port.deliver(null);
  port.deliver(query);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(drops.length, 0);
  assert.equal(port.disconnected, 0);
  const answers = port.sent.slice(1) as { type: string; requestId: string; url: string | null }[];
  assert.deepEqual(answers.map((a) => a.type), ['native-active-origin']);
  assert.deepEqual(answers.map((a) => a.requestId), ['h-abc-123']);
  assert.equal(answers[0]!.url, 'https://example.com/a/b?q=secret');
  let settled = false;
  void pending.then(() => { settled = true; }, () => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(settled, false);
  port.deliver({ version: CONTRACT_VERSION, type: 'native-cancelled', requestId: sent.requestId });
  assert.equal((await pending).type, 'native-cancelled');
  native.disconnect();
});

test('without a handler a query is dropped and nothing is sent', async () => {
  const port = new FakePort();
  const { native, drops } = client(port);
  void native.request({ type: 'native-status' }).catch(() => {});
  port.deliver(query);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(port.sent.length, 1);
  assert.equal(drops.length, 0);
  native.disconnect();
});

test('seed uses focusedAt 1 and a later real focus uses the clock', async () => {
  let clock = 5000;
  const tracker = new FocusTracker(fake(), () => clock);
  await tracker.seed(1);
  assert.equal((await tracker.current())?.focusedAt, 1);
  await tracker.focusChanged(1);
  assert.equal((await tracker.current())?.focusedAt, 5000);
});
