#!/usr/bin/env node
/**
 * QuacktimeDB CLI
 *
 * Usage:
 *   quacktimedb start [--module <path>] [--port <n>] [--data <path>]
 */
import { QuacktimeServer } from '../server.js';
import { resolve } from 'node:path';

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] ?? 'start';

  if (command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    process.exit(0);
  }

  if (command !== 'start') {
    console.error(`Unknown command: ${command}`);
    printHelp();
    process.exit(1);
  }

  const opts = parseArgs(args.slice(1));

  const server = new QuacktimeServer({
    host: opts.host ?? '0.0.0.0',
    port: opts.port ? Number(opts.port) : 3000,
    dataPath: opts.data ?? ':memory:',
    duckLake: opts.ducklake === 'true',
  });

  await server.start();
  console.log(`🦆 QuacktimeDB running at ${server.url}`);

  if (opts.module) {
    const modulePath = resolve(opts.module);
    await server.loadModuleFromFile(modulePath);
    console.log(`📦 Module loaded: ${opts.module}`);
  } else {
    console.log(`⚠️  No module loaded. POST a module definition or pass --module <path>`);
  }

  console.log(`🔌 WebSocket endpoint: ${server.url.replace('http', 'ws')}/v1/subscribe`);
  console.log(`📡 REST API:           ${server.url}/`);

  process.on('SIGINT', async () => {
    console.log('\n⏹  Shutting down QuacktimeDB…');
    await server.stop();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    await server.stop();
    process.exit(0);
  });
}

function parseArgs(args: string[]): Record<string, string | undefined> {
  const opts: Record<string, string | undefined> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      opts[key] = args[i + 1] ?? 'true';
      i++;
    }
  }
  return opts;
}

function printHelp() {
  console.log(`
QuacktimeDB — a relational database that is also a server
Powered by DuckDB + DuckLake

USAGE
  quacktimedb start [options]

OPTIONS
  --module  <path>    Path to a JS/TS module file (tables + reducers)
  --port    <n>       Port to listen on          (default: 3000)
  --host    <host>    Host to bind to            (default: 0.0.0.0)
  --data    <path>    DuckDB data file path       (default: :memory:)
  --ducklake          Enable DuckLake extension  (default: false)
  --help              Show this help message

EXAMPLES
  quacktimedb start --module examples/chat/module.js --port 3000
  quacktimedb start --data ./mydb.duckdb --port 8080
`);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
