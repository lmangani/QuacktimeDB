import { randomBytes } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import type { WebSocket } from '@fastify/websocket';
import type { QuackDatabase } from './database.js';
import type { RegisteredModule } from './module-loader.js';
import { ReducerRunner } from './reducer-runner.js';
import { SubscriptionManager } from './subscription.js';
import type {
  ClientMessage,
  CallReducerMessage,
  SubscribeMessage,
  UnsubscribeMessage,
  IdentityTokenMessage,
  ServerMessage,
  IdentityMessage,
  InitialSubscriptionMessage,
  TransactionUpdateMessage,
  ErrorMessage,
} from './types.js';

/**
 * Represents a single connected WebSocket client.
 * Handles the full message lifecycle: authentication, subscriptions, reducer calls.
 */
export class ClientSession {
  readonly sessionId: string;
  identity: string;
  token: string;
  private readonly address: string;
  private readonly ws: WebSocket;
  private readonly db: QuackDatabase;
  private readonly runner: ReducerRunner;
  private readonly subscriptions: SubscriptionManager;
  private module: RegisteredModule | undefined;

  constructor(ws: WebSocket, db: QuackDatabase, address: string) {
    this.sessionId = uuidv4();
    this.identity = generateIdentity();
    this.token = randomBytes(32).toString('hex');
    this.address = address;
    this.ws = ws;
    this.db = db;
    this.runner = new ReducerRunner(db);
    this.subscriptions = new SubscriptionManager(db);
  }

  /**
   * Attach a loaded module to this session so reducer calls can be dispatched.
   */
  attachModule(mod: RegisteredModule): void {
    this.module = mod;
  }

  /** Send the identity token to the newly connected client. */
  async handshake(): Promise<void> {
    await this.db.upsertIdentity(this.identity, this.token);
    this.send<IdentityMessage>({
      type: 'identity_token',
      identity: this.identity,
      token: this.token,
      address: this.address,
    });
  }

  /** Main entry point — called for every raw WebSocket message received. */
  async handleMessage(raw: string): Promise<void> {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      this.sendError('Invalid JSON message', undefined);
      return;
    }

    switch (msg.type) {
      case 'identity_token':
        await this.handleIdentityToken(msg as IdentityTokenMessage);
        break;
      case 'subscribe':
        await this.handleSubscribe(msg as SubscribeMessage);
        break;
      case 'unsubscribe':
        await this.handleUnsubscribe(msg as UnsubscribeMessage);
        break;
      case 'call_reducer':
        await this.handleCallReducer(msg as CallReducerMessage);
        break;
      default: {
        const anyMsg = msg as Record<string, unknown>;
        this.sendError(`Unknown message type: ${anyMsg.type}`, anyMsg.request_id as number | undefined);
        break;
      }
    }
  }

  /** Allow clients to restore a previous session using their stored token. */
  private async handleIdentityToken(msg: IdentityTokenMessage): Promise<void> {
    const existingIdentity = await this.db.findIdentityByToken(msg.token);
    if (existingIdentity) {
      this.identity = existingIdentity;
      this.token = msg.token;
    }
    // Always acknowledge by re-sending identity
    this.send<IdentityMessage>({
      type: 'identity_token',
      identity: this.identity,
      token: this.token,
      address: this.address,
      request_id: msg.request_id,
    });
  }

  private async handleSubscribe(msg: SubscribeMessage): Promise<void> {
    const tables: InitialSubscriptionMessage['database_update']['tables'] = [];

    for (const query of msg.query_strings) {
      try {
        const { rows } = await this.subscriptions.subscribe(query);
        tables.push({
          table_name: extractTableName(query),
          inserts: rows,
          deletes: [],
          num_rows: rows.length,
        });
      } catch (err) {
        this.sendError((err as Error).message, msg.request_id);
        return;
      }
    }

    this.send<InitialSubscriptionMessage>({
      type: 'initial_subscription',
      request_id: msg.request_id,
      database_update: { tables },
    });
  }

  private handleUnsubscribe(msg: UnsubscribeMessage): void {
    for (const query of msg.query_strings) {
      this.subscriptions.unsubscribe(query);
    }
  }

  private async handleCallReducer(msg: CallReducerMessage): Promise<void> {
    if (!this.module) {
      this.sendError('No module loaded on this server', msg.request_id);
      return;
    }

    const result = await this.runner.run(
      this.module,
      msg.reducer,
      msg.args ?? [],
      this.identity,
      this.address,
    );

    // Compute subscription diffs after the reducer ran
    const diffs = await this.subscriptions.computeDiff();

    const update: TransactionUpdateMessage = {
      type: 'transaction_update',
      request_id: msg.request_id,
      reducer: msg.reducer,
      status: result.ok ? 'committed' : 'failed',
      database_update: { tables: diffs },
      ...(result.error ? { error: result.error } : {}),
    };

    this.send(update);
  }

  /** Called by the server after any external reducer triggers a DB change. */
  async pushDiff(): Promise<void> {
    const diffs = await this.subscriptions.computeDiff();
    if (diffs.length === 0) return;

    this.send<TransactionUpdateMessage>({
      type: 'transaction_update',
      reducer: '__server__',
      status: 'committed',
      database_update: { tables: diffs },
    });
  }

  /** Fire onConnect lifecycle hook on the attached module. */
  async notifyConnect(): Promise<void> {
    if (!this.module) return;
    await this.runner.runOnConnect(this.module, this.identity, this.address);
  }

  /** Fire onDisconnect lifecycle hook on the attached module. */
  async notifyDisconnect(): Promise<void> {
    if (!this.module) return;
    await this.runner.runOnDisconnect(this.module, this.identity, this.address);
  }

  private send<T extends ServerMessage>(msg: T): void {
    if (this.ws.readyState === this.ws.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private sendError(message: string, requestId: number | undefined): void {
    const errMsg: ErrorMessage = {
      type: 'error',
      message,
      ...(requestId !== undefined ? { request_id: requestId } : {}),
    };
    this.send(errMsg);
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Generate a unique client identity: 16 cryptographically random bytes
 * encoded as a 32-character lowercase hexadecimal string.
 */
function generateIdentity(): string {
  return randomBytes(16).toString('hex');
}

function extractTableName(query: string): string {
  const m = /\bFROM\s+["']?(\w+)["']?/i.exec(query);
  return m?.[1] ?? 'result';
}
