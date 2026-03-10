/**
 * QuacktimeDB Chat Module
 *
 * A real-time chat application module.
 * Load with: quacktimedb start --module examples/chat/module.js
 */
import type { TableDefinition, ReducerContext, ModuleDefinition } from '../../src/types.js';

// ─── Schema ──────────────────────────────────────────────────────────────────

export const tables: TableDefinition[] = [
  {
    name: 'users',
    columns: {
      identity:   'VARCHAR PRIMARY KEY',
      username:   'VARCHAR NOT NULL',
      online:     'BOOLEAN DEFAULT false',
      joined_at:  'TIMESTAMPTZ DEFAULT now()',
    },
  },
  {
    name: 'messages',
    columns: {
      id:         'BIGINT DEFAULT nextval(\'messages_id_seq\')',
      sender_id:  'VARCHAR NOT NULL',
      text:       'VARCHAR NOT NULL',
      sent_at:    'TIMESTAMPTZ DEFAULT now()',
    },
    primaryKey: 'id',
  },
];

// ─── Reducers ─────────────────────────────────────────────────────────────────

export const reducers: ModuleDefinition['reducers'] = {
  /**
   * Register or update the calling client's username.
   * Also sets their status to online.
   */
  async set_name(ctx: ReducerContext, username: string) {
    if (!username || typeof username !== 'string' || username.trim().length === 0) {
      throw new Error('username must be a non-empty string');
    }
    await ctx.db.run(
      `INSERT INTO users (identity, username, online)
       VALUES (?, ?, true)
       ON CONFLICT (identity) DO UPDATE SET username = excluded.username, online = true`,
      [ctx.identity, username.trim()],
    );
  },

  /**
   * Send a message to the global chat room.
   */
  async send_message(ctx: ReducerContext, text: string) {
    if (!text || typeof text !== 'string' || text.trim().length === 0) {
      throw new Error('message text must be non-empty');
    }
    await ctx.db.run(
      `INSERT INTO messages (sender_id, text) VALUES (?, ?)`,
      [ctx.identity, text.trim()],
    );
  },
};

// ─── Lifecycle ────────────────────────────────────────────────────────────────

export async function onConnect(ctx: ReducerContext): Promise<void> {
  // Mark identity as online (user may not have set a name yet)
  await ctx.db.run(
    `INSERT INTO users (identity, username, online)
     VALUES (?, ?, true)
     ON CONFLICT (identity) DO UPDATE SET online = true`,
    [ctx.identity, `guest_${ctx.identity.slice(0, 6)}`],
  );
}

export async function onDisconnect(ctx: ReducerContext): Promise<void> {
  await ctx.db.run(
    `UPDATE users SET online = false WHERE identity = ?`,
    [ctx.identity],
  );
}
