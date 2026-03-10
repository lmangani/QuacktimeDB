import type {
  ClientMessage,
  ServerMessage,
  CallReducerMessage,
  SubscribeMessage,
  UnsubscribeMessage,
  IdentityTokenMessage,
  TransactionUpdateMessage,
  InitialSubscriptionMessage,
} from '../types.js';
import type {
  SubscriptionCallback,
  ReducerResult,
  ConnectionOptions,
} from './types.js';

type PendingReducer = {
  resolve: (result: ReducerResult) => void;
  reject: (err: Error) => void;
};

/**
 * A live connection to a QuacktimeDB server.
 * Works in both Node.js (using the built-in `WebSocket` from Node ≥21
 * or by polyfilling) and modern browsers.
 */
export class ClientConnection {
  private ws!: WebSocket;
  private readonly url: string;
  private token: string | undefined;
  private readonly opts: ConnectionOptions;

  identity: string | null = null;
  address: string | null = null;

  private nextRequestId = 1;
  private readonly pendingReducers = new Map<number, PendingReducer>();
  private readonly subscriptionCallbacks = new Map<string, SubscriptionCallback[]>();

  private readyResolve!: () => void;
  private readyReject!: (err: Error) => void;
  private readonly readyPromise: Promise<void>;

  constructor(url: string, token?: string, opts: ConnectionOptions = {}) {
    this.url = url;
    this.token = token;
    this.opts = opts;
    this.readyPromise = new Promise((res, rej) => {
      this.readyResolve = res;
      this.readyReject = rej;
    });
  }

  /** Opens the connection and waits for the identity handshake. */
  async open(): Promise<void> {
    // Node ≥21 ships a built-in WebSocket; older Node / browsers may need a polyfill.
    // We fall back to the 'ws' npm package when the global is unavailable.
    let WS: typeof WebSocket;
    if (typeof globalThis.WebSocket !== 'undefined') {
      WS = globalThis.WebSocket;
    } else {
      try {
        const wsModule = await import('ws' as string);
        WS = (wsModule.default ?? wsModule) as unknown as typeof WebSocket;
      } catch {
        throw new Error(
          'No WebSocket implementation found. ' +
          'On Node.js < 21 please install the "ws" package or upgrade Node.',
        );
      }
    }

    this.ws = new WS(this.url) as WebSocket;

    this.ws.addEventListener('open', () => {
      if (this.token) {
        this.send<IdentityTokenMessage>({
          type: 'identity_token',
          token: this.token,
        });
      }
    });

    this.ws.addEventListener('message', (event: { data: string }) => {
      this.handleMessage(event.data);
    });

    this.ws.addEventListener('error', () => {
      const err = new Error('WebSocket error');
      this.readyReject(err);
    });

    this.ws.addEventListener('close', () => {
      this.opts.onClose?.();
      // Reject any pending reducer calls
      for (const { reject } of this.pendingReducers.values()) {
        reject(new Error('Connection closed'));
      }
      this.pendingReducers.clear();
    });

    return this.readyPromise;
  }

  /** Subscribe to one or more SQL queries. */
  async subscribe(
    queries: string[],
    callback: SubscriptionCallback,
  ): Promise<void> {
    const requestId = this.nextRequestId++;

    // Register callback for each query
    for (const q of queries) {
      const key = normaliseQuery(q);
      if (!this.subscriptionCallbacks.has(key)) {
        this.subscriptionCallbacks.set(key, []);
      }
      this.subscriptionCallbacks.get(key)!.push(callback);
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Subscribe timeout')), 10_000);

      // Wait for initial_subscription with this request_id
      const handler = (data: { data: string }) => {
        const msg = JSON.parse(data.data) as ServerMessage;
        if (msg.type === 'initial_subscription' && msg.request_id === requestId) {
          clearTimeout(timer);
          this.ws.removeEventListener('message', handler as (e: { data: string }) => void);
          const initMsg = msg as InitialSubscriptionMessage;
          if (initMsg.database_update.tables.length > 0) {
            callback(initMsg.database_update.tables);
          }
          resolve();
        }
      };

      this.ws.addEventListener('message', handler as (e: { data: string }) => void);

      this.send<SubscribeMessage>({
        type: 'subscribe',
        query_strings: queries,
        request_id: requestId,
      });
    });
  }

  /** Unsubscribe from one or more queries. */
  unsubscribe(queries: string[]): void {
    for (const q of queries) {
      this.subscriptionCallbacks.delete(normaliseQuery(q));
    }
    this.send<UnsubscribeMessage>({ type: 'unsubscribe', query_strings: queries });
  }

  /** Call a reducer on the server. Returns a promise that resolves when the server commits or rejects. */
  call(reducer: string, args: unknown[] = []): Promise<ReducerResult> {
    const requestId = this.nextRequestId++;

    return new Promise((resolve, reject) => {
      this.pendingReducers.set(requestId, { resolve, reject });
      this.send<CallReducerMessage>({
        type: 'call_reducer',
        reducer,
        args,
        request_id: requestId,
      });
    });
  }

  /** Close the connection. */
  close(): void {
    this.ws.close();
  }

  // ─── Internals ───────────────────────────────────────────────────────────────

  private handleMessage(raw: string): void {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }

    switch (msg.type) {
      case 'identity_token':
        this.identity = msg.identity;
        this.address = msg.address;
        this.token = msg.token;
        this.opts.onIdentity?.(msg.identity, msg.token);
        this.readyResolve();
        break;

      case 'initial_subscription':
        // Handled inline in subscribe()
        break;

      case 'transaction_update': {
        const txMsg = msg as TransactionUpdateMessage;
        // Resolve any pending reducer call
        if (txMsg.request_id !== undefined && this.pendingReducers.has(txMsg.request_id)) {
          const pending = this.pendingReducers.get(txMsg.request_id)!;
          this.pendingReducers.delete(txMsg.request_id);
          pending.resolve({
            ok: txMsg.status === 'committed',
            error: txMsg.error,
            reducer: txMsg.reducer,
            tables: txMsg.database_update.tables,
          });
        }
        // Push diffs to subscription callbacks
        for (const tableDiff of txMsg.database_update.tables) {
          for (const [key, callbacks] of this.subscriptionCallbacks) {
            if (key.toLowerCase().includes(tableDiff.table_name.toLowerCase())) {
              for (const cb of callbacks) {
                cb(txMsg.database_update.tables);
              }
            }
          }
        }
        break;
      }

      case 'error':
        this.opts.onError?.(msg.message);
        break;
    }
  }

  private send<T extends ClientMessage>(msg: T): void {
    if (this.ws.readyState === this.ws.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }
}

export async function createConnection(
  url: string,
  token?: string,
  opts: ConnectionOptions = {},
): Promise<ClientConnection> {
  const conn = new ClientConnection(url, token, opts);
  await conn.open();
  return conn;
}

function normaliseQuery(q: string): string {
  return q.trim().replace(/\s+/g, ' ').toLowerCase();
}
