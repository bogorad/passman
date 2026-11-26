import assert from "node:assert/strict";
import test from "node:test";
import { canonicalWebOrigin, ChromeFrameRegistry, FrameRegistry, frameUrlWithoutFragment, sameContext } from "./frames.js";
import type { TrustedFrameSnapshot } from "./frames.js";

const nonce = "0123456789abcdef0123456789abcdef";
function snapshot(frameId = 0, documentId = "doc-1", incognito = false): TrustedFrameSnapshot {
  return {
    sender: { id: "test-extension", frameId, documentId, documentLifecycle: "active", url: "https://login.example/path",
      origin: "https://login.example", tab: { id: 2, incognito } as chrome.tabs.Tab },
    frame: { url: "https://login.example/path", documentId, documentLifecycle: "active" },
    top: frameId === 0 ? { url: "https://login.example/path", documentId, documentLifecycle: "active" }
      : { url: "https://top.example/page", documentId: "top-document", documentLifecycle: "active" },
    tab: { id: 2, incognito },
  };
}

test("frame authority comes from the trusted API snapshot", () => {
  const registry = new FrameRegistry("test-extension");
  const context = registry.register(snapshot(3), nonce);
  assert.equal(context.tabId, 2);
  assert.equal(context.frameId, 3);
  assert.equal(context.frameOrigin, "https://login.example");
  assert.equal(context.topOrigin, "https://top.example");
  assert.equal(registry.matches(context), true);
});

test("forged extension, tab, origin and document metadata are rejected", () => {
  const registry = new FrameRegistry("test-extension");
  const base = snapshot();
  const invalidSenders: chrome.runtime.MessageSender[] = [
    { ...base.sender, id: "foreign-extension" },
    { ...base.sender, documentId: "replaced-document" },
    { ...base.sender, origin: "https://login.example.evil" },
    { ...base.sender, documentLifecycle: "cached" },
    { ...base.sender, tab: { ...base.sender.tab, id: 100 } as chrome.tabs.Tab },
  ];
  for (const sender of invalidSenders) assert.throws(() => registry.register({ ...base, sender }, nonce));
  assert.throws(() => registry.register(base, "short"), /untrusted-sender/);
});

test("same URL with a new document invalidates the original connection", () => {
  const reasons: string[] = [];
  const registry = new FrameRegistry("test-extension", (_, reason) => reasons.push(reason));
  const original = registry.register(snapshot(), nonce);
  const replacement = registry.register(snapshot(0, "doc-2"), nonce);
  assert.equal(registry.matches(original), false);
  registry.unregister(original);
  assert.equal(registry.matches(replacement), true);
  assert.deepEqual(reasons, ["replaced"]);
});

test("same document and nonce still receive a new connection epoch after replacement", () => {
  const registry = new FrameRegistry("test-extension");
  const original = registry.register(snapshot(), nonce);
  const replacement = registry.register(snapshot(), nonce);
  assert.equal(registry.matches(original), false);
  registry.unregister(original);
  assert.equal(registry.matches(replacement), true);
  assert.equal(replacement.navigationEpoch, original.navigationEpoch + 1);
});

test("top navigation invalidates all frame bindings and route increments epoch", () => {
  const registry = new FrameRegistry("test-extension");
  const top = registry.register(snapshot(), nonce);
  const child = registry.register(snapshot(3, "child-doc"), nonce);
  registry.navigate(2, 0, "route");
  assert.equal(registry.matches(top), false);
  assert.equal(registry.matches(child), false);
  const fresh = registry.register(snapshot(), nonce);
  assert.equal(fresh.navigationEpoch, top.navigationEpoch + 1);
  const restoredChild = registry.register(snapshot(3, "child-doc"), nonce);
  assert.equal(registry.matches(child), false);
  assert.equal(restoredChild.navigationEpoch, child.navigationEpoch + 1);
});

test("frame navigation does not invalidate another frame", () => {
  const registry = new FrameRegistry("test-extension");
  const top = registry.register(snapshot(), nonce);
  const child = registry.register(snapshot(3, "child-doc"), nonce);
  registry.navigate(2, 3);
  assert.equal(registry.matches(top), true);
  assert.equal(registry.matches(child), false);
});

test("nested recipients are invalidated with their navigating ancestor", () => {
  const registry = new FrameRegistry("test-extension");
  const top = registry.register(snapshot(), nonce);
  registry.register(snapshot(3, "parent-doc"), nonce);
  const nested = snapshot(7, "nested-doc");
  const child = registry.register({ ...nested, frame: { ...nested.frame, parentFrameId: 3 } }, nonce);
  registry.navigate(2, 3);
  assert.equal(registry.matches(top), true);
  assert.equal(registry.matches(child), false);
});

