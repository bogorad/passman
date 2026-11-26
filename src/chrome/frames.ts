import type { BrowserContext } from "../contracts/index.js";

export const CHROME_CAPABILITIES = Object.freeze({
  documentTargeting: true, perFrameContent: true, privilegedClosedShadowRoots: true,
  relatedOriginPolicy: "abstain" as const, background: "service-worker" as const,
  restartPolicy: "reauthorize" as const,
});

export type FrameInvalidation = "navigation" | "route" | "disconnected" | "replaced" | "tab-closed" | "permission-revoked" | "restart";
export type FrameLookup = { readonly url: string; readonly documentId?: string; readonly documentLifecycle?: string; readonly parentFrameId?: number };
export interface TrustedFrameSnapshot {
  readonly sender: chrome.runtime.MessageSender;
  readonly frame: FrameLookup;
  readonly top: FrameLookup;
  readonly tab: { readonly id?: number; readonly incognito: boolean };
}

export function canonicalWebOrigin(raw: string): string | null {
  try {
    const url = new URL(raw);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
      ? url.origin : null;
  } catch { return null; }
}

/** The URL of a frame as the host sees it: http or https, no user info, and no
 * #fragment. Null for anything else. */
export function frameUrlWithoutFragment(raw: string): string | null {
  if (canonicalWebOrigin(raw) === null) return null;
  const url = new URL(raw);
  url.hash = "";
  return url.href;
}

function key(tabId: number, frameId: number): string { return `${tabId}:${frameId}`; }

export function sameContext(a: BrowserContext, b: BrowserContext): boolean {
  return a.tabId === b.tabId && a.frameId === b.frameId && a.documentId === b.documentId
    && a.registeredNonce === b.registeredNonce && a.navigationEpoch === b.navigationEpoch
    && a.topOrigin === b.topOrigin && a.frameOrigin === b.frameOrigin && a.privateContext === b.privateContext;
}

/** Instances belong to one extension/profile worker. No registry survives restart. */
export class FrameRegistry {
  private readonly frames = new Map<string, BrowserContext>();
  private readonly epochs = new Map<string, number>();
  private readonly parents = new Map<string, number>();
  constructor(private readonly extensionId: string,
    private readonly invalidated: (context: BrowserContext, reason: FrameInvalidation) => void = () => {}) {}

  register(snapshot: TrustedFrameSnapshot, nonce: string): BrowserContext {
    const { sender, frame, top, tab } = snapshot;
    const tabId = sender.tab?.id;
    const frameId = sender.frameId;
    if (sender.id !== this.extensionId || !Number.isInteger(tabId) || tabId! < 0
      || !Number.isInteger(frameId) || frameId! < 0 || tab.id !== tabId
      || typeof sender.tab?.incognito !== "boolean" || sender.tab.incognito !== tab.incognito
      || !/^[a-zA-Z0-9_-]{16,128}$/.test(nonce)) throw new Error("untrusted-sender");
    if (!sender.documentId || !frame.documentId || sender.documentId !== frame.documentId
      || (sender.documentLifecycle !== undefined && sender.documentLifecycle !== "active")
      || (frame.documentLifecycle !== undefined && frame.documentLifecycle !== "active")
      || (top.documentLifecycle !== undefined && top.documentLifecycle !== "active")) throw new Error("stale-document");
    const frameOrigin = canonicalWebOrigin(frame.url);
    const topOrigin = canonicalWebOrigin(top.url);
    if (!frameOrigin || !topOrigin || canonicalWebOrigin(sender.url ?? "") !== frameOrigin
      || (sender.origin !== undefined && sender.origin !== frameOrigin)) throw new Error("unsupported-origin");
    if (frameId === 0 && (frame.documentId !== top.documentId || frameOrigin !== topOrigin)) throw new Error("stale-document");
    const frameKey = key(tabId!, frameId!);
    const previous = this.frames.get(frameKey);
    if (previous) {
      const affected = [...this.frames.values()].filter((context) => context.tabId === tabId && this.descendsFrom(context.frameId, frameId!, tabId!));
      for (const context of affected) this.remove(context, "replaced");
    }
    const context: BrowserContext = Object.freeze({ tabId: tabId!, frameId: frameId!, documentId: frame.documentId,
      registeredNonce: nonce, navigationEpoch: this.epochs.get(frameKey) ?? 0, topOrigin, frameOrigin, privateContext: tab.incognito });
    this.frames.set(frameKey, context);
    this.parents.set(frameKey, frame.parentFrameId ?? (frameId === 0 ? -1 : 0));
    return context;
  }

  get(tabId: number, frameId: number): BrowserContext | null { return this.frames.get(key(tabId, frameId)) ?? null; }
  matches(context: BrowserContext): boolean {
    const current = this.get(context.tabId, context.frameId);
    return current !== null && sameContext(current, context);
  }
  unregister(context: BrowserContext): void {
    if (!this.matches(context)) return;
    const affected = [...this.frames.values()].filter((candidate) => candidate.tabId === context.tabId
      && this.descendsFrom(candidate.frameId, context.frameId, context.tabId));
    for (const candidate of affected) this.remove(candidate, "disconnected");
  }

  navigate(tabId: number, frameId: number, reason: "navigation" | "route" = "navigation"): void {
    // A top-frame transition invalidates every embedded recipient too.
    const affected = [...this.frames.values()].filter((context) => context.tabId === tabId
      && (frameId === 0 || this.descendsFrom(context.frameId, frameId, tabId)));
    for (const context of affected) this.remove(context, reason);
    const frameKey = key(tabId, frameId);
    if (!affected.some((context) => context.frameId === frameId)) this.epochs.set(frameKey, (this.epochs.get(frameKey) ?? 0) + 1);
  }

