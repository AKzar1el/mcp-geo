#!/usr/bin/env node
// Local stdio entry for digestseo-mcp: bring-your-own-API-keys MCP
// server over stdin/stdout, backed by a local SQLite database
// (~/.digestseo/digestseo.sqlite by default, DIGESTSEO_DB_PATH to
// override). The Cloudflare Worker entry is src/index.ts; both wire
// the seven shared tools from src/core/tools.ts, and the CLI adds the
// six local management tools.
//
// In server mode stdout is the JSON-RPC channel; logs go to stderr.

import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, fsyncSync, linkSync, openSync, readFileSync, readSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ALL_ENGINES,
  getAvailableEngines,
  isEngineName,
  type EngineKeys,
  type EngineName,
} from './core/engines.js';
import { normalizeDomainInput } from './core/domain.js';
import { runLocalRefresh } from './core/local-refresh.js';
import { LOCAL_SERVER_INSTRUCTIONS } from './core/server-instructions.js';
import { registerLocalManagementTools, registerTools } from './core/tools.js';
import type { AuditMeasurementMode, ObservationReadOptions } from './core/demo-report.js';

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

const MAX_SAVED_REPORT_BYTES = 32 * 1024 * 1024;

function saveNewAuditReport(path: string, report: string): void {
  const destination = resolve(path);
  const temporary = join(dirname(destination), `.digestseo-audit-${randomUUID()}.tmp`);
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, report, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // Publish only the finished file. Unlike rename, link fails if the
    // destination already exists, even when two exports race.
    linkSync(temporary, destination);
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      log('could not remove temporary audit file; check the output directory for .digestseo-audit-*.tmp');
    }
  }
}

function readSavedAuditReport(path: string): unknown {
  // Bound memory use and avoid opening directories or special files. Read at
  // most one extra byte to detect growth after checking the opened file size.
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error('Not a regular file');
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_SAVED_REPORT_BYTES) throw new Error('Invalid report size');
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length !== stat.size) throw new Error('Report changed during read');
    // Windows PowerShell 5 redirection can produce UTF-16LE with a BOM.
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8';
    return JSON.parse(new TextDecoder(encoding, { fatal: true }).decode(bytes.subarray(0, length)));
  } finally {
    closeSync(fd);
  }
}

function parseEngineSelection(value: string): EngineName[] | undefined {
  const selected = value.split(',').map((engine) => engine.trim());
  if (!selected.every(isEngineName) || new Set(selected).size !== selected.length) return;
  return selected;
}

function isOutputPath(value: string | undefined): value is string {
  return !!value?.trim() && !value.startsWith('-') && !value.includes('\0');
}

function parseComparisonFlags(flags: string[]): { json: boolean; requireComparable: boolean; outputPath?: string } | undefined {
  let json = false;
  let requireComparable = false;
  let outputPath: string | undefined;
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index];
    if (flag === '--json' && !json) {
      json = true;
    } else if (flag === '--require-comparable' && !requireComparable) {
      requireComparable = true;
    } else if (flag === '--output' && outputPath === undefined && isOutputPath(flags[index + 1])) {
      outputPath = flags[++index];
    } else {
      return;
    }
  }
  return { json, requireComparable, outputPath };
}

