import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { QuackDatabase } from '../src/database.js';

describe('QuackDatabase', () => {
  let db: QuackDatabase;

  beforeEach(async () => {
    db = new QuackDatabase(':memory:');
    await db.initialize();
  });

  afterEach(async () => {
    await db.close();
  });

  it('initialises metadata tables', async () => {
    const rows = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_name LIKE '__qt_%' ORDER BY table_name`,
    );
    const names = rows.map((r) => r.table_name);
    expect(names).toContain('__qt_modules');
    expect(names).toContain('__qt_tables');
    expect(names).toContain('__qt_reducers');
    expect(names).toContain('__qt_identities');
    expect(names).toContain('__qt_reducer_log');
  });

  it('registers a user table from a definition', async () => {
    await db.registerTable('test_module', {
      name: 'widgets',
      columns: {
        id:   'INTEGER PRIMARY KEY',
        name: 'VARCHAR NOT NULL',
      },
    });

    const tables = await db.listUserTables();
    expect(tables).toContain('widgets');
  });

  it('upserts and retrieves identities', async () => {
    await db.upsertIdentity('abc123', 'token-xyz');
    const found = await db.findIdentityByToken('token-xyz');
    expect(found).toBe('abc123');
  });

  it('returns null for unknown token', async () => {
    const found = await db.findIdentityByToken('no-such-token');
    expect(found).toBeNull();
  });

  it('runs arbitrary SQL queries', async () => {
    const rows = await db.query<{ v: number }>('SELECT 42 AS v');
    expect(rows[0].v).toBe(42);
  });

  it('runs INSERT and SELECT', async () => {
    await db.registerTable('test_module', {
      name: 'items',
      columns: { id: 'INTEGER PRIMARY KEY', label: 'VARCHAR' },
    });
    await db.run('INSERT INTO items VALUES (1, ?)', ['hello']);
    const rows = await db.query<{ id: number; label: string }>('SELECT * FROM items');
    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe('hello');
  });

  it('logs reducer calls', async () => {
    await db.logReducerCall('mod', 'my_reducer', 'id1', 'committed');
    const rows = await db.query<{ status: string }>(
      `SELECT status FROM __qt_reducer_log WHERE reducer = 'my_reducer'`,
    );
    expect(rows[0].status).toBe('committed');
  });

  it('records module metadata on upsert', async () => {
    await db.upsertModule('my_module');
    const rows = await db.query<{ name: string }>(
      `SELECT name FROM __qt_modules WHERE name = 'my_module'`,
    );
    expect(rows).toHaveLength(1);
  });

  it('createClient exposes query and run', async () => {
    const client = db.createClient();
    const rows = await client.query<{ n: number }>('SELECT 1 AS n');
    expect(rows[0].n).toBe(1);
    // run should not throw
    await expect(client.run('SELECT 1')).resolves.toBeUndefined();
  });
});
