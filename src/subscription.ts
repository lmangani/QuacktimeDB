import type { QuackDatabase } from './database.js';

export interface Subscription {
  query: string;
  queryHash: string;
  /** Last snapshot: serialised JSON of rows, used for diffing */
  lastSnapshot: string;
  lastRows: Record<string, unknown>[];
}

export interface TableDiff {
  table_name: string;
  inserts: Record<string, unknown>[];
  deletes: Record<string, unknown>[];
  num_rows: number;
}

/**
 * Manages SQL-query subscriptions for a single WebSocket client.
 * After each reducer call, the server calls `computeDiff()` to find
 * changed rows across all subscribed queries and push them to the client.
 */
export class SubscriptionManager {
  private readonly db: QuackDatabase;
  private readonly subs = new Map<string, Subscription>();

  constructor(db: QuackDatabase) {
    this.db = db;
  }

  /**
   * Add a SQL query subscription.
   * Returns the initial rows so the server can send `initial_subscription`.
   */
  async subscribe(
    query: string,
  ): Promise<{ queryHash: string; rows: Record<string, unknown>[] }> {
    const queryHash = hashQuery(query);

    if (this.subs.has(queryHash)) {
      // Already subscribed — return current snapshot
      const sub = this.subs.get(queryHash)!;
      return { queryHash, rows: sub.lastRows };
    }

    let rows: Record<string, unknown>[] = [];
    try {
      rows = await this.db.query<Record<string, unknown>>(query);
    } catch (err) {
      throw new Error(`Subscription query failed: ${(err as Error).message}`);
    }

    this.subs.set(queryHash, {
      query,
      queryHash,
      lastSnapshot: JSON.stringify(rows),
      lastRows: rows,
    });

    return { queryHash, rows };
  }

  /** Remove a subscription by query string. */
  unsubscribe(query: string): void {
    const queryHash = hashQuery(query);
    this.subs.delete(queryHash);
  }

  /**
   * Re-run all subscribed queries and compute row-level diffs.
   * Returns only the subscriptions that actually changed.
   */
  async computeDiff(): Promise<TableDiff[]> {
    const diffs: TableDiff[] = [];

    for (const sub of this.subs.values()) {
      let newRows: Record<string, unknown>[] = [];
      try {
        newRows = await this.db.query<Record<string, unknown>>(sub.query);
      } catch {
        // Query may temporarily fail (e.g. table dropped) — skip silently
        continue;
      }

      const newSnapshot = JSON.stringify(newRows);
      if (newSnapshot === sub.lastSnapshot) continue;

      const diff = diffRows(sub.lastRows, newRows);
      sub.lastSnapshot = newSnapshot;
      sub.lastRows = newRows;

      diffs.push({
        table_name: extractTableName(sub.query),
        inserts: diff.inserts,
        deletes: diff.deletes,
        num_rows: newRows.length,
      });
    }

    return diffs;
  }

  get size(): number {
    return this.subs.size;
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Stable hash for a query string used as a subscription key.
 * Uses FNV-1a (32-bit) — fast, low-collision, and deterministic,
 * appropriate for in-memory deduplication of subscription queries.
 */
function hashQuery(query: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < query.length; i++) {
    h ^= query.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Compute inserted and deleted rows between two snapshots.
 * Uses JSON serialisation for row equality (DuckDB returns plain objects).
 */
function diffRows(
  oldRows: Record<string, unknown>[],
  newRows: Record<string, unknown>[],
): { inserts: Record<string, unknown>[]; deletes: Record<string, unknown>[] } {
  const oldSet = new Set(oldRows.map((r) => JSON.stringify(r)));
  const newSet = new Set(newRows.map((r) => JSON.stringify(r)));

  const inserts = newRows.filter((r) => !oldSet.has(JSON.stringify(r)));
  const deletes = oldRows.filter((r) => !newSet.has(JSON.stringify(r)));

  return { inserts, deletes };
}

/**
 * Attempt to extract the primary table name from a SELECT query.
 * Falls back to the full query hash label if parsing fails.
 */
function extractTableName(query: string): string {
  const m = /\bFROM\s+["']?(\w+)["']?/i.exec(query);
  return m?.[1] ?? 'unknown';
}
