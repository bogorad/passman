export const RECONNECT_INITIAL_MS = 1_000;
export const RECONNECT_MAX_MS = 60_000;

/** Capped backoff for the always-open native port. One timer at most. */
export class Reconnector {
  private delay = RECONNECT_INITIAL_MS;
  private timer: unknown = null;

  constructor(
    private readonly attempt: () => void,
    private readonly timers: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void } = {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  ) {}

  /** Plan one attempt. Does nothing while an attempt is already planned. */
  schedule(): void {
    if (this.timer !== null) return;
    const wait = this.delay;
    this.delay = Math.min(this.delay * 2, RECONNECT_MAX_MS);
    this.timer = this.timers.setTimeout(() => { this.timer = null; this.attempt(); }, wait);
  }

  /** A response arrived. Start the backoff again from the first step. */
  success(): void { this.delay = RECONNECT_INITIAL_MS; }

  cancel(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }
}

/** The normal instance keeps the port open. The incognito instance connects on demand only. */
export function startKeepAlive(incognitoContext: boolean, connect: () => void): boolean {
  if (incognitoContext) return false;
  connect();
  return true;
}
