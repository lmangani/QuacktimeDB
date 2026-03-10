import Fastify from 'fastify';
import FastifyWebSocket from '@fastify/websocket';
import type { FastifyInstance } from 'fastify';
import { QuackDatabase } from './database.js';
import { ModuleLoader } from './module-loader.js';
import { ClientSession } from './client-session.js';
import type { ServerConfig, ModuleDefinition } from './types.js';

/**
 * QuacktimeDB Server
 *
 * Lifecycle:
 *  1. Instantiate with optional config
 *  2. Call `start()` to bring the server up
 *  3. Call `loadModule()` (path or inline definition) to register app logic
 *  4. Clients connect via WebSocket and interact through the protocol
 *  5. Call `stop()` to shut down gracefully
 */
export class QuacktimeServer {
  private readonly config: Required<ServerConfig>;
  private fastify!: FastifyInstance;
  readonly db: QuackDatabase;
  private loader!: ModuleLoader;
  private readonly sessions = new Set<ClientSession>();

  constructor(config: ServerConfig = {}) {
    this.config = {
      host: config.host ?? '0.0.0.0',
      port: config.port ?? 3000,
      dataPath: config.dataPath ?? ':memory:',
      duckLake: config.duckLake ?? false,
    };
    this.db = new QuackDatabase(this.config.dataPath, this.config.duckLake);
  }

  /** Bring the server online. */
  async start(): Promise<void> {
    await this.db.initialize();
    this.loader = new ModuleLoader(this.db);

    this.fastify = Fastify({ logger: false });
    await this.fastify.register(FastifyWebSocket);

    this.registerRoutes();

    await this.fastify.listen({
      host: this.config.host,
      port: this.config.port,
    });
  }

  /** Load application logic from a file path. */
  async loadModuleFromFile(filePath: string): Promise<void> {
    await this.loader.loadFromFile(filePath);
  }

  /** Load application logic from an inline definition (handy for testing). */
  async loadModule(name: string, def: ModuleDefinition): Promise<void> {
    await this.loader.loadFromDefinition(name, def);
  }

  /** Return the server's base URL (http://host:port). */
  get url(): string {
    const addr = this.fastify.server.address();
    if (!addr || typeof addr === 'string') return `http://${this.config.host}:${this.config.port}`;
    return `http://${addr.address === '0.0.0.0' ? '127.0.0.1' : addr.address}:${addr.port}`;
  }

  /** Shutdown. */
  async stop(): Promise<void> {
    await this.fastify.close();
    await this.db.close();
  }

  // ─── Routes ─────────────────────────────────────────────────────────────────

  private registerRoutes(): void {
    // ── Health / info ──────────────────────────────────────────────────────────
    this.fastify.get('/', async (_req, reply) => {
      const tables = await this.db.listUserTables();
      const mods = this.loader.getAll().map((m) => ({
        name: m.name,
        tables: m.tables.map((t) => t.name),
        reducers: Array.from(m.reducers.keys()),
      }));
      return reply.send({
        name: 'QuacktimeDB',
        version: '0.1.0',
        description:
          'A relational database that is also a server — powered by DuckDB + DuckLake',
        modules: mods,
        tables,
        connections: this.sessions.size,
      });
    });

    // ── Module info ────────────────────────────────────────────────────────────
    this.fastify.get('/modules', async (_req, reply) => {
      const mods = this.loader.getAll().map((m) => ({
        name: m.name,
        tables: m.tables.map((t) => ({
          name: t.name,
          columns: t.columns,
        })),
        reducers: Array.from(m.reducers.keys()),
      }));
      return reply.send(mods);
    });

    // ── SQL query endpoint (for debugging/tooling) ─────────────────────────────
    this.fastify.post<{ Body: { sql: string } }>(
      '/query',
      {
        schema: {
          body: {
            type: 'object',
            required: ['sql'],
            properties: { sql: { type: 'string' } },
          },
        },
      },
      async (req, reply) => {
        try {
          const rows = await this.db.query(req.body.sql);
          return reply.send({ rows });
        } catch (err) {
          return reply.status(400).send({ error: (err as Error).message });
        }
      },
    );

    // ── WebSocket endpoint ─────────────────────────────────────────────────────
    this.fastify.get('/v1/subscribe', { websocket: true }, (socket, req) => {
      const address =
        (req.headers['x-forwarded-for'] as string | undefined) ??
        req.socket.remoteAddress ??
        'unknown';

      const session = new ClientSession(socket, this.db, address);

      // Attach the default (first) loaded module, if any
      const mod = this.loader.getDefault();
      if (mod) session.attachModule(mod);

      this.sessions.add(session);

      // Kick off the handshake (non-blocking)
      session.handshake().then(() => session.notifyConnect()).catch(() => {});

      socket.on('message', (data: Buffer | string) => {
        session.handleMessage(data.toString()).catch(() => {});
      });

      socket.on('close', () => {
        session.notifyDisconnect().catch(() => {}).finally(() => {
          this.sessions.delete(session);
        });
      });

      socket.on('error', () => {
        this.sessions.delete(session);
      });
    });
  }

  /**
   * Broadcast a raw diff to all connected clients whose subscriptions
   * include the affected tables (used for server-initiated pushes).
   */
  async broadcastDiff(): Promise<void> {
    for (const session of this.sessions) {
      await session.pushDiff().catch(() => {});
    }
  }
}
