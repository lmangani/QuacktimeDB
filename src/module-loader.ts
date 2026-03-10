import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import type { ModuleDefinition, TableDefinition, ReducerFn } from './types.js';
import type { QuackDatabase } from './database.js';

export interface RegisteredModule {
  name: string;
  tables: TableDefinition[];
  reducers: Map<string, ReducerFn>;
  onConnect?: ModuleDefinition['onConnect'];
  onDisconnect?: ModuleDefinition['onDisconnect'];
}

/**
 * Loads a QuacktimeDB module from a JS/TS file path (or an inline definition),
 * validates its structure, registers tables in DuckDB, and stores reducer refs.
 */
export class ModuleLoader {
  private readonly db: QuackDatabase;
  private readonly modules = new Map<string, RegisteredModule>();

  constructor(db: QuackDatabase) {
    this.db = db;
  }

  /**
   * Load a module from a file path.
   * The file must export `tables` and `reducers` (and optionally lifecycle hooks).
   */
  async loadFromFile(filePath: string): Promise<RegisteredModule> {
    const absolutePath = resolve(filePath);
    const fileUrl = pathToFileURL(absolutePath).href;

    let raw: unknown;
    try {
      raw = await import(fileUrl);
    } catch (err) {
      throw new Error(`Failed to import module file "${filePath}": ${(err as Error).message}`);
    }

    const mod = raw as Record<string, unknown>;
    const name = this.deriveName(absolutePath);
    return this.loadFromDefinition(name, {
      tables: mod.tables as TableDefinition[],
      reducers: mod.reducers as Record<string, ReducerFn>,
      onConnect: mod.onConnect as ModuleDefinition['onConnect'],
      onDisconnect: mod.onDisconnect as ModuleDefinition['onDisconnect'],
    });
  }

  /**
   * Load a module from an inline ModuleDefinition object.
   * Useful for testing and programmatic usage.
   */
  async loadFromDefinition(
    name: string,
    def: ModuleDefinition,
  ): Promise<RegisteredModule> {
    this.validateDefinition(name, def);

    // Register in DB metadata
    await this.db.upsertModule(name);

    // Create tables
    for (const table of def.tables) {
      await this.db.registerTable(name, table);
    }

    // Register reducers
    const reducerMap = new Map<string, ReducerFn>();
    for (const [reducerName, fn] of Object.entries(def.reducers)) {
      reducerMap.set(reducerName, fn);
      await this.db.upsertReducer(name, reducerName);
    }

    const registered: RegisteredModule = {
      name,
      tables: def.tables,
      reducers: reducerMap,
      onConnect: def.onConnect,
      onDisconnect: def.onDisconnect,
    };

    this.modules.set(name, registered);
    return registered;
  }

  get(name: string): RegisteredModule | undefined {
    return this.modules.get(name);
  }

  getAll(): RegisteredModule[] {
    return Array.from(this.modules.values());
  }

  /** Return the first loaded module (convenience for single-module deployments). */
  getDefault(): RegisteredModule | undefined {
    return this.modules.values().next().value;
  }

  private validateDefinition(name: string, def: ModuleDefinition): void {
    if (!def.tables || !Array.isArray(def.tables)) {
      throw new Error(`Module "${name}" must export a "tables" array`);
    }
    if (!def.reducers || typeof def.reducers !== 'object') {
      throw new Error(`Module "${name}" must export a "reducers" object`);
    }
    for (const table of def.tables) {
      if (!table.name || typeof table.name !== 'string') {
        throw new Error(`Module "${name}" has a table with a missing or invalid "name"`);
      }
      if (!table.columns || typeof table.columns !== 'object') {
        throw new Error(`Table "${table.name}" in module "${name}" must have a "columns" object`);
      }
    }
    for (const [reducerName, fn] of Object.entries(def.reducers)) {
      if (typeof fn !== 'function') {
        throw new Error(`Reducer "${reducerName}" in module "${name}" must be a function`);
      }
    }
  }

  private deriveName(filePath: string): string {
    return filePath
      .replace(/\\/g, '/')
      .split('/')
      .pop()!
      .replace(/\.(js|mjs|cjs|ts)$/, '');
  }
}
