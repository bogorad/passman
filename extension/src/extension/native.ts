import { CONTRACT_VERSION } from '../contracts/index.js';
import { parseActiveOriginQuery, parseBrokerRequest, parseBrokerResponse, parseNativeState, type ActiveOriginAnswer, type ActiveOriginQuery, type BrokerRequest, type BrokerResponse, type NativeState } from '../contracts/broker.js';
import { parseFlowRequest, parseFlowResponse, type FlowCommand, type FlowResponse } from '../contracts/flow-wire.js';

export const NATIVE_HOST = 'com.kx71.passsman';

/** Tokens are random byte strings, not UUIDs. They have no page-visible meaning. */
export function token(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

type RequestBody = BrokerRequest extends infer R ? R extends BrokerRequest ? Omit<R, 'version' | 'requestId'> : never : never;

/** One native connection is one authority lifetime. No request is replayed. */
export class NativeClient {
  private port: chrome.runtime.Port | null = null;
  private readonly pending = new Map<string, { accept: (response: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly onDisconnect: () => void, private readonly onActiveOriginQuery?: (query: ActiveOriginQuery) => Promise<ActiveOriginAnswer>, private readonly onState?: (state: NativeState) => void) {}

  request(body: RequestBody): Promise<BrokerResponse> {
    const request = parseBrokerRequest({ version: CONTRACT_VERSION, requestId: token(), ...body });
    return this.dispatch(request, parseBrokerResponse);
  }

  requestFlow(flow: FlowCommand): Promise<FlowResponse> {
    const request = parseFlowRequest({ version: CONTRACT_VERSION, type: 'native-flow', requestId: token(), flow });
    return this.dispatch(request, parseFlowResponse);
  }

  private dispatch<T>(request: { readonly requestId: string }, parse: (value: unknown) => T): Promise<T> {
    let port: chrome.runtime.Port;
    try {
      port = this.connect();
    } catch {
      return Promise.reject(new Error('native-unavailable'));
    }
    return new Promise((resolve, reject) => {
      // Approval can wait for a person. Expiry or disconnection never retries it.
      const timer = setTimeout(() => this.disconnect(), 120_000);
      this.pending.set(request.requestId, { accept: (value) => resolve(parse(value)), reject, timer });
      try { port.postMessage(request); } catch { this.disconnect(); }
    });
  }

  disconnect(): void {
    const port = this.port;
    this.port = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('native-unavailable'));
    }
    this.pending.clear();
    if (port) { try { port.disconnect(); } catch { /* Already disconnected. */ } }
    this.onDisconnect();
  }

  /** A bad query is ignored. The answer goes only to the port that asked. */
  private answerQuery(port: chrome.runtime.Port, message: unknown): void {
    const query = parseActiveOriginQuery(message);
    if (!query || !this.onActiveOriginQuery) return;
    void this.onActiveOriginQuery(query).then((answer) => {
      if (this.port === port) port.postMessage(answer);
    }).catch(() => { /* No answer. The broker times out. */ });
  }

  private connect(): chrome.runtime.Port {
    if (this.port) return this.port;
    const port = chrome.runtime.connectNative(NATIVE_HOST);
    this.port = port;
    port.onDisconnect.addListener(() => {
      // Consume Chrome's error without logging potentially sensitive details.
      void chrome.runtime.lastError;
      if (this.port === port) this.disconnect();
    });
    port.onMessage.addListener((message: unknown) => {
      if (this.port !== port) return;
      // A broker query is not a response. It never touches a pending request.
      if (message && typeof message === 'object' && 'type' in message && message.type === 'native-active-origin-query') {
        this.answerQuery(port, message);
        return;
      }
      // A vault state push is unsolicited and never answers a pending request.
      if (message && typeof message === 'object' && 'type' in message && message.type === 'native-state') {
        const state = parseNativeState(message);
        if (state) this.onState?.(state);
        return;
      }
      if (!message || typeof message !== 'object' || !('requestId' in message) || typeof message.requestId !== 'string') return;
      // Any other frame that answers no pending request is unsolicited. Drop it.
      const pending = this.pending.get(message.requestId);
      if (!pending) return;
      try { pending.accept(message); } catch { this.disconnect(); return; }
      clearTimeout(pending.timer);
      this.pending.delete(message.requestId);
    });
    return port;
  }
}
