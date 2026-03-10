import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import type { DbClient, TableDefinition, ColumnDefinition } from './types.js';

/**
 * QuackDatabase wraps DuckDB (with optional DuckLake) and provides:
 *  - parameterised query / run helpers using the high-level @duckdb/node-api
 *  - lossless JSON-safe row results via getRowObjectsJson() — handles BIGINT,
 *    TIMESTAMP, INTERVAL and all other DuckDB types without manual conversion
 *  - automatic sequence creation for DEFAULT nextval('…') column expressions
 *  - internal metadata tables for module, reducer, and identity tracking
 *
 * Reference: https://duckdb.org/docs/stable/clients/node_neo/overview
 */
export class QuackDatabase {
  private instance!: DuckDBInstance;
  private conn!: DuckDBConnection;
  private readonly path: string;
  private readonly useDuckLake: boolean;

  constructor(path = ':memory:', useDuckLake = false) {
    this.path = path;
    this.useDuckLake = useDuckLake;
  }

  async initialize(): Promise<void> {
    this.instance = await DuckDBInstance.create(this.path);
    this.conn = await this.instance.connect();

    if (this.useDuckLake) {
      await this.tryLoadDuckLake();
    }

    await this.createMetaTables();
  }

  /** Attempt to load the ducklake extension (non-fatal if unavailable). */
  private async tryLoadDuckLake(): Promise<void> {
    try {
      await this.conn.run('INSTALL ducklake; LOAD ducklake;');
    } catch {
      // DuckLake extension not available in this build — continue without it.
    }
  }

  /** Internal QuacktimeDB metadata tables. */
  private async createMetaTables(): Promise<void> {
    await this.conn.run(`
      CREATE TABLE IF NOT EXISTS __qt_modules (
        name        VARCHAR PRIMARY KEY,
        version     INTEGER DEFAULT 1,
        created_at  TIMESTAMPTZ DEFAULT now(),
        updated_at  TIMESTAMPTZ DEFAULT now()
      )
    `);

    await this.conn.run(`
      CREATE TABLE IF NOT EXISTS __qt_tables (
        module_name  VARCHAR NOT NULL,
        table_name   VARCHAR NOT NULL,
        PRIMARY KEY (module_name, table_name)
      )
    `);

    await this.conn.run(`
      CREATE TABLE IF NOT EXISTS __qt_reducers (
        module_name   VARCHAR NOT NULL,
        reducer_name  VARCHAR NOT NULL,
        PRIMARY KEY (module_name, reducer_name)
      )
    `);

    await this.conn.run(`
      CREATE TABLE IF NOT EXISTS __qt_identities (
        identity    VARCHAR PRIMARY KEY,
        token       VARCHAR UNIQUE NOT NULL,
        created_at  TIMESTAMPTZ DEFAULT now(),
        last_seen   TIMESTAMPTZ DEFAULT now()
      )
    `);

    await this.conn.run(`CREATE SEQUENCE IF NOT EXISTS __qt_reducer_log_seq`);

    await this.conn.run(`
      CREATE TABLE IF NOT EXISTS __qt_reducer_log (
        id          BIGINT DEFAULT nextval('__qt_reducer_log_seq'),
        module_name VARCHAR NOT NULL,
        reducer     VARCHAR NOT NULL,
        identity    VARCHAR NOT NULL,
        status      VARCHAR NOT NULL,
        called_at   TIMESTAMPTZ DEFAULT now(),
        error       VARCHAR
      )
    `);
  }

  // ─── Public query / run helpers ───────────────────────────────────────────

