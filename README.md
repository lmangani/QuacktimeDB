# 🦆 QuacktimeDB

> A relational database that **is** the server — powered by [DuckDB](https://duckdb.org/) + [DuckLake](https://ducklake.select/)

QuacktimeDB lets you upload your application logic directly into the database. Write your schema and business logic as a **module** (a plain TypeScript/JavaScript file), and QuacktimeDB compiles it, runs it inside the database, and **automatically synchronises state to connected clients in real time** over WebSockets.

Clients connect directly to QuacktimeDB — there is no separate application server in between.

---

## Features

| Feature | Description |
|---------|-------------|
| 🦆 **DuckDB core** | Column-oriented OLAP engine with full SQL support |
| 🏔️ **DuckLake ready** | Optional DuckLake lakehouse extension for scalable persistence |
| ⚡ **Real-time push** | Row-level diffs pushed to subscribers after every reducer call |
| 🔌 **WebSocket protocol** | Lightweight JSON protocol — no special client library required |
| 📦 **Module system** | Upload TypeScript/JS files that define tables + reducers |
| 🔐 **Client identity** | Automatic identity + session tokens for every client |
| 🔄 **Lifecycle hooks** | `onConnect` / `onDisconnect` lifecycle reducers |
| 🧩 **TypeScript SDK** | First-class browser + Node.js client SDK |
| 🌐 **REST API** | HTTP endpoints for health, module introspection, and ad-hoc SQL |

---

## Quick Start

```bash
# Install
npm install quacktimedb

# Start the server (in-memory)
npx quacktimedb start --module examples/chat/module.ts --port 3000
```

---

## Architecture

```
┌────────────────────────────────────────────────────────────────┐
│                        QuacktimeDB Server                       │
│                                                                  │
│  ┌──────────────┐   ┌──────────────┐   ┌───────────────────┐  │
│  │ Module Loader │   │ Reducer Runner│   │ Subscription Mgr  │  │
│  │              │   │              │   │                   │  │
│  │ Load tables  │   │ Execute user │   │ SQL query subs    │  │
│  │ and reducers │   │ business     │   │ Row-level diffs   │  │
│  │ from TS/JS   │   │ logic        │   │ Push updates      │  │
│  └──────┬───────┘   └──────┬───────┘   └────────┬──────────┘  │
│         │                  │                     │              │
│         └──────────────────┼─────────────────────┘             │
│                            │                                    │
│                    ┌───────▼────────┐                          │
│                    │   DuckDB Core  │                           │
│                    │ (+ DuckLake)   │                           │
│                    └───────────────┘                           │
│                                                                  │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │                HTTP + WebSocket (Fastify)                 │   │
│  └─────────────────────────────────────────────────────────┘   │
└────────────────────────────────────────────────────────────────┘
          │ WebSocket                        │ REST
     ┌────▼─────┐                      ┌────▼──────┐
     │ Clients  │                      │ Tooling / │
     │ Browser  │                      │ Admin UI  │
     │ Node SDK │                      └───────────┘
     └──────────┘
```

---

## Writing a Module

A QuacktimeDB **module** is a standard ES module that exports:

| Export | Type | Description |
|--------|------|-------------|
| `tables` | `TableDefinition[]` | Schema for the database tables |
| `reducers` | `Record<string, ReducerFn>` | Business logic functions |
| `onConnect` | `ReducerFn` *(optional)* | Called when a client connects |
| `onDisconnect` | `ReducerFn` *(optional)* | Called when a client disconnects |

### Example — Chat Module

```typescript
// my-chat-module.ts
import type { TableDefinition, ReducerContext, ModuleDefinition } from 'quacktimedb';

export const tables: TableDefinition[] = [
  {
    name: 'users',
    columns: {
      identity:  'VARCHAR PRIMARY KEY',
      username:  'VARCHAR NOT NULL',
      online:    'BOOLEAN DEFAULT false',
    },
  },
  {
    name: 'messages',
    columns: {
      id:        "BIGINT DEFAULT nextval('messages_id_seq')",
      sender_id: 'VARCHAR NOT NULL',
      text:      'VARCHAR NOT NULL',
      sent_at:   'TIMESTAMPTZ DEFAULT now()',
    },
    primaryKey: 'id',
  },
];

export const reducers: ModuleDefinition['reducers'] = {
  async set_name(ctx: ReducerContext, username: string) {
    await ctx.db.run(
      `INSERT INTO users (identity, username, online)
       VALUES ($1, $2, true)
       ON CONFLICT (identity) DO UPDATE SET username = excluded.username`,
      [ctx.identity, username],
    );
  },

  async send_message(ctx: ReducerContext, text: string) {
    await ctx.db.run(
      `INSERT INTO messages (sender_id, text) VALUES ($1, $2)`,
      [ctx.identity, text],
    );
  },
};

export async function onConnect(ctx: ReducerContext) {
  await ctx.db.run(
    `INSERT INTO users (identity, username, online) VALUES ($1, $2, true)
     ON CONFLICT (identity) DO UPDATE SET online = true`,
    [ctx.identity, `guest_${ctx.identity.slice(0, 6)}`],
  );
}

export async function onDisconnect(ctx: ReducerContext) {
  await ctx.db.run(
    `UPDATE users SET online = false WHERE identity = $1`,
    [ctx.identity],
  );
}
```

---

## WebSocket Protocol

Clients speak a simple JSON protocol over WebSocket at `/v1/subscribe`.

### Client → Server

| Message type | Fields | Description |
|---|---|---|
| `identity_token` | `token` | Restore a previous session |
| `subscribe` | `query_strings: string[]`, `request_id` | Subscribe to SQL SELECT queries |
| `unsubscribe` | `query_strings: string[]` | Cancel subscriptions |
| `call_reducer` | `reducer`, `args`, `request_id` | Invoke a reducer |

### Server → Client

| Message type | Fields | Description |
|---|---|---|
| `identity_token` | `identity`, `token`, `address` | Sent on connect (or after token restore) |
| `initial_subscription` | `database_update`, `request_id` | Current rows for subscribed queries |
| `transaction_update` | `status`, `reducer`, `database_update`, `request_id` | Result of a reducer call, with row diffs |
| `error` | `message` | Protocol or reducer error |

### Example — Raw WebSocket (browser)

```javascript
const ws = new WebSocket('ws://localhost:3000/v1/subscribe');
let myIdentity;

ws.onmessage = ({ data }) => {
  const msg = JSON.parse(data);

  if (msg.type === 'identity_token') {
    myIdentity = msg.identity;

    // Subscribe to all messages
    ws.send(JSON.stringify({
      type: 'subscribe',
      query_strings: ['SELECT * FROM messages ORDER BY sent_at'],
      request_id: 1,
    }));
  }

  if (msg.type === 'initial_subscription') {
    console.log('Initial rows:', msg.database_update.tables);
  }

  if (msg.type === 'transaction_update') {
    console.log('Update:', msg.database_update.tables);
  }
};

// Call a reducer
ws.send(JSON.stringify({
  type: 'call_reducer',
  reducer: 'send_message',
  args: ['Hello, World!'],
  request_id: 2,
}));
```

---

## TypeScript Client SDK

```typescript
import { connect } from 'quacktimedb/sdk';

const db = await connect('ws://localhost:3000/v1/subscribe');

// Subscribe to a query — callback fires on every update
await db.subscribe(['SELECT * FROM messages ORDER BY sent_at'], (diffs) => {
  for (const table of diffs) {
    console.log(`[${table.table_name}] +${table.inserts.length} -${table.deletes.length}`);
  }
});

// Call a reducer
const result = await db.call('send_message', ['Hello from the SDK!']);
console.log(result.ok ? 'Committed' : `Failed: ${result.error}`);

// Close
db.close();
```

---

## HTTP API

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/` | Health check + loaded modules + connection count |
| `GET` | `/modules` | List loaded modules with their tables and reducers |
| `POST` | `/query` | Run an arbitrary SQL query (body: `{"sql": "..."}`) |
| `WS` | `/v1/subscribe` | WebSocket endpoint for real-time clients |

---

## CLI Reference

```
quacktimedb start [options]

Options:
  --module  <path>    Path to a JS/TS module file (tables + reducers)
  --port    <n>       Port to listen on          (default: 3000)
  --host    <host>    Host to bind to            (default: 0.0.0.0)
  --data    <path>    DuckDB data file path       (default: :memory:)
  --ducklake          Enable DuckLake extension  (default: false)
  --help              Show help
```

---

## Programmatic Usage

```typescript
import { QuacktimeServer } from 'quacktimedb';

const server = new QuacktimeServer({
  port: 3000,
  dataPath: './mydb.duckdb',   // or ':memory:'
  duckLake: false,
});

await server.start();

// Load a module from a file
await server.loadModuleFromFile('./my-module.js');

// Or define one inline
await server.loadModule('myapp', {
  tables: [
    { name: 'items', columns: { id: 'INTEGER PRIMARY KEY', name: 'VARCHAR' } },
  ],
  reducers: {
    async add_item(ctx, id, name) {
      await ctx.db.run('INSERT INTO items VALUES ($1, $2)', [id, name]);
    },
  },
});

console.log('QuacktimeDB running at', server.url);
```

---

## Examples

### Chat App

```bash
npx quacktimedb start --module examples/chat/module.ts --port 3000
# Open examples/chat/index.html in your browser
```

### Todo App

```bash
npx quacktimedb start --module examples/todo/module.ts --port 3000
# Open examples/todo/index.html in your browser
```

---

## Project Structure

```
QuacktimeDB/
├── src/
│   ├── index.ts              # Public API exports
│   ├── types.ts              # Shared TypeScript types and wire protocol
│   ├── database.ts           # DuckDB/DuckLake abstraction layer
│   ├── module-loader.ts      # Module loading and table registration
│   ├── reducer-runner.ts     # Reducer execution with error handling
│   ├── subscription.ts       # SQL subscription + row-level diffing
│   ├── client-session.ts     # Per-client WebSocket session
│   ├── server.ts             # Fastify HTTP + WebSocket server
│   ├── sdk/
│   │   ├── index.ts          # Client SDK entry point
│   │   ├── connection.ts     # WebSocket connection abstraction
│   │   └── types.ts          # SDK-specific types
│   └── bin/
│       └── quacktimedb.ts    # CLI entry point
├── examples/
│   ├── chat/
│   │   ├── module.ts         # Chat schema + reducers
│   │   └── index.html        # Browser chat client
│   └── todo/
│       ├── module.ts         # Todo schema + reducers
│       └── index.html        # Browser todo client
└── tests/
    ├── database.test.ts      # DuckDB abstraction tests
    ├── module-loader.test.ts # Module loading tests
    ├── subscription.test.ts  # Subscription / diff tests
    └── server.test.ts        # HTTP + WebSocket integration tests
```

---

## Development

```bash
# Install dependencies
npm install

# Run tests
npm test

# Build
npm run build

# Start with live reload (tsx)
npm run dev -- start --module examples/chat/module.ts
```

---

## How It Works

1. **Module upload** — you define tables and reducers in a TypeScript file and pass it to `quacktimedb start --module`.
2. **Schema creation** — QuacktimeDB parses the `tables` export and runs `CREATE TABLE IF NOT EXISTS` for each table in DuckDB.
3. **Client connect** — a WebSocket client connects to `/v1/subscribe` and receives a unique identity + session token.
4. **Subscriptions** — clients send SQL SELECT queries; the server stores them and immediately returns the current rows.
5. **Reducer calls** — clients send `call_reducer` messages; the server looks up the function, injects a context with the caller's identity, and executes it inside DuckDB.
6. **Real-time push** — after each reducer call the server re-runs all subscribed queries, computes row-level diffs (inserts + deletes), and pushes them to the calling client. Other clients with overlapping subscriptions receive diffs on the next reducer call.

---

## License

MIT
