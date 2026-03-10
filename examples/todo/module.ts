/**
 * QuacktimeDB Todo Module
 *
 * A collaborative todo-list application module.
 * Load with: quacktimedb start --module examples/todo/module.js
 */
import type { TableDefinition, ReducerContext, ModuleDefinition } from '../../src/types.js';

// ─── Schema ──────────────────────────────────────────────────────────────────

export const tables: TableDefinition[] = [
  {
    name: 'todos',
    columns: {
      id:          'BIGINT DEFAULT nextval(\'todos_id_seq\')',
      text:        'VARCHAR NOT NULL',
      completed:   'BOOLEAN DEFAULT false',
      owner_id:    'VARCHAR NOT NULL',
      created_at:  'TIMESTAMPTZ DEFAULT now()',
      updated_at:  'TIMESTAMPTZ DEFAULT now()',
    },
    primaryKey: 'id',
  },
];

// ─── Reducers ─────────────────────────────────────────────────────────────────

export const reducers: ModuleDefinition['reducers'] = {
  /** Add a new todo item. */
  async add_todo(ctx: ReducerContext, text: string) {
    if (!text || typeof text !== 'string' || text.trim().length === 0) {
      throw new Error('text must be non-empty');
    }
    await ctx.db.run(
      `INSERT INTO todos (text, owner_id) VALUES (?, ?)`,
      [text.trim(), ctx.identity],
    );
  },

  /** Toggle completed status of a todo. */
  async toggle_todo(ctx: ReducerContext, id: number) {
    if (typeof id !== 'number') throw new Error('id must be a number');
    await ctx.db.run(
      `UPDATE todos SET completed = NOT completed, updated_at = now() WHERE id = ?`,
      [id],
    );
  },

  /** Delete a todo by id. Only the owner can delete their own todos. */
  async delete_todo(ctx: ReducerContext, id: number) {
    if (typeof id !== 'number') throw new Error('id must be a number');
    await ctx.db.run(
      `DELETE FROM todos WHERE id = ? AND owner_id = ?`,
      [id, ctx.identity],
    );
  },

  /** Delete all completed todos owned by the caller. */
  async clear_completed(ctx: ReducerContext) {
    await ctx.db.run(
      `DELETE FROM todos WHERE completed = true AND owner_id = ?`,
      [ctx.identity],
    );
  },
};