function parseStoredArgs(args: string[], markdown: boolean): { command: '--audit-report' | '--citation-page' | '--audit-readiness'; brandId: string; engines: EngineName[]; days: number; measurementMode?: AuditMeasurementMode; cursor?: string; limit?: number; rankedSourceDomain?: string; requireReady: boolean; maxCaptureAgeHours?: number; outputPath?: string } | undefined {
  const [command, brandId] = args;
  if ((command !== '--audit-report' && command !== '--citation-page' && command !== '--audit-readiness') || !brandId?.trim() || brandId.startsWith('-') || brandId.length > 128) return;
  let engines: EngineName[] | undefined;
  let days: number | undefined;
  let measurementMode: AuditMeasurementMode | undefined;
  let cursor: string | undefined;
  let limit: number | undefined;
  let rankedSourceDomain: string | undefined;
  let requireReady = false;
  let maxCaptureAgeHours: number | undefined;
  let outputPath: string | undefined;
  for (let index = 2; index < args.length;) {
    const flag = args[index++];
    if (flag === '--require-ready') {
      if (command === '--citation-page' || requireReady) return;
      requireReady = true;
      continue;
    }
    const value = args[index++];
    if (flag === '--engines' && engines === undefined && value !== undefined) {
      const selected = parseEngineSelection(value);
      if (!selected) return;
      engines = selected;
    } else if (command !== '--audit-readiness' && flag === '--days' && days === undefined && value !== undefined && /^(?:[1-9]|[1-8][0-9]|90)$/.test(value)) {
      days = Number(value);
    } else if (flag === '--measurement-mode' && measurementMode === undefined && (value === 'model_only' || value === 'search_requested')) {
      measurementMode = value;
    } else if (command === '--citation-page' && flag === '--cursor' && cursor === undefined && value?.trim() && value.length <= 1600 && !value.startsWith('-')) {
      cursor = value;
    } else if (command === '--citation-page' && flag === '--limit' && limit === undefined && value !== undefined && /^(?:[1-9]|[1-9][0-9]|100)$/.test(value)) {
      limit = Number(value);
    } else if (command === '--citation-page' && !markdown && flag === '--ranked-source-domain' && rankedSourceDomain === undefined &&
        value !== undefined && value.length <= 253 && !/[:/\\?#@]/.test(value)) {
      const domain = normalizeDomainInput(value);
      if (!domain) return;
      rankedSourceDomain = domain;
    } else if (command !== '--citation-page' && flag === '--max-capture-age-hours' && maxCaptureAgeHours === undefined &&
        value !== undefined && /^[1-9][0-9]{0,3}$/.test(value) && Number(value) <= 2160) {
      maxCaptureAgeHours = Number(value);
    } else if (command !== '--audit-readiness' && flag === '--output' && outputPath === undefined && isOutputPath(value)) {
      outputPath = value;
    } else {
      return;
    }
  }
  if (maxCaptureAgeHours !== undefined && !requireReady) return;
  return { command, brandId, engines: engines ?? [...ALL_ENGINES], days: days ?? 30, measurementMode, cursor, limit, rankedSourceDomain, requireReady, maxCaptureAgeHours, outputPath };
}

function parseObservationArgs(args: string[]): ObservationReadOptions | undefined {
  const [command, brandId, runId, responseId] = args;
  const valid = (value: string | undefined, max: number): value is string =>
    !!value?.trim() && value.length <= max && !value.startsWith('-');
  if (command !== '--observation' || !valid(brandId, 128) || !valid(runId, 128) || !valid(responseId, 128)) return;
  let focusCompetitor: string | undefined;
  let focusSourceUrl: string | undefined;
  for (let index = 4; index < args.length; index += 2) {
    const [flag, value] = [args[index], args[index + 1]];
    if (flag === '--focus-competitor' && focusCompetitor === undefined && valid(value, 253)) {
      focusCompetitor = value;
    } else if (flag === '--focus-source-url' && focusSourceUrl === undefined && valid(value, 2048)) {
      focusSourceUrl = value;
    } else {
      return;
    }
  }
  return { brandId, runId, responseId, focusCompetitor, focusSourceUrl };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(
      'Usage: digestseo-mcp [--help | --version | --check-config [--require-engines ENGINE,...] | --list-brands | --list-prompts BRAND_ID [--markdown] | --demo | --demo-report [--output FILE] [--markdown] | --demo-comparison [--json] | --audit-readiness BRAND_ID [--engines ENGINE,...] [--measurement-mode MODE] [--require-ready [--max-capture-age-hours N]] [--markdown] | --audit-report BRAND_ID [--engines ENGINE,...] [--days N] [--measurement-mode MODE] [--require-ready [--max-capture-age-hours N]] [--output FILE] [--markdown] | --render-report FILE | --render-citation-page FILE | --render-source-window FILE | --list-report-observations FILE | --inspect-report-observation FILE RUN_ID RESPONSE_ID | --compare-reports BASELINE FOLLOW_UP [--json] [--require-comparable] [--output FILE] | --citation-page BRAND_ID [--engines ENGINE,...] [--days N] [--measurement-mode MODE] [--cursor CURSOR] [--limit N] [--output FILE] [--ranked-source-domain DOMAIN | --markdown] | --observation BRAND_ID RUN_ID RESPONSE_ID [--focus-competitor DOMAIN] [--focus-source-url URL]]\n' +
        '  No arguments: start the local MCP server over stdio.\n' +
        '  -h, --help: show this help and exit.\n' +
        '  -v, --version: print the package version and exit.\n' +
        '  --check-config: report configured engines as JSON without provider calls or a database.\n' +
        '  --require-engines ENGINE,...: check-config only; exit 1 if any selected engine is not configured (does not verify credentials).\n' +
        '  --list-brands: list stored brand IDs and active prompt counts as JSON; no provider calls.\n' +
        '  --list-prompts BRAND_ID [--markdown]: review stored active buyer questions and prompt-review advisory as private JSON or Markdown; no provider calls.\n' +
        '  --demo: start stdio with synthetic audit data in memory; no provider calls.\n' +
        '  --demo-report: print a synthetic audit evidence bundle and exit; no provider calls.\n' +
        '  --demo-comparison [--json]: rehearse a fictional baseline and follow-up with the saved-report comparator; no input files, database or provider calls.\n' +
        '  --demo-comparison-input baseline|follow-up [--output FILE]: print or safely save one fictional comparison input; not a full audit export.\n' +
        '  --demo-readiness [--engines ENGINE,...] [--measurement-mode MODE] [--require-ready [--max-capture-age-hours N]] [--markdown]: rehearse the stored readiness gate using synthetic in-memory evidence (default engines: chatgpt,claude); no provider calls.\n' +
        '  --audit-readiness BRAND_ID: summarize latest stored active-question coverage, including brands without scans; no provider calls.\n' +
        '  --require-ready: audit readiness or audit report; exit 1 for incomplete coverage, pending category review or historical settings warnings. For reports, block export in the same read snapshot.\n' +
        '  --max-capture-age-hours N: with --require-ready; require each selected engine latest stored timestamp within 1-2160 hours, inclusive. Does not verify provider freshness.\n' +
        '  --audit-report BRAND_ID: export stored audit evidence from the existing local database; no provider calls.\n' +
        '  --output FILE: demo report, stored audit report, saved-audit comparison or citation page; save UTF-8 output to a new file without overwriting an existing file. Requires a filesystem supporting hard links; stdout stays empty.\n' +
        '  --render-report FILE: render a saved JSON audit bundle as Markdown (up to 32 MiB); no database or provider calls.\n' +
        '  --render-citation-page FILE: review a saved citation-page or audit-report JSON file as aggregate Markdown (up to 32 MiB); no database or provider calls.\n' +
        '  --render-source-window FILE: review full-window ranked source domains and coverage in saved citation-page or audit-report JSON (up to 32 MiB); private aggregate Markdown, no database or provider calls.\n' +
        '  --list-report-observations FILE: index unique embedded representative observation receipts as private JSON; no database or provider calls.\n' +
        '  --inspect-report-observation FILE RUN_ID RESPONSE_ID: retrieve embedded observation variants from a saved audit JSON file; no database or provider calls.\n' +
        '  --compare-reports BASELINE FOLLOW_UP [--json] [--require-comparable] [--output FILE]: compare saved audit snapshots as Markdown or structured JSON (up to 32 MiB each); no database or provider calls.\n' +
        '  --review-report-questions BASELINE FOLLOW_UP: private JSON of added, edited and removed recorded questions from saved audits; no database or provider calls.\n' +
        '  --require-comparable: comparison only; exit 1 unless every engine in either report scope has a comparable newer stored sample. Diagnostic output is retained.\n' +
        '  --citation-page BRAND_ID: read one page of stored audit citations as JSON or aggregate Markdown; no provider calls.\n' +
        '  --observation BRAND_ID RUN_ID RESPONSE_ID: inspect one stored successful response as JSON; no provider calls.\n' +
        '  --focus-competitor DOMAIN: observation only; prioritize a recorded competitor in the excerpt.\n' +
        '  --focus-source-url URL: observation only; prioritize an exact recorded redacted provider source URL.\n' +
        `  --engines ENGINE,...: stored report, readiness or citation page; select distinct engines (default: all): ${ALL_ENGINES.join(', ')}.\n` +
        '  --days N: stored report or citation page; 1-90 days for history, comparison and citations (default: 30). Latest visibility and gaps are not time-limited.\n' +
        '  --measurement-mode MODE: stored report, readiness or citation page; model_only or search_requested (default: all).\n' +
        '  --cursor CURSOR: citation page only; pass next_cursor with the original audit scope.\n' +
        '  --limit N: citation page only; 1-100 rows (default: 100).\n' +
        '  --ranked-source-domain DOMAIN: citation page JSON only; look up an exact ranked source beyond the shortlist, without filtering citation rows or window counts. Keep the same domain when continuing a cursor.\n' +
        '  --markdown: optional trailing flag for demo report, stored report, audit readiness or citation page; print an aggregate Markdown summary instead of JSON. Citation page cursors remain in JSON only.\n\n' +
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
  if (args[0] === '--demo-comparison' && (args.length === 1 || (args.length === 2 && args[1] === '--json'))) {
    const { createDemoComparison } = await import('./core/demo-comparison.js');
    const { renderAuditComparisonResult } = await import('./core/audit-comparison.js');
    const comparison = createDemoComparison();
    process.stdout.write(args[1] === '--json' ? JSON.stringify(comparison, null, 2) + '\n' : renderAuditComparisonResult(comparison));
    return;
  }
  if (args[0] === '--demo-comparison-input' && (args[1] === 'baseline' || args[1] === 'follow-up') &&
      (args.length === 2 || (args.length === 4 && args[2] === '--output' && isOutputPath(args[3])))) {
    const { createDemoComparisonInputs } = await import('./core/demo-comparison.js');
    const inputs = createDemoComparisonInputs();
    const rendered = JSON.stringify(args[1] === 'baseline' ? inputs.baseline : inputs.followUp, null, 2) + '\n';
    if (args.length === 4) {
      try {
        saveNewAuditReport(args[3], rendered);
      } catch {
        log('could not save synthetic comparison input; choose a new file in an existing writable directory on a filesystem supporting hard links');
        process.exitCode = 1;
      }
    } else {
      process.stdout.write(rendered);
    }
    return;
  }
  if (args.length === 2 && (args[0] === '--render-report' || args[0] === '--render-citation-page') && args[1].trim() && !args[1].startsWith('-')) {
    const citationPage = args[0] === '--render-citation-page';
    try {
      const { renderAuditMarkdown, renderSavedCitationPage } = await import('./core/audit-markdown.js');
      const input = readSavedAuditReport(args[1]);
      process.stdout.write(citationPage ? renderSavedCitationPage(input) : renderAuditMarkdown(input));
    } catch {
      // Do not echo malformed JSON, file paths, or schema values from private reports.
      log(`could not render saved ${citationPage ? 'citation page or embedded audit citations' : 'audit report'}; provide a compatible JSON evidence file (UTF-8 or BOM-marked UTF-16LE, at most 32 MiB).`);
      process.exitCode = 1;
    }
    return;
  }
  if (args.length === 2 && args[0] === '--render-source-window' && args[1].trim() && !args[1].startsWith('-')) {
    try {
      const { renderSavedSourceWindow } = await import('./core/audit-markdown.js');
      process.stdout.write(renderSavedSourceWindow(readSavedAuditReport(args[1])));
    } catch {
      log('could not render saved source window; provide a compatible citation-page or audit-report JSON evidence file (UTF-8 or BOM-marked UTF-16LE, at most 32 MiB).');
      process.exitCode = 1;
    }
    return;
  }
  if (args.length === 2 && args[0] === '--list-report-observations' && args[1].trim() && !args[1].startsWith('-')) {
    try {
      const { listSavedObservations } = await import('./core/saved-observation.js');
      const result = listSavedObservations(readSavedAuditReport(args[1]));
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } catch {
      log('Could not index saved audit observations; provide a compatible JSON evidence file (UTF-8 or BOM-marked UTF-16LE, at most 32 MiB).');
      process.exitCode = 1;
    }
    return;
  }
  if (args.length === 4 && args[0] === '--inspect-report-observation' && args[1].trim() && !args[1].startsWith('-') &&
      args.slice(2).every((id) => id.trim() && id.length <= 128 && !id.startsWith('-'))) {
    const { inspectSavedObservation, SavedObservationNotEmbeddedError } = await import('./core/saved-observation.js');
    try {
      const evidence = inspectSavedObservation(readSavedAuditReport(args[1]), args[2], args[3]);
      process.stdout.write(JSON.stringify(evidence, null, 2) + '\n');
    } catch (error) {
      log(error instanceof SavedObservationNotEmbeddedError
        ? 'Observation not embedded in this saved audit report; only representative evidence was exported. Use --observation with the original database if available.'
        : 'Could not inspect saved audit observation; provide a compatible JSON evidence file (UTF-8 or BOM-marked UTF-16LE, at most 32 MiB).');
      process.exitCode = 1;
    }
    return;
  }
  if (args.length === 3 && args[0] === '--review-report-questions' &&
      args.slice(1).every((path) => path.trim() && !path.startsWith('-'))) {
    try {
      const { reviewAuditReportQuestions } = await import('./core/audit-comparison.js');
      const review = reviewAuditReportQuestions(readSavedAuditReport(args[1]), readSavedAuditReport(args[2]));
      process.stdout.write(JSON.stringify(review, null, 2) + '\n');
    } catch {
      log('could not review saved audit questions; provide compatible JSON evidence files for the same brand and evidence type (UTF-8 or BOM-marked UTF-16LE, at most 32 MiB each).');
      process.exitCode = 1;
    }
    return;
  }
  const comparisonFlags = parseComparisonFlags(args.slice(3));
  if (args.length >= 3 && args[0] === '--compare-reports' &&
      comparisonFlags &&
      args.slice(1, 3).every((path) => path.trim() && !path.startsWith('-'))) {
    try {
      const { compareAuditReports, renderAuditComparisonResult } = await import('./core/audit-comparison.js');
      const baseline = readSavedAuditReport(args[1]);
      const followUp = readSavedAuditReport(args[2]);
      const comparison = compareAuditReports(baseline, followUp);
      const rendered = comparisonFlags.json
        ? JSON.stringify(comparison, null, 2) + '\n'
        : renderAuditComparisonResult(comparison);
      if (comparisonFlags.outputPath !== undefined) {
        try {
          saveNewAuditReport(comparisonFlags.outputPath, rendered);
        } catch {
          log('could not save audit comparison; choose a new file in an existing writable directory on a filesystem supporting hard links');
          process.exitCode = 1;
          return;
        }
      } else {
        process.stdout.write(rendered);
      }
      if (comparisonFlags.requireComparable &&
          comparison.rows.some((row) => row.assessment !== 'comparable_stored_samples')) {
        process.exitCode = 1;
      }
    } catch {
      log('could not compare saved audit reports; provide compatible JSON evidence files for the same brand and evidence type (UTF-8 or BOM-marked UTF-16LE, at most 32 MiB each).');
      process.exitCode = 1;
    }
    return;
  }
  const requiredEngines = args.length === 3 && args[0] === '--check-config' && args[1] === '--require-engines'
    ? parseEngineSelection(args[2]) : undefined;
  const checkConfig = (args.length === 1 && args[0] === '--check-config') || requiredEngines !== undefined;
  const listBrands = args.length === 1 && args[0] === '--list-brands';
  const markdown = args.at(-1) === '--markdown';
  const reportArgs = markdown ? args.slice(0, -1) : args;
  const listPromptsBrandId = reportArgs.length === 2 && reportArgs[0] === '--list-prompts' &&
    reportArgs[1].trim() && reportArgs[1].length <= 128 && !reportArgs[1].startsWith('-') ? reportArgs[1] : undefined;
  const demoOutputPath = reportArgs.length === 3 && reportArgs[0] === '--demo-report' &&
    reportArgs[1] === '--output' && isOutputPath(reportArgs[2]) ? reportArgs[2] : undefined;
  const demoReport = (reportArgs.length === 1 && reportArgs[0] === '--demo-report') || demoOutputPath !== undefined;
  const demoReadinessArgs = reportArgs[0] === '--demo-readiness'
    ? parseStoredArgs(['--audit-readiness', 'synthetic-demo', ...reportArgs.slice(1),
      ...(reportArgs.includes('--engines') ? [] : ['--engines', 'chatgpt,claude'])], markdown)
    : undefined;
  const demo = (args.length === 1 && args[0] === '--demo') || demoReport || !!demoReadinessArgs;
  const storedArgs = parseStoredArgs(reportArgs, markdown);
  const observationArgs = parseObservationArgs(args);
  const storedBrandId = storedArgs?.brandId ?? observationArgs?.brandId ?? listPromptsBrandId;
  if (args.length > 0 && !checkConfig && !listBrands && !demo && !storedBrandId) {
    log('unrecognized CLI arguments; run digestseo-mcp --help');
    process.exitCode = 2;
    return;
  }

  // Neither stored reads nor synthetic demos need provider credentials.
  const storedRead = listBrands || !!storedBrandId;
  const env: EngineKeys = demo || storedRead ? {} : {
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
    const missingRequired = requiredEngines?.filter((engine) => !available.includes(engine)) ?? [];
    process.stdout.write(JSON.stringify({
      configured_engines: available,
      unavailable_engines: unavailable,
      credentials_verified: false,
      live_scans_may_incur_charges: true,
      ...(requiredEngines ? {
        required_engines: requiredEngines,
        missing_required_engines: missingRequired,
        required_engines_configured: missingRequired.length === 0,
      } : {}),
    }, null, 2) + '\n');
    if (missingRequired.length > 0) process.exitCode = 1;
    return;
  }
  if (!demo && !storedRead && available.length === 0) {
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
  if (storedRead && !statSync(dbPath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Stored audit commands require an existing local database file. Check DIGESTSEO_DB_PATH.');
  }
  const db = openSqliteDb(dbPath, { readOnly: storedRead });
  if (listBrands) {
    try {
      const brands = (await db.listBrands()).map((brand) => ({
        brand_id: brand.id,
        name: brand.name,
        domain: brand.domain,
        active_prompts: brand.active_prompts,
        category_prompt_review_pending: brand.category_prompt_review_pending ?? false,
      }));
      process.stdout.write(JSON.stringify({
        brands,
        ...(brands.length === 0 ? { hint: 'No brands tracked yet; use track_brand in your MCP client to add one.' } : {}),
      }, null, 2) + '\n');
    } finally {
      db.close();
    }
    return;
  }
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
      if (demo || storedBrandId) throw new Error('Live provider scans are disabled in stored audit and synthetic demo modes');
      return runLocalRefresh(db, env, brand, prompts, engines, undefined, log);
    },
  });
  // Local-only brand management (track_brand, list_brands, list_prompts,
  // generate_prompts). The Worker keeps these behind /admin/* instead.
  registerLocalManagementTools(server, { db, env });

  if (demoReport || demoReadinessArgs || storedArgs || observationArgs || listPromptsBrandId) {
    try {
      const { collectDemoReport, collectAuditReport, collectAuditReadiness, collectCitationPage, collectObservationEvidence, collectAuditPrompts, isAuditReady, AuditReadinessBlockedError } = await import('./core/demo-report.js');
      // Keep all tool reads on one SQLite snapshot, even during a concurrent scan.
      if (storedBrandId) db.raw.exec('BEGIN');
      if (observationArgs) {
        const evidence = await collectObservationEvidence(server, observationArgs);
        process.stdout.write(JSON.stringify(evidence, null, 2) + '\n');
        return;
      }
      const readBrandId = storedBrandId ?? demoReadinessArgs?.brandId;
      const brand = readBrandId ? await db.getBrand(readBrandId) : null;
      if (readBrandId && !brand) throw new Error('Unknown tracked brand ID; run --list-brands or use the list_brands MCP tool to find it.');
      if (listPromptsBrandId) {
        const prompts = await collectAuditPrompts(server, listPromptsBrandId);
        if (markdown) {
          const { renderAuditPromptReview } = await import('./core/audit-markdown.js');
          process.stdout.write(renderAuditPromptReview(prompts));
        } else {
          process.stdout.write(JSON.stringify(prompts, null, 2) + '\n');
        }
        return;
      }
      const readinessArgs = demoReadinessArgs ?? (storedArgs?.command === '--audit-readiness' ? storedArgs : undefined);
      if (readinessArgs && brand) {
        const readiness = await collectAuditReadiness(server, {
          ...readinessArgs, categoryPromptReviewPending: brand.category_prompt_review_pending ?? false,
        });
        if (markdown) {
          const { renderAuditReadiness } = await import('./core/audit-markdown.js');
          process.stdout.write(renderAuditReadiness(readiness, !!demoReadinessArgs));
        } else {
          process.stdout.write(JSON.stringify(demoReadinessArgs ? {
            ...readiness, synthetic: true,
            note: 'Synthetic demonstration only; no real brand, provider or local database was accessed. ' + readiness.note,
          } : readiness, null, 2) + '\n');
        }
        if (readinessArgs.requireReady && !isAuditReady(readiness)) {
          process.exitCode = 1;
        }
        return;
      }
      if (storedArgs?.command === '--citation-page') {
        const page = await collectCitationPage(server, storedArgs);
        let rendered: string;
        if (markdown) {
          const { renderSavedCitationPage } = await import('./core/audit-markdown.js');
          rendered = renderSavedCitationPage(page);
        } else {
          rendered = JSON.stringify(page, null, 2) + '\n';
        }
        if (storedArgs.outputPath !== undefined) {
          try {
            saveNewAuditReport(storedArgs.outputPath, rendered);
          } catch {
            log('could not save citation page; choose a new file in an existing writable directory on a filesystem supporting hard links');
            process.exitCode = 1;
          }
        } else {
          process.stdout.write(rendered);
        }
        return;
      }
      let report;
      try {
        report = storedArgs
          ? await collectAuditReport(server, { ...storedArgs, synthetic: false,
              ...(storedArgs.requireReady && brand ? { readinessGate: {
                categoryPromptReviewPending: brand.category_prompt_review_pending ?? false,
                maxCaptureAgeHours: storedArgs.maxCaptureAgeHours,
              } } : {}),
            })
          : await collectDemoReport(server);
      } catch (error) {
        if (!(error instanceof AuditReadinessBlockedError)) throw error;
        const { renderAuditReadiness } = await import('./core/audit-markdown.js');
        log(error.message);
        process.stderr.write(renderAuditReadiness(error.readiness));
        process.exitCode = 1;
        return;
      }
      let rendered: string;
      if (markdown) {
        const { renderAuditMarkdown } = await import('./core/audit-markdown.js');
        rendered = renderAuditMarkdown(report);
      } else {
        rendered = JSON.stringify(report, null, 2) + '\n';
      }
      const outputPath = storedArgs?.outputPath ?? demoOutputPath;
      if (outputPath !== undefined) {
        try {
          saveNewAuditReport(outputPath, rendered);
        } catch {
          log('could not save audit report; choose a new file in an existing writable directory on a filesystem supporting hard links');
          process.exitCode = 1;
        }
      } else {
        process.stdout.write(rendered);
      }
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
