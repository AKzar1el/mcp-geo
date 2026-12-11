#!/usr/bin/env node
// Local stdio entry for digestseo-mcp: bring-your-own-API-keys MCP
// server over stdin/stdout, backed by a local SQLite database
// (~/.digestseo/digestseo.sqlite by default, DIGESTSEO_DB_PATH to
// override). The Cloudflare Worker entry is src/index.ts; both wire
// the seven shared tools from src/core/tools.ts, and the CLI adds the
// six local management tools.
//
// In server mode stdout is the JSON-RPC channel; logs go to stderr.

import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  getAvailableEngines,
  type EngineKeys,
} from './core/engines.js';
import { runLocalRefresh } from './core/local-refresh.js';
import { LOCAL_SERVER_INSTRUCTIONS } from './core/server-instructions.js';
import { registerLocalManagementTools, registerTools } from './core/tools.js';

const ENGINE_KEY_NAMES = [
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'PERPLEXITY_API_KEY',
  'XAI_API_KEY',
  'SERPAPI_API_KEY',
] as const;

function log(message: string): void {
  process.stderr.write(`[digestseo-mcp] ${message}\n`);
}

function packageVersion(): string {
  // dist/cli.js sits one level below the package root, same as
  // src/cli.ts under the repo root when run via tsx.
  try {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(
      'Usage: digestseo-mcp [--help | --version]\n' +
        '  No arguments: start the local MCP server over stdio.\n' +
        '  -h, --help: show this help and exit.\n' +
        '  -v, --version: print the package version and exit.\n\n' +
        'Requires Node.js 22.13 or newer.\n' +
        'DIGESTSEO_DB_PATH optionally overrides ~/.digestseo/digestseo.sqlite.\n' +
        'No provider keys are needed for tool discovery. Live scans may incur provider charges.\n' +
        `Optional engine keys: ${ENGINE_KEY_NAMES.join(', ')}.\n` +
        'Google AI Mode also requires SERPAPI_AI_MODE_ENABLED=true.\n',
    );
    return;
  }
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-v')) {
    process.stdout.write(`${packageVersion()}\n`);
    return;
  }
  if (args.length > 0) {
    log('unrecognized CLI arguments; run digestseo-mcp --help');
    process.exitCode = 2;
    return;
  }

  const env: EngineKeys = {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    PERPLEXITY_API_KEY: process.env.PERPLEXITY_API_KEY,
    XAI_API_KEY: process.env.XAI_API_KEY,
    SERPAPI_API_KEY: process.env.SERPAPI_API_KEY,
    SERPAPI_AI_MODE_ENABLED: process.env.SERPAPI_AI_MODE_ENABLED,
  };
  // Empty strings count as unset so blank lines in client configs skip
  // the engine instead of sending an empty Authorization header.
  for (const key of ENGINE_KEY_NAMES) {
    if (env[key] !== undefined && env[key].trim().length === 0) {
      delete env[key];
    }
  }

  const available = getAvailableEngines(env);
  if (available.length === 0) {
    log(
      'no engine API keys configured; MCP discovery is available, but ' +
        'engine-backed scans require at least one of OPENAI_API_KEY, ' +
        'ANTHROPIC_API_KEY, GEMINI_API_KEY, PERPLEXITY_API_KEY, XAI_API_KEY, or ' +
        'SERPAPI_API_KEY. Engines without a key are skipped gracefully. ' +
        'Google AI Mode also requires SERPAPI_AI_MODE_ENABLED=true to avoid unexpected SerpAPI spend.',
    );
  }

  const { defaultDbPath, openSqliteDb } = await import('./db/sqlite.js');
  const dbPath = defaultDbPath();
  const db = openSqliteDb(dbPath);
  const version = packageVersion();

  const server = new McpServer(
    { name: 'digestseo-mcp', version },
    { instructions: LOCAL_SERVER_INSTRUCTIONS },
  );
  registerTools(server, {
    db,
    env,
    refreshExecution: 'sync',
    // No fan-out and no subrequest budget locally: run each engine
    // inline and sequentially, then return. Progress goes to stderr.
    runEnginesInline: (brand, prompts, engines) =>
      runLocalRefresh(db, env, brand, prompts, engines, undefined, log),
  });
  // Local-only brand management (track_brand, list_brands, list_prompts,
  // generate_prompts). The Worker keeps these behind /admin/* instead.
  registerLocalManagementTools(server, { db, env });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  log(
    `v${version} ready on stdio — engines: ${available.join(', ')}; db: ${dbPath}`,
  );
}

main().catch((err) => {
  process.stderr.write(
    `digestseo-mcp failed to start: ${(err as Error).stack ?? String(err)}\n`,
  );
  process.exit(1);
});
