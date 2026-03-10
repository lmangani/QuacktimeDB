import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { QuackDatabase } from '../src/database.js';
import { ModuleLoader } from '../src/module-loader.js';
import type { ModuleDefinition, ReducerContext } from '../src/types.js';

function makeMinimalModule(extra: Partial<ModuleDefinition> = {}): ModuleDefinition {
  return {
    tables: [
      {
        name: 'things',
        columns: { id: 'INTEGER PRIMARY KEY', value: 'VARCHAR' },
      },
    ],
    reducers: {
      noop: async (_ctx: ReducerContext) => {},
    },
    ...extra,
  };
}

describe('ModuleLoader', () => {
  let db: QuackDatabase;
  let loader: ModuleLoader;

  beforeEach(async () => {
    db = new QuackDatabase(':memory:');
    await db.initialize();
    loader = new ModuleLoader(db);
  });

  afterEach(async () => {
    await db.close();
  });

  it('loads a module from an inline definition', async () => {
    const mod = await loader.loadFromDefinition('mymod', makeMinimalModule());
    expect(mod.name).toBe('mymod');
    expect(mod.tables).toHaveLength(1);
    expect(mod.reducers.has('noop')).toBe(true);
  });

  it('creates the user table in DuckDB', async () => {
    await loader.loadFromDefinition('mymod', makeMinimalModule());
    const tables = await db.listUserTables();
    expect(tables).toContain('things');
  });

  it('records the module in __qt_modules', async () => {
    await loader.loadFromDefinition('mymod', makeMinimalModule());
    const rows = await db.query<{ name: string }>(
      `SELECT name FROM __qt_modules WHERE name = 'mymod'`,
    );
    expect(rows).toHaveLength(1);
  });

  it('records reducers in __qt_reducers', async () => {
    await loader.loadFromDefinition('mymod', makeMinimalModule());
    const rows = await db.query<{ reducer_name: string }>(
      `SELECT reducer_name FROM __qt_reducers WHERE module_name = 'mymod'`,
    );
    expect(rows.map((r) => r.reducer_name)).toContain('noop');
  });

  it('throws if tables is missing', async () => {
    await expect(
      loader.loadFromDefinition('bad', { reducers: {} } as unknown as ModuleDefinition),
    ).rejects.toThrow(/tables/);
  });

  it('throws if reducers is missing', async () => {
    await expect(
      loader.loadFromDefinition('bad', {
        tables: [],
        reducers: undefined,
      } as unknown as ModuleDefinition),
    ).rejects.toThrow(/reducers/);
  });

  it('throws if a reducer value is not a function', async () => {
    await expect(
      loader.loadFromDefinition('bad', {
        tables: [],
        reducers: { bad: 'not a function' as unknown as ModuleDefinition['reducers']['bad'] },
      }),
    ).rejects.toThrow(/function/);
  });

  it('get() retrieves a loaded module', async () => {
    await loader.loadFromDefinition('mymod', makeMinimalModule());
    expect(loader.get('mymod')).toBeDefined();
    expect(loader.get('other')).toBeUndefined();
  });

  it('getDefault() returns the first loaded module', async () => {
    await loader.loadFromDefinition('first', makeMinimalModule());
    const def = loader.getDefault();
    expect(def?.name).toBe('first');
  });

  it('supports multiple tables in a module', async () => {
    const mod = makeMinimalModule();
    mod.tables.push({ name: 'others', columns: { id: 'INTEGER PRIMARY KEY' } });
    await loader.loadFromDefinition('multi', mod);
    const tables = await db.listUserTables();
    expect(tables).toContain('things');
    expect(tables).toContain('others');
  });
});
