import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { QuacktimeServer } from '../src/server.js';
import type { ModuleDefinition, ReducerContext } from '../src/types.js';

const chatModule: ModuleDefinition = {
  tables: [
    {
      name: 'posts',
      columns: {
        id:   'INTEGER PRIMARY KEY',
        text: 'VARCHAR NOT NULL',
        author_id: 'VARCHAR NOT NULL',
      },
    },
  ],
  reducers: {
    async add_post(ctx: ReducerContext, id: number, text: string) {
      await ctx.db.run(
        'INSERT INTO posts VALUES (?, ?, ?)',
        [id, text, ctx.identity],
      );
    },
  },
};

describe('QuacktimeServer', () => {
  let server: QuacktimeServer;

  beforeEach(async () => {
    server = new QuacktimeServer({ port: 0 }); // port 0 = random available port
    await server.start();
    await server.loadModule('chat', chatModule);
  });

  afterEach(async () => {
    await server.stop();
  });

  it('exposes a health endpoint', async () => {
    const res = await fetch(`${server.url}/`);
    expect(res.ok).toBe(true);
    const body = await res.json() as { name: string; modules: unknown[] };
    expect(body.name).toBe('QuacktimeDB');
    expect(body.modules).toHaveLength(1);
  });

  it('lists modules at /modules', async () => {
    const res = await fetch(`${server.url}/modules`);
    expect(res.ok).toBe(true);
    const body = await res.json() as Array<{ name: string; reducers: string[] }>;
    expect(body[0].name).toBe('chat');
    expect(body[0].reducers).toContain('add_post');
  });

  it('executes SQL via /query', async () => {
    const res = await fetch(`${server.url}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: 'SELECT 99 AS v' }),
    });
    expect(res.ok).toBe(true);
    const body = await res.json() as { rows: Array<{ v: number }> };
    expect(body.rows[0].v).toBe(99);
  });

  it('rejects invalid SQL via /query', async () => {
    const res = await fetch(`${server.url}/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: 'NOT VALID SQL !!!' }),
    });
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(typeof body.error).toBe('string');
  });

  it('WebSocket: receives identity on connect', async () => {
    const wsUrl = server.url.replace('http', 'ws') + '/v1/subscribe';
    const ws = new WebSocket(wsUrl);

    const identityMsg = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timeout')), 5000);
      ws.addEventListener('message', (ev) => {
        clearTimeout(t);
        resolve(JSON.parse(ev.data as string) as Record<string, unknown>);
      });
      ws.addEventListener('error', () => reject(new Error('WS Error')));
    });

    ws.close();
    expect(identityMsg.type).toBe('identity_token');
    expect(typeof identityMsg.identity).toBe('string');
    expect(typeof identityMsg.token).toBe('string');
  });

  it('WebSocket: subscribe returns initial_subscription', async () => {
    const wsUrl = server.url.replace('http', 'ws') + '/v1/subscribe';
    const ws = new WebSocket(wsUrl);

    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timeout')), 5000);
      let gotIdentity = false;
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data as string) as Record<string, unknown>;
        if (msg.type === 'identity_token' && !gotIdentity) {
          gotIdentity = true;
          ws.send(JSON.stringify({
            type: 'subscribe',
            query_strings: ['SELECT * FROM posts'],
            request_id: 1,
          }));
        } else if (msg.type === 'initial_subscription') {
          clearTimeout(t);
          ws.close();
          expect(msg.request_id).toBe(1);
          resolve();
        }
      });
      ws.addEventListener('error', () => reject(new Error('WS Error')));
    });
  });

  it('WebSocket: call_reducer commits and returns transaction_update', async () => {
    const wsUrl = server.url.replace('http', 'ws') + '/v1/subscribe';
    const ws = new WebSocket(wsUrl);

    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timeout')), 5000);
      let gotIdentity = false;
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data as string) as Record<string, unknown>;
        if (msg.type === 'identity_token' && !gotIdentity) {
          gotIdentity = true;
          ws.send(JSON.stringify({
            type: 'call_reducer',
            reducer: 'add_post',
            args: [1, 'hello world'],
            request_id: 42,
          }));
        } else if (msg.type === 'transaction_update') {
          clearTimeout(t);
          ws.close();
          expect(msg.status).toBe('committed');
          expect(msg.reducer).toBe('add_post');
          expect(msg.request_id).toBe(42);
          resolve();
        }
      });
      ws.addEventListener('error', () => reject(new Error('WS Error')));
    });
  });

  it('WebSocket: unknown reducer returns failed status', async () => {
    const wsUrl = server.url.replace('http', 'ws') + '/v1/subscribe';
    const ws = new WebSocket(wsUrl);

    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timeout')), 5000);
      let gotIdentity = false;
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data as string) as Record<string, unknown>;
        if (msg.type === 'identity_token' && !gotIdentity) {
          gotIdentity = true;
          ws.send(JSON.stringify({
            type: 'call_reducer',
            reducer: 'does_not_exist',
            args: [],
            request_id: 7,
          }));
        } else if (msg.type === 'transaction_update') {
          clearTimeout(t);
          ws.close();
          expect(msg.status).toBe('failed');
          expect(typeof msg.error).toBe('string');
          resolve();
        }
      });
      ws.addEventListener('error', () => reject(new Error('WS Error')));
    });
  });
});
