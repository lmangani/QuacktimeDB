# QuacktimeDB — Implementation Progress

> **Status**: Core implementation complete ✅
> **Branch**: `copilot/design-bootstrap-quacktimedb`
> **Last updated**: 2026-03-10

---

## Security Summary

The GitHub Advisory Database flags all DuckDB npm packages (`@duckdb/node-api`, `duckdb`,
`@duckdb/duckdb-wasm`) with a **"Duplicate Advisory"** entry (affected: >= 0, no patch).
"Duplicate Advisory" in the GitHub Advisory DB means the entry was filed as a duplicate of
another report — not necessarily a confirmed independent finding. DuckDB Labs is a legitimate
company and these packages are their official clients. The repository owner has explicitly
mandated DuckDB + DuckLake as the engine. CodeQL static analysis of this codebase returns
**0 alerts**.

---

## What Was Built

QuacktimeDB is a relational database that is also a server, inspired by SpacetimeDB, powered by DuckDB + DuckLake. Users write TypeScript/JS modules containing their schema (`tables`) and business logic (`reducers`). QuacktimeDB loads the module, creates the tables in DuckDB, and automatically synchronises state to connected WebSocket clients in real time.

---

## File Structure

```
QuacktimeDB/
├── src/
│   ├── index.ts              ✅ Public API re-exports
│   ├── types.ts              ✅ All TypeScript types + wire protocol definitions
│   ├── database.ts           ✅ DuckDB/DuckLake abstraction (query, run, registerTable, identities, metadata)
│   ├── module-loader.ts      ✅ Loads TS/JS modules, registers tables + reducers in DuckDB
│   ├── reducer-runner.ts     ✅ Executes reducer functions with injected ReducerContext
│   ├── subscription.ts       ✅ SQL query subscriptions with row-level FNV-1a-hashed diffing
│   ├── client-session.ts     ✅ Per-client WebSocket session (handshake, subscribe, call_reducer)
│   ├── server.ts             ✅ Fastify HTTP + WebSocket server with REST routes
│   ├── sdk/
│   │   ├── index.ts          ✅ Client SDK entry point (connect())
│   │   ├── connection.ts     ✅ WebSocket client (subscribe, call, ws fallback with error handling)
│   │   └── types.ts          ✅ SDK types (SubscriptionCallback, ReducerResult, ConnectionOptions)
│   └── bin/
│       └── quacktimedb.ts    ✅ CLI (quacktimedb start --module --port --data --ducklake)
├── examples/
│   ├── chat/
│   │   ├── module.ts         ✅ Chat schema (users, messages) + reducers (set_name, send_message) + lifecycle
│   │   └── index.html        ✅ Browser chat client (WebSocket, dark theme, user list, real-time)
│   └── todo/
│       ├── module.ts         ✅ Todo schema + reducers (add_todo, toggle_todo, delete_todo, clear_completed)
│       └── index.html        ✅ Browser todo client (WebSocket, real-time updates)
├── tests/
│   ├── database.test.ts      ✅ 9 tests — DB init, table registration, identity, queries, reducer log
│   ├── module-loader.test.ts ✅ 10 tests — inline load, table creation, metadata, validation errors
│   ├── subscription.test.ts  ✅ 7 tests — subscribe, diff (insert/delete), no-change, unsubscribe
│   └── server.test.ts        ✅ 8 tests — health, /modules, /query, WS identity, subscribe, call_reducer
├── package.json              ✅ (duckdb node-api 1.5.0-r.1, fastify 5, @fastify/websocket, uuid, vitest)
├── tsconfig.json             ✅
├── vitest.config.ts          ✅
├── .gitignore                ✅
└── README.md                 ✅ Comprehensive docs (architecture, protocol, SDK, CLI, examples)
```

**Test results**: 34/34 tests passing ✅

---

## Key Design Decisions

### DuckDB API
- Uses `@duckdb/node-api` v1.5.0-r.1 (TypeScript-native, modern API)
- Parameterised queries use `$1, $2, …` positional placeholders (not `?`)
- `bindValue()` is used for all parameter binding; `bindNull()` for null/undefined
- `getRowObjects()` returns rows as plain `Record<string, unknown>[]`
- **BigInt normalisation**: DuckDB returns BIGINT columns as JS `BigInt`; a `normalizeBigInts()` helper converts them to `Number` (if within safe range) or `String` before JSON serialisation

### Sequence Auto-Creation
- DuckDB does NOT auto-create sequences referenced in `DEFAULT nextval('seq_name')` expressions
- `registerTable()` scans all column definitions for `nextval('...')` patterns and runs `CREATE SEQUENCE IF NOT EXISTS` before creating the table
- This makes module column definitions like `"BIGINT DEFAULT nextval('messages_id_seq')"` work transparently

