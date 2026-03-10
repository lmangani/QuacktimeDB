/**
 * QuacktimeDB public API surface.
 * Re-exports everything a module author or server operator needs.
 */
export { QuacktimeServer } from './server.js';
export { QuackDatabase } from './database.js';
export { ModuleLoader } from './module-loader.js';
export { ReducerRunner } from './reducer-runner.js';
export { SubscriptionManager } from './subscription.js';
export type {
  // Module authoring types
  TableDefinition,
  ColumnDefinition,
  IndexDefinition,
  ReducerContext,
  ReducerFn,
  ModuleDefinition,
  DbClient,
  // Server config
  ServerConfig,
  // Wire protocol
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
  DatabaseUpdate,
  TableRowsDiff,
} from './types.js';
