import { frameUrlWithoutFragment } from '../chrome/frames.js';
import { activeOriginAnswer, type ActiveOriginAnswer, type ActiveOriginQuery } from '../contracts/broker.js';

export const ACTIVE_ORIGIN_TIMEOUT_MS = 1_000;

/** The few Chrome calls the active-tab URL hint needs. Tests supply fakes. */
export interface ActiveOriginChrome {
  readonly incognitoContext: boolean;
  getWindow(windowId: number): Promise<{ readonly incognito: boolean; readonly type?: string | undefined } | undefined>;
  activeTabs(windowId: number): Promise<readonly { readonly url?: string | undefined; readonly incognito: boolean }[]>;
}

/** Tracks which normal, non-incognito window got focus last. It stores a
 * window ID and a time only. It never stores an origin, URL or tab ID. */
export class FocusTracker {
  private windowId: number | null = null;
  private focusedAt: number | null = null;

  constructor(private readonly chromeApi: ActiveOriginChrome, private readonly now: () => number = Date.now) {}

  /** Call from `chrome.windows.onFocusChanged`. Focus loss and other windows keep the old value. */
  async focusChanged(windowId: number, at?: number): Promise<void> {
    if (windowId < 0) return;
    try {
      const win = await this.chromeApi.getWindow(windowId);
      if (!win || win.incognito || win.type !== 'normal') return;
      this.windowId = windowId;
      this.focusedAt = at ?? this.now();
    } catch { /* The window closed. Keep the old value. */ }
  }

  /** Call once at worker start for the window that is already focused. The seed
   * time is 1, so a real focus event in any profile always wins over it. */
  seed(windowId: number): Promise<void> { return this.windowId === null ? this.focusChanged(windowId, 1) : Promise.resolve(); }

  windowClosed(windowId: number): void {
    if (this.windowId === windowId) { this.windowId = null; this.focusedAt = null; }
  }

  /** URL of the active tab of the last-focused normal window, without its fragment. */
  async current(): Promise<{ readonly url: string; readonly focusedAt: number } | null> {
    if (this.chromeApi.incognitoContext || this.windowId === null || this.focusedAt === null) return null;
    const windowId = this.windowId, focusedAt = this.focusedAt;
    try {
      const win = await this.chromeApi.getWindow(windowId);
      if (!win || win.incognito || win.type !== 'normal') return null;
      const tabs = await this.chromeApi.activeTabs(windowId);
      const tab = tabs[0];
      if (tabs.length !== 1 || !tab || tab.incognito || typeof tab.url !== 'string') return null;
      const url = frameUrlWithoutFragment(tab.url);
      return url === null ? null : { url, focusedAt };
    } catch { return null; }
  }
}

/** Always resolves within the timeout. Any failure answers null. */
export async function answerActiveOrigin(query: ActiveOriginQuery, tracker: FocusTracker, timeoutMs = ACTIVE_ORIGIN_TIMEOUT_MS): Promise<ActiveOriginAnswer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    return activeOriginAnswer(query.requestId, await Promise.race([tracker.current(), timeout]));
  } catch {
    return activeOriginAnswer(query.requestId, null);
  } finally { clearTimeout(timer); }
}
