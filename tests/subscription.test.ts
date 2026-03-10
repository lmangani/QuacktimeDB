import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { QuackDatabase } from '../src/database.js';
import { SubscriptionManager } from '../src/subscription.js';

describe('SubscriptionManager', () => {
  let db: QuackDatabase;
  let mgr: SubscriptionManager;

  beforeEach(async () => {
    db = new QuackDatabase(':memory:');
    await db.initialize();
    // Create a sample table
    await db.registerTable('test', {
      name: 'notes',
      columns: { id: 'INTEGER PRIMARY KEY', body: 'VARCHAR' },
    });
    mgr = new SubscriptionManager(db);
  });

  afterEach(async () => {
    await db.close();
  });

  it('subscribes and returns initial rows (empty)', async () => {
    const { rows } = await mgr.subscribe('SELECT * FROM notes');
    expect(rows).toHaveLength(0);
  });

  it('detects inserted rows in computeDiff', async () => {
    await mgr.subscribe('SELECT * FROM notes');
    await db.run('INSERT INTO notes VALUES (1, ?)', ['hello']);
    const diffs = await mgr.computeDiff();
    expect(diffs).toHaveLength(1);
    expect(diffs[0].inserts).toHaveLength(1);
    expect(diffs[0].inserts[0].body).toBe('hello');
    expect(diffs[0].deletes).toHaveLength(0);
  });

  it('detects deleted rows in computeDiff', async () => {
    await db.run('INSERT INTO notes VALUES (1, ?)', ['hello']);
    await mgr.subscribe('SELECT * FROM notes');
    await db.run('DELETE FROM notes WHERE id = 1');
    const diffs = await mgr.computeDiff();
    expect(diffs[0].deletes).toHaveLength(1);
    expect(diffs[0].inserts).toHaveLength(0);
  });

  it('returns no diffs when data is unchanged', async () => {
    await db.run('INSERT INTO notes VALUES (1, ?)', ['hello']);
    await mgr.subscribe('SELECT * FROM notes');
    const diffs = await mgr.computeDiff();
    expect(diffs).toHaveLength(0);
  });

  it('increments num_rows correctly', async () => {
    await mgr.subscribe('SELECT * FROM notes');
    await db.run('INSERT INTO notes VALUES (1, ?)', ['a']);
    await db.run('INSERT INTO notes VALUES (2, ?)', ['b']);
    const diffs = await mgr.computeDiff();
    expect(diffs[0].num_rows).toBe(2);
  });

  it('unsubscribes from a query', async () => {
    const query = 'SELECT * FROM notes';
    await mgr.subscribe(query);
    expect(mgr.size).toBe(1);
    mgr.unsubscribe(query);
    expect(mgr.size).toBe(0);
  });

  it('does not duplicate subscription for the same query', async () => {
    const query = 'SELECT * FROM notes';
    await mgr.subscribe(query);
    await mgr.subscribe(query);
    expect(mgr.size).toBe(1);
  });
});
