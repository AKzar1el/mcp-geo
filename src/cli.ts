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
  ALL_ENGINES,
  getAvailableEngines,
  type EngineKeys,
  type EngineName,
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

const ENGINE_KEY_BY_NAME: Record<EngineName, (typeof ENGINE_KEY_NAMES)[number]> = {
  chatgpt: 'OPENAI_API_KEY',
  claude: 'ANTHROPIC_API_KEY',
  perplexity: 'PERPLEXITY_API_KEY',
  gemini: 'GEMINI_API_KEY',
  grok: 'XAI_API_KEY',
  ai_overviews: 'SERPAPI_API_KEY',
  ai_mode: 'SERPAPI_API_KEY',
};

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
      'Usage: digestseo-mcp [--help | --version | --check-config | --demo | --demo-report]\n' +
        '  No arguments: start the local MCP server over stdio.\n' +
        '  -h, --help: show this help and exit.\n' +
        '  -v, --version: print the package version and exit.\n' +
        '  --check-config: report configured engines as JSON without provider calls or a database.\n' +
        '  --demo: start stdio with synthetic audit data in memory; no provider calls.\n' +
        '  --demo-report: print a synthetic audit evidence bundle as JSON and exit; no provider calls.\n\n' +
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
  const checkConfig = args.length === 1 && args[0] === '--check-config';
  const demoReport = args.length === 1 && args[0] === '--demo-report';
  const demo = (args.length === 1 && args[0] === '--demo') || demoReport;
  if (args.length > 0 && !checkConfig && !demo) {
    log('unrecognized CLI arguments; run digestseo-mcp --help');
    process.exitCode = 2;
    return;
  }

  // Ignore even configured provider credentials in the isolated demo.
  const env: EngineKeys = demo ? {} : {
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
  if (checkConfig) {
    // Use the same availability decision as server startup, never the key values.
    const unavailable = ALL_ENGINES.filter((engine) => !available.includes(engine)).map((engine) => {
      const needsOptIn = engine === 'ai_mode' && available.includes('ai_overviews');
      return {
        engine,
        reason: needsOptIn ? 'opt_in_required' : 'missing_api_key',
        required_setting: needsOptIn ? 'SERPAPI_AI_MODE_ENABLED=true' : ENGINE_KEY_BY_NAME[engine],
      };
    });
    process.stdout.write(JSON.stringify({
      configured_engines: available,
      unavailable_engines: unavailable,
      credentials_verified: false,
      live_scans_may_incur_charges: true,
    }, null, 2) + '\n');
    return;
  }
  if (!demo && available.length === 0) {
    log(
      'no engine API keys configured; MCP discovery is available, but ' +
        'engine-backed scans require at least one of OPENAI_API_KEY, ' +
        'ANTHROPIC_API_KEY, GEMINI_API_KEY, PERPLEXITY_API_KEY, XAI_API_KEY, or ' +
        'SERPAPI_API_KEY. Engines without a key are skipped gracefully. ' +
        'Google AI Mode also requires SERPAPI_AI_MODE_ENABLED=true to avoid unexpected SerpAPI spend.',
    );
  }

  const { defaultDbPath, openSqliteDb } = await import('./db/sqlite.js');
  const dbPath = demo ? ':memory:' : defaultDbPath();
  const db = openSqliteDb(dbPath);
  if (demo) {
    const { seedDemoAudit } = await import('./core/demo-data.js');
    await seedDemoAudit(db);
  }
  const version = packageVersion();

  const server = new McpServer(
    { name: demo ? 'digestseo-mcp-demo' : 'digestseo-mcp', version },
    { instructions: demo
      ? 'Synthetic demo only: not real AI visibility measurements or provider citations. All observations and example-domain URLs are fictitious. Use list_brands and brand_id=synthetic-demo to try check_visibility, compare_competitors, get_citations, get_observation_evidence and get_content_gaps. Label all output synthetic; never use it in a real audit. Provider keys are ignored, live refresh and AI generation are unavailable, and all data is discarded when the process exits.'
      : LOCAL_SERVER_INSTRUCTIONS },
  );
  registerTools(server, {
    db,
    env,
    refreshExecution: 'sync',
    // No fan-out and no subrequest budget locally: run each engine
    // inline and sequentially, then return. Progress goes to stderr.
    runEnginesInline: (brand, prompts, engines) => {
      if (demo) throw new Error('Live provider scans are disabled in synthetic demo mode');
      return runLocalRefresh(db, env, brand, prompts, engines, undefined, log);
    },
  });
  // Local-only brand management (track_brand, list_brands, list_prompts,
  // generate_prompts). The Worker keeps these behind /admin/* instead.
  registerLocalManagementTools(server, { db, env });

  if (demoReport) {
    try {
      const { collectDemoReport } = await import('./core/demo-report.js');
      const report = await collectDemoReport(server);
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    } finally {
      db.close();
    }
    return;
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  if (demo) log('Synthetic demo only; database is in memory and provider keys are ignored.');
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