  closeTab(tabId: number): void {
    for (const context of [...this.frames.values()]) if (context.tabId === tabId) this.remove(context, "tab-closed");
    for (const frameKey of this.epochs.keys()) if (frameKey.startsWith(`${tabId}:`)) this.epochs.delete(frameKey);
    for (const frameKey of this.parents.keys()) if (frameKey.startsWith(`${tabId}:`)) this.parents.delete(frameKey);
  }

  clear(reason: FrameInvalidation = "restart"): void {
    for (const context of [...this.frames.values()]) this.remove(context, reason);
    this.epochs.clear();
    this.parents.clear();
  }

  private descendsFrom(candidate: number, ancestor: number, tabId: number): boolean {
    const visited = new Set<number>();
    let current = candidate;
    while (current >= 0 && !visited.has(current)) {
      if (current === ancestor) return true;
      visited.add(current);
      current = this.parents.get(key(tabId, current)) ?? -1;
    }
    return false;
  }

  private remove(context: BrowserContext, reason: FrameInvalidation): void {
    const frameKey = key(context.tabId, context.frameId);
    this.frames.delete(frameKey);
    this.parents.delete(frameKey);
    this.epochs.set(frameKey, context.navigationEpoch + 1);
    this.invalidated(context, reason);
  }
}

/** Obtain identity from extension APIs. Content messages supply only the nonce. */
export class ChromeFrameRegistry extends FrameRegistry {
  private generation = 0;
  private readonly pending = new Map<string, { nonce: string }>();
  private uninstall: (() => void) | null = null;
  constructor(private readonly api: typeof chrome = chrome,
    invalidated?: (context: BrowserContext, reason: FrameInvalidation) => void) {
    super(api.runtime.id, invalidated);
  }

  async registerSender(sender: chrome.runtime.MessageSender, nonce: string): Promise<BrowserContext> {
    if (sender.id !== this.api.runtime.id || sender.tab?.id === undefined || sender.frameId === undefined) throw new Error("untrusted-sender");
    const frameKey = key(sender.tab.id, sender.frameId);
    const token = { nonce };
    const generation = this.generation;
    this.pending.set(frameKey, token);
    try {
      const [frame, top, tab] = await Promise.all([
        this.api.webNavigation.getFrame({ tabId: sender.tab.id, frameId: sender.frameId }),
        this.api.webNavigation.getFrame({ tabId: sender.tab.id, frameId: 0 }),
        this.api.tabs.get(sender.tab.id),
      ]);
      if (!frame || !top || generation !== this.generation || this.pending.get(frameKey) !== token) throw new Error("stale-document");
      return super.register({ sender, frame, top, tab: { ...(tab.id === undefined ? {} : { id: tab.id }), incognito: tab.incognito } }, nonce);
    } finally { if (this.pending.get(frameKey) === token) this.pending.delete(frameKey); }
  }

  cancelRegistration(sender: chrome.runtime.MessageSender, nonce: string): void {
    if (sender.id !== this.api.runtime.id || sender.tab?.id === undefined || sender.frameId === undefined) return;
    const frameKey = key(sender.tab.id, sender.frameId);
    if (this.pending.get(frameKey)?.nonce === nonce) this.pending.delete(frameKey);
    const context = this.get(sender.tab.id, sender.frameId);
    if (context?.registeredNonce === nonce && context.documentId === sender.documentId) this.unregister(context);
  }

  override navigate(tabId: number, frameId: number, reason: "navigation" | "route" = "navigation"): void {
    this.generation++; this.pending.clear(); super.navigate(tabId, frameId, reason);
  }
  override clear(reason: FrameInvalidation = "restart"): void {
    this.generation++; this.pending.clear(); super.clear(reason);
  }
  override closeTab(tabId: number): void {
    this.generation++; this.pending.clear(); super.closeTab(tabId);
  }

  /** Call during worker initialization, before the first asynchronous operation. */
  install(): () => void {
    if (this.uninstall) return this.uninstall;
    const navigate = (details: { tabId: number; frameId: number }): void => this.navigate(details.tabId, details.frameId);
    const route = (details: { tabId: number; frameId: number }): void => this.navigate(details.tabId, details.frameId, "route");
    const closed = (tabId: number): void => this.closeTab(tabId);
    const revoked = (): void => this.clear("permission-revoked");
    this.api.webNavigation.onBeforeNavigate.addListener(navigate);
    this.api.webNavigation.onCommitted.addListener(navigate);
    this.api.webNavigation.onHistoryStateUpdated.addListener(route);
    this.api.webNavigation.onReferenceFragmentUpdated.addListener(route);
    this.api.tabs.onRemoved.addListener(closed);
    this.api.permissions.onRemoved.addListener(revoked);
    this.uninstall = () => {
      this.api.webNavigation.onBeforeNavigate.removeListener(navigate);
      this.api.webNavigation.onCommitted.removeListener(navigate);
      this.api.webNavigation.onHistoryStateUpdated.removeListener(route);
      this.api.webNavigation.onReferenceFragmentUpdated.removeListener(route);
      this.api.tabs.onRemoved.removeListener(closed);
      this.api.permissions.onRemoved.removeListener(revoked);
      this.clear(); this.uninstall = null;
    };
    return this.uninstall;
  }
}

export function newDocumentNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
