import type { TableRowsDiff, DatabaseUpdate } from '../types.js';

export type SubscriptionCallback = (diff: TableRowsDiff[]) => void;

export interface ReducerResult {
  ok: boolean;
  error?: string;
  reducer: string;
  tables: TableRowsDiff[];
}

export interface ConnectionOptions {
  /** Called once the identity handshake is complete */
  onIdentity?: (identity: string, token: string) => void;
  /** Called on any error message from the server */
  onError?: (message: string) => void;
  /** Called when the connection closes */
  onClose?: () => void;
}

// Re-export for convenience
export type { TableRowsDiff, DatabaseUpdate };
