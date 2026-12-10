// Minimal Chrome DevTools Protocol client built on Node 24's global WebSocket.
// No browser-automation library is used anywhere in this harness.

export interface CdpEvent { method: string; params: Record<string, unknown>; sessionId?: string }

interface Pending { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

type EventHandler = (params: Record<string, unknown>) => void;

/** One WebSocket to the browser endpoint; demultiplexes command replies and events. */
export class Connection {
  private readonly socket: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers: { method: string; sessionId: string | undefined; handler: EventHandler }[] = [];
  private closed = false;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    this.socket.addEventListener('message', (event) => this.onMessage(event.data));
    this.socket.addEventListener('close', () => {
      this.closed = true;
      for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('CDP connection closed')); }
      this.pending.clear();
    });
  }

  static connect(url: string): Promise<Connection> {
    return new Promise<Connection>((resolve, reject) => {
      const socket = new WebSocket(url);
      const connection = new Connection(socket);
      socket.addEventListener('open', () => resolve(connection), { once: true });
      socket.addEventListener('error', () => reject(new Error(`Could not connect to CDP endpoint ${url}`)), { once: true });
    });
  }

  private onMessage(data: unknown): void {
    const text = typeof data === 'string' ? data : String(data);
    let message: { id?: number; method?: string; params?: Record<string, unknown>; sessionId?: string; result?: unknown; error?: { message?: string } };
    try { message = JSON.parse(text) as typeof message; } catch { return; }
    if (typeof message.id === 'number') {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message ?? 'CDP command failed'));
      else pending.resolve(message.result);
      return;
    }
    if (message.method) {
      for (const entry of this.handlers) {
        if (entry.method !== message.method) continue;
        if (entry.sessionId !== undefined && entry.sessionId !== message.sessionId) continue;
        if (entry.sessionId === undefined) {
          // A handler without a session filter only sees browser-level events.
          if (message.sessionId !== undefined) continue;
        }
        entry.handler(message.params ?? {});
      }
    }
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 30000): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('CDP connection closed'));
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId !== undefined) payload.sessionId = sessionId;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP command timed out after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify(payload));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  on(method: string, handler: EventHandler, sessionId?: string): () => void {
    const entry = { method, sessionId, handler };
    this.handlers.push(entry);
    return () => {
      const index = this.handlers.indexOf(entry);
      if (index >= 0) this.handlers.splice(index, 1);
    };
  }

  onSessionEvent(sessionId: string, method: string, handler: EventHandler): () => void {
    return this.on(method, handler, sessionId);
  }

  close(): void {
    try { this.socket.close(); } catch { /* ignore */ }
  }
}
