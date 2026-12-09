import type { CountReply } from './protocol.js';

/** Locked vault. A lock emoji may not render in a Chrome badge, so a plain
 * "!" is used. */
export const BADGE_LOCKED = '!';
/** Dux theme colors: primary for a match count, error for a locked vault,
 * secondary for the OTP-mode count, and the Mocha background for the text. */
export const BADGE_COUNT_COLOR = '#cba6f7';
export const BADGE_LOCKED_COLOR = '#f38ba8';
export const BADGE_OTP_COLOR = '#b4befe';
export const BADGE_TEXT_COLOR = '#1e1e2e';
export const BADGE_DEBOUNCE_MS = 300;

/** Badge text for one tab. Counts above 99 show as "99+". Anything but a
 * count or a locked vault clears the badge. */
export function badgeText(reply: CountReply | null): string {
  if (!reply) return '';
  if ('code' in reply) return reply.code === 'vault-locked' ? BADGE_LOCKED : '';
  if (!Number.isInteger(reply.count) || reply.count <= 0) return '';
  return reply.count > 99 ? '99+' : String(reply.count);
}

export interface BadgeTimers { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }

/** Debounced per-tab badge updates. Each schedule starts a new epoch for the
 * tab. A reply from an older epoch is dropped. The only state kept is the
 * pending timer and epoch number per tab. */
export class BadgeScheduler {
  private readonly epochs = new Map<number, number>();
  private readonly timers = new Map<number, unknown>();

  constructor(
    private readonly compute: (tabId: number) => Promise<string>,
    private readonly apply: (tabId: number, text: string) => Promise<void> | void,
    private readonly clock: BadgeTimers = {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    private readonly delay = BADGE_DEBOUNCE_MS,
  ) {}

  schedule(tabId: number): void {
    const epoch = (this.epochs.get(tabId) ?? 0) + 1;
    this.epochs.set(tabId, epoch);
    const pending = this.timers.get(tabId);
    if (pending !== undefined) this.clock.clearTimeout(pending);
    this.timers.set(tabId, this.clock.setTimeout(() => { this.timers.delete(tabId); void this.run(tabId, epoch); }, this.delay));
  }

  /** The tab is gone. Pending work is dropped. */
  forget(tabId: number): void {
    const pending = this.timers.get(tabId);
    if (pending !== undefined) this.clock.clearTimeout(pending);
    this.timers.delete(tabId);
    this.epochs.delete(tabId);
  }

  private async run(tabId: number, epoch: number): Promise<void> {
    let text = '';
    try { text = await this.compute(tabId); } catch { text = ''; }
    if (this.epochs.get(tabId) !== epoch) return;
    try { await this.apply(tabId, text); } catch { /* The tab may be gone. */ }
  }
}
