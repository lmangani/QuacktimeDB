// ─── Column / Table definitions ────────────────────────────────────────────

export interface ColumnDefinition {
  type: string;
  primaryKey?: boolean;
  autoIncrement?: boolean;
  notNull?: boolean;
  default?: string;
  unique?: boolean;
}

export interface IndexDefinition {
  columns: string[];
  unique?: boolean;
  name?: string;
}

export interface TableDefinition {
  name: string;
  /** Map of column name → SQL type string or ColumnDefinition */
  columns: Record<string, string | ColumnDefinition>;
  primaryKey?: string | string[];
  indexes?: IndexDefinition[];
}

// ─── Reducer / Module ───────────────────────────────────────────────────────

/** Minimal database interface exposed inside reducers */
export interface DbClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  run(sql: string, params?: unknown[]): Promise<void>;
}

/** Context injected into every reducer call */
export interface ReducerContext {
  /** Hex identity string of the calling client */
  identity: string;
  /** Remote address of the calling client */
  address: string;
  /** Timestamp of the call in milliseconds since epoch */
  timestamp: number;
  /** Database interface scoped to this call */
  db: DbClient;
}

export type ReducerFn = (ctx: ReducerContext, ...args: unknown[]) => Promise<void> | void;

export interface ModuleDefinition {
  tables: TableDefinition[];
  reducers: Record<string, ReducerFn>;
  /** Called when a new client connects (optional) */
  onConnect?: (ctx: ReducerContext) => Promise<void> | void;
  /** Called when a client disconnects (optional) */
  onDisconnect?: (ctx: ReducerContext) => Promise<void> | void;
}

// ─── Wire protocol — Client → Server ───────────────────────────────────────

export type ClientMessageType =
  | 'call_reducer'
  | 'subscribe'
  | 'unsubscribe'
  | 'identity_token';

export interface BaseClientMessage {
  type: ClientMessageType;
  request_id?: number;
}

export interface CallReducerMessage extends BaseClientMessage {
  type: 'call_reducer';
  reducer: string;
  args: unknown[];
}

export interface SubscribeMessage extends BaseClientMessage {
  type: 'subscribe';
  /** Array of SQL SELECT queries to subscribe to */
  query_strings: string[];
}

export interface UnsubscribeMessage extends BaseClientMessage {
  type: 'unsubscribe';
  query_strings: string[];
}

export interface IdentityTokenMessage extends BaseClientMessage {
  type: 'identity_token';
  token: string;
}

export type ClientMessage =
  | CallReducerMessage
  | SubscribeMessage
  | UnsubscribeMessage
  | IdentityTokenMessage;

// ─── Wire protocol — Server → Client ───────────────────────────────────────

export type ServerMessageType =
  | 'identity_token'
  | 'initial_subscription'
  | 'transaction_update'
  | 'error';

export interface BaseServerMessage {
  type: ServerMessageType;
  request_id?: number;
}

export interface IdentityMessage extends BaseServerMessage {
  type: 'identity_token';
  identity: string;
  token: string;
  address: string;
}

export interface TableRowsDiff {
  table_name: string;
  inserts: Record<string, unknown>[];
  deletes: Record<string, unknown>[];
  num_rows: number;
}

export interface DatabaseUpdate {
  tables: TableRowsDiff[];
}

export interface InitialSubscriptionMessage extends BaseServerMessage {
  type: 'initial_subscription';
  database_update: DatabaseUpdate;
}

export interface TransactionUpdateMessage extends BaseServerMessage {
  type: 'transaction_update';
  status: 'committed' | 'failed';
  reducer: string;
  database_update: DatabaseUpdate;
  error?: string;
}

export interface ErrorMessage extends BaseServerMessage {
  type: 'error';
  message: string;
}

export type ServerMessage =
  | IdentityMessage
  | InitialSubscriptionMessage
  | TransactionUpdateMessage
  | ErrorMessage;

// ─── Server config ─────────────────────────────────────────────────────────

export interface ServerConfig {
  host?: string;
  port?: number;
  /** Path for persistent DuckDB storage. Defaults to ':memory:' */
  dataPath?: string;
  /** Enable DuckLake lakehouse extension */
  duckLake?: boolean;
}