test("private and normal browser bindings do not compare equal", () => {
  const normal = new FrameRegistry("test-extension").register(snapshot(), nonce);
  const privateContext = new FrameRegistry("test-extension").register(snapshot(0, "doc-1", true), nonce);
  assert.equal(sameContext(normal, privateContext), false);
  const inconsistent = snapshot();
  assert.throws(() => new FrameRegistry("test-extension").register({ ...inconsistent, tab: { id: 2, incognito: true } }, nonce));
});

test("opaque and non-web origins abstain, canonical ports stay distinct", () => {
  assert.equal(canonicalWebOrigin("https://EXAMPLE.test:443/path"), "https://example.test");
  assert.notEqual(canonicalWebOrigin("https://example.test:444/path"), "https://example.test");
  for (const url of ["about:blank", "data:text/html,x", "chrome://settings", "https://user:password@example.test/", "garbage"])
    assert.equal(canonicalWebOrigin(url), null);
  const base = snapshot();
  assert.throws(() => new FrameRegistry("test-extension").register({ ...base, frame: { ...base.frame, url: "about:blank" } }, nonce));
});

test("worker restart, permission removal and tab closure retire context", () => {
  const registry = new FrameRegistry("test-extension");
  const original = registry.register(snapshot(), nonce);
  registry.clear("restart");
  assert.equal(registry.matches(original), false);
  const later = registry.register(snapshot(), `${nonce}x`);
  registry.clear("permission-revoked");
  assert.equal(registry.matches(later), false);
  registry.register(snapshot(), `${nonce}y`);
  registry.closeTab(2);
  assert.equal(registry.get(2, 0), null);
});

function fakeChrome(gate: Promise<void>): typeof chrome {
  const base = snapshot();
  return {
    runtime: { id: "test-extension" },
    webNavigation: { getFrame: async (details: { frameId: number }) => { await gate; return details.frameId === 0 ? base.frame : { ...base.frame, documentId: "child-doc" }; } },
    tabs: { get: async () => { await gate; return base.tab; } },
  } as unknown as typeof chrome;
}

test("navigation during asynchronous Chrome identity lookup cancels registration", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const registry = new ChromeFrameRegistry(fakeChrome(gate));
  const pending = registry.registerSender(snapshot().sender, nonce);
  registry.navigate(2, 0);
  release();
  await assert.rejects(pending, /stale-document/);
  assert.equal(registry.get(2, 0), null);
});

test("newer concurrent registration wins over the old lookup", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const registry = new ChromeFrameRegistry(fakeChrome(gate));
  const old = registry.registerSender(snapshot().sender, nonce);
  const current = registry.registerSender(snapshot().sender, `${nonce}new`);
  release();
  await assert.rejects(old, /stale-document/);
  const bound = await current;
  assert.equal(bound.registeredNonce, `${nonce}new`);
  assert.equal(registry.matches(bound), true);
});

test("Chrome registration rejects missing frame capability instead of trusting content", async () => {
  const api = fakeChrome(Promise.resolve());
  api.webNavigation.getFrame = (async () => null) as typeof api.webNavigation.getFrame;
  const registry = new ChromeFrameRegistry(api);
  await assert.rejects(registry.registerSender(snapshot().sender, nonce), /stale-document/);
});

test("disconnect during registration cancels only the matching nonce", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const registry = new ChromeFrameRegistry(fakeChrome(gate));
  const sender = snapshot().sender;
  const pending = registry.registerSender(sender, nonce);
  registry.cancelRegistration(sender, nonce);
  release();
  await assert.rejects(pending, /stale-document/);
  const fresh = await registry.registerSender(sender, `${nonce}fresh`);
  registry.cancelRegistration(sender, nonce);
  assert.equal(registry.matches(fresh), true);
});

test("the frame URL sent to the host has no fragment", () => {
  assert.equal(frameUrlWithoutFragment("https://login.example/path?a=1#section"), "https://login.example/path?a=1");
  assert.equal(frameUrlWithoutFragment("https://login.example/path#"), "https://login.example/path");
  assert.equal(frameUrlWithoutFragment("https://login.example#top"), "https://login.example/");
  assert.equal(frameUrlWithoutFragment("http://login.example:8080/a/b?x=1&y=2"), "http://login.example:8080/a/b?x=1&y=2");
  assert.equal(frameUrlWithoutFragment("https://login.example/#/spa/route?token=abc"), "https://login.example/");
  assert.equal(frameUrlWithoutFragment("https://user@login.example/"), null);
  assert.equal(frameUrlWithoutFragment("ftp://login.example/"), null);
  assert.equal(frameUrlWithoutFragment("about:blank"), null);
  assert.equal(frameUrlWithoutFragment("not a url"), null);
});