  /**
   * Execute a parameterised SELECT and return rows as JSON-safe plain objects.
   *
   * Uses getRowObjectsJson() which converts every DuckDB type — including
   * BIGINT, TIMESTAMP, INTERVAL, etc. — to a losslessly JSON-serialisable
   * representation, so results can always be passed to JSON.stringify.
   *
   * Placeholders: positional $1, $2, … with values supplied as an array.
   */
  async query<T = Record<string, unknown>>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    const reader = params.length > 0
      ? await this.conn.runAndReadAll(sql, params as Parameters<typeof this.conn.runAndReadAll>[1])
      : await this.conn.runAndReadAll(sql);
    return reader.getRowObjectsJson() as unknown as T[];
  }

  /**
   * Execute a parameterised DML / DDL statement.
   *
   * Placeholders: positional $1, $2, … with values supplied as an array.
   */
  async run(sql: string, params: unknown[] = []): Promise<void> {
    if (params.length > 0) {
      await this.conn.run(sql, params as Parameters<typeof this.conn.run>[1]);
    } else {
      await this.conn.run(sql);
    }
  }

  /**
   * Returns a lightweight DbClient interface scoped to this connection,
   * suitable for injection into reducer contexts.
   */
  createClient(): DbClient {
    return {
      query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
        this.query<T>(sql, params),
      run: (sql: string, params?: unknown[]) => this.run(sql, params),
    };
  }

  // ─── Table registration ───────────────────────────────────────────────────

  /**
   * Create a table in DuckDB from a TableDefinition, idempotently.
   * Auto-creates any sequences referenced in DEFAULT nextval('…') expressions
   * before the table is created.  Records the table in __qt_tables.
   */
  async registerTable(moduleName: string, def: TableDefinition): Promise<void> {
    await this.ensureSequencesForTable(def);

    const columnDefs = this.buildColumnDefs(def);
    const pkClause = this.buildPrimaryKeyClause(def);
    const allDefs = pkClause ? [...columnDefs, pkClause] : columnDefs;

    await this.conn.run(
      `CREATE TABLE IF NOT EXISTS ${quoteIdent(def.name)} (${allDefs.join(', ')})`,
    );

    for (const idx of def.indexes ?? []) {
      const unique = idx.unique ? 'UNIQUE ' : '';
      const idxName = idx.name ?? `${def.name}_${idx.columns.join('_')}_idx`;
      const cols = idx.columns.map((c) => quoteIdent(c)).join(', ');
      await this.conn.run(
        `CREATE ${unique}INDEX IF NOT EXISTS ${quoteIdent(idxName)} ` +
        `ON ${quoteIdent(def.name)} (${cols})`,
      );
    }

    await this.run(
      `INSERT INTO __qt_tables (module_name, table_name) VALUES ($1, $2)
       ON CONFLICT (module_name, table_name) DO NOTHING`,
      [moduleName, def.name],
    );
  }

  /**
   * Scan column definitions for nextval('seq_name') patterns and
   * CREATE SEQUENCE IF NOT EXISTS for each one found.
   * DuckDB requires sequences to exist before they are used in DEFAULT clauses.
   */
  private async ensureSequencesForTable(def: TableDefinition): Promise<void> {
    const seqPattern = /nextval\('([^']+)'\)/gi;
    const seqNames = new Set<string>();

    for (const col of Object.values(def.columns)) {
      const src = typeof col === 'string' ? col : (col.default ?? '');
      let match: RegExpExecArray | null;
      while ((match = seqPattern.exec(src)) !== null) {
        seqNames.add(match[1]);
      }
    }

    for (const seqName of seqNames) {
      await this.conn.run(`CREATE SEQUENCE IF NOT EXISTS ${quoteIdent(seqName)}`);
    }
  }

  private buildColumnDefs(def: TableDefinition): string[] {
    return Object.entries(def.columns).map(([name, col]) =>
      typeof col === 'string'
        ? `${quoteIdent(name)} ${col}`
        : this.columnDefToSql(name, col),
    );
  }

  private columnDefToSql(name: string, col: ColumnDefinition): string {
    let sql = `${quoteIdent(name)} ${col.type}`;
    if (col.primaryKey) sql += ' PRIMARY KEY';
    if (col.autoIncrement) sql += ` DEFAULT nextval('seq_${name}')`;
    if (col.notNull) sql += ' NOT NULL';
    if (col.unique) sql += ' UNIQUE';
    if (col.default !== undefined) sql += ` DEFAULT ${col.default}`;
    return sql;
  }

  private buildPrimaryKeyClause(def: TableDefinition): string | null {
    if (!def.primaryKey) return null;
    const keys = Array.isArray(def.primaryKey) ? def.primaryKey : [def.primaryKey];
    return `PRIMARY KEY (${keys.map(quoteIdent).join(', ')})`;
  }

  // ─── Module metadata ──────────────────────────────────────────────────────

  async upsertModule(name: string): Promise<void> {
    await this.run(
      `INSERT INTO __qt_modules (name) VALUES ($1)
       ON CONFLICT (name) DO UPDATE SET updated_at = now(), version = version + 1`,
      [name],
    );
  }

  async upsertReducer(moduleName: string, reducerName: string): Promise<void> {
    await this.run(
      `INSERT INTO __qt_reducers (module_name, reducer_name) VALUES ($1, $2)
       ON CONFLICT (module_name, reducer_name) DO NOTHING`,
      [moduleName, reducerName],
    );
  }

  async logReducerCall(
    moduleName: string,
    reducer: string,
    identity: string,
    status: 'committed' | 'failed',
    error?: string,
  ): Promise<void> {
    await this.run(
      `INSERT INTO __qt_reducer_log (module_name, reducer, identity, status, error)
       VALUES ($1, $2, $3, $4, $5)`,
      [moduleName, reducer, identity, status, error ?? null],
    );
  }

  // ─── Identity helpers ─────────────────────────────────────────────────────

  async upsertIdentity(identity: string, token: string): Promise<void> {
    await this.run(
      `INSERT INTO __qt_identities (identity, token)
       VALUES ($1, $2)
       ON CONFLICT (identity) DO UPDATE SET last_seen = now()`,
      [identity, token],
    );
  }

  async findIdentityByToken(token: string): Promise<string | null> {
    const rows = await this.query<{ identity: string }>(
      `SELECT identity FROM __qt_identities WHERE token = $1 LIMIT 1`,
      [token],
    );
    return rows[0]?.identity ?? null;
  }

  // ─── Utility ──────────────────────────────────────────────────────────────

  /** Return the full list of user-defined (non-meta) table names. */
  async listUserTables(): Promise<string[]> {
    const rows = await this.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'main'
         AND table_name NOT LIKE '__qt_%'
       ORDER BY table_name`,
    );
    return rows.map((r) => r.table_name);
  }

  async close(): Promise<void> {
    this.conn.closeSync();
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Double-quote a SQL identifier to handle reserved words and special chars. */
function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}
