import type { QuackDatabase } from './database.js';
import type { RegisteredModule } from './module-loader.js';
import type { ReducerContext } from './types.js';

/**
 * Executes reducer functions defined in loaded modules.
 * Wraps execution in try/catch and logs outcomes to __qt_reducer_log.
 */
export class ReducerRunner {
  private readonly db: QuackDatabase;

  constructor(db: QuackDatabase) {
    this.db = db;
  }

  /**
   * Call a reducer by name on the given module.
   * @returns An object describing whether the call succeeded.
   */
  async run(
    module: RegisteredModule,
    reducerName: string,
    args: unknown[],
    identity: string,
    address: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const fn = module.reducers.get(reducerName);
    if (!fn) {
      const error = `Unknown reducer "${reducerName}" in module "${module.name}"`;
      await this.db.logReducerCall(module.name, reducerName, identity, 'failed', error);
      return { ok: false, error };
    }

    const ctx: ReducerContext = {
      identity,
      address,
      timestamp: Date.now(),
      db: this.db.createClient(),
    };

    try {
      await fn(ctx, ...args);
      await this.db.logReducerCall(module.name, reducerName, identity, 'committed');
      return { ok: true };
    } catch (err) {
      const error = (err as Error).message ?? String(err);
      await this.db.logReducerCall(module.name, reducerName, identity, 'failed', error);
      return { ok: false, error };
    }
  }

  /**
   * Fire the optional onConnect lifecycle hook on a module.
   */
  async runOnConnect(
    module: RegisteredModule,
    identity: string,
    address: string,
  ): Promise<void> {
    if (!module.onConnect) return;
    const ctx: ReducerContext = {
      identity,
      address,
      timestamp: Date.now(),
      db: this.db.createClient(),
    };
    try {
      await module.onConnect(ctx);
    } catch {
      // Lifecycle errors are non-fatal
    }
  }

  /**
   * Fire the optional onDisconnect lifecycle hook on a module.
   */
  async runOnDisconnect(
    module: RegisteredModule,
    identity: string,
    address: string,
  ): Promise<void> {
    if (!module.onDisconnect) return;
    const ctx: ReducerContext = {
      identity,
      address,
      timestamp: Date.now(),
      db: this.db.createClient(),
    };
    try {
      await module.onDisconnect(ctx);
    } catch {
      // Lifecycle errors are non-fatal
    }
  }
}
