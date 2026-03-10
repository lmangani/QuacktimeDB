import { createConnection, type ClientConnection } from './connection.js';
export type { ClientConnection } from './connection.js';
export type {
  SubscriptionCallback,
  ReducerResult,
  ConnectionOptions,
} from './types.js';

/**
 * QuacktimeDB Browser / Node.js client SDK.
 *
 * @example
 * ```ts
 * import { connect } from 'quacktimedb/sdk';
 *
 * const db = await connect('ws://localhost:3000/v1/subscribe');
 * await db.subscribe(['SELECT * FROM messages'], (diff) => {
 *   console.log('New data:', diff);
 * });
 * await db.call('send_message', ['hello world']);
 * ```
 */
export async function connect(
  url: string,
  token?: string,
): Promise<ClientConnection> {
  return createConnection(url, token);
}