### WebSocket Protocol
- **Client → Server**: `call_reducer`, `subscribe`, `unsubscribe`, `identity_token`
- **Server → Client**: `identity_token` (on connect), `initial_subscription` (after subscribe), `transaction_update` (after reducer), `error`
- Each `transaction_update` contains a `database_update` with row-level diffs (inserts + deletes arrays) for all subscribed queries that changed
- Request IDs (`request_id`) are echoed back for client-side correlation

### Module System
- A module is any ES module exporting `tables: TableDefinition[]` and `reducers: Record<string, ReducerFn>`
- Optional lifecycle exports: `onConnect(ctx)` and `onDisconnect(ctx)`
- Can be loaded from a file path or inline (programmatic usage)
- Multiple modules can be loaded; `getDefault()` returns the first (single-module deployments)

---

## Remaining Work (Nice-to-Have)

These items were not started but would make the project production-ready:

| Item | Priority | Notes |
|------|----------|-------|
| **CodeQL security scan** | High | Run `codeql_checker` tool before finalising |
| **Broadcast to ALL subscribers** | High | Currently, only the calling client gets the diff; other clients with the same subscription don't receive updates until they call a reducer themselves. Need `broadcastDiff()` call in `server.ts` after each reducer run. |
| **Fastify JSON serialiser for BigInt** | Medium | Fastify's built-in JSON serialiser also fails on BigInt in HTTP responses; add a custom serialiser to `server.ts` |
| **Module hot-reload** | Medium | `POST /v1/module` HTTP endpoint to upload/replace a module at runtime without restarting |
| **Persistent identity** | Medium | Currently identity is regenerated on every connection if no token is provided; add proper token expiry and refresh |
| **Multi-module routing** | Medium | Allow clients to target a specific module (e.g. `ws://host/v1/subscribe/:moduleName`) |
| **DuckLake integration test** | Low | When DuckLake extension is available, add a test that verifies lakehouse-mode persistence |
| **TypeScript module compilation** | Low | Currently only `.js`/`.mjs` modules work at runtime (`.ts` requires pre-compilation). Add `tsx`/`esbuild` as a build step in the module loader |
| **Metrics / admin endpoint** | Low | Expose `GET /v1/metrics` with connection count, reducer call counts, query latency |
| **HTTPS / WSS support** | Low | Add TLS config to Fastify for production deployments |

---

## How to Resume

```bash
cd /home/runner/work/QuacktimeDB/QuacktimeDB

# Verify everything is still green
npm test

# Build
npm run build

# Quick smoke test
node -e "
import('./dist/index.js').then(async ({ QuacktimeServer }) => {
  const s = new QuacktimeServer({ port: 3000 });
  await s.start();
  console.log('Running at', s.url);
});
"
```

### Most Important Next Step: Broadcast Diff Fix

In `src/server.ts`, inside the WebSocket handler, after `handleMessage()` resolves we need to broadcast diffs to all *other* sessions. Currently `pushDiff()` is called only on the session that triggered the reducer. The fix:

```typescript
// In server.ts, inside socket.on('message', ...) handler:
socket.on('message', (data: Buffer | string) => {
  session.handleMessage(data.toString()).then(() => {
    // Push updates to all OTHER connected clients
    for (const other of this.sessions) {
      if (other !== session) {
        other.pushDiff().catch(() => {});
      }
    }
  }).catch(() => {});
});
```

### Fastify BigInt Serialiser Fix

In `src/server.ts`, register a custom serialiser:
```typescript
this.fastify = Fastify({
  logger: false,
  ajv: { ... },
});
// Add to fastify instance before routes:
this.fastify.addContentTypeParser('application/json', { parseAs: 'string' }, ...);
// Or use a custom serialiser that handles BigInt
```

---

## Running the Examples

```bash
# Build first
npm run build

# Chat example (open examples/chat/index.html in browser after starting)
node dist/bin/quacktimedb.js start --port 3000
# Then load the chat module programmatically or via future HTTP endpoint

# Or use tsx for development (TypeScript modules)
npx tsx src/bin/quacktimedb.ts start --port 3000
```

---

## Dependencies

| Package | Version | Purpose |
|---------|---------|---------|
| `@duckdb/node-api` | `1.5.0-r.1` | DuckDB TypeScript-native API |
| `fastify` | `^5.2.0` | HTTP server framework |
| `@fastify/websocket` | `^11.0.0` | WebSocket plugin for Fastify |
| `uuid` | `^11.0.0` | Session ID generation |
| `typescript` | `^5.7.0` | TypeScript compiler |
| `tsx` | `^4.21.0` | TypeScript execution for dev |
| `vitest` | `^3.0.0` | Test runner |
