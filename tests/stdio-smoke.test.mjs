// Smoke test for the local stdio CLI (dist/cli.js).
//
// Spawns the BUILT artifact with a fake engine key, drives a real
// JSON-RPC handshake over stdin/stdout, and asserts:
//   1. initialize succeeds,
//   2. initialize advertises cross-tool workflow instructions,
//   3. tools/list returns all thirteen tools (seven shared + six local
//      management tools),
//   4. nothing non-JSON ever appears on stdout (stdout is the JSON-RPC
//      channel; all logging must go to stderr).
//
// Requires `npm run build` first. Run with: npm run test:stdio
// Set STDIO_CLI_PATH to smoke-test a packed/installed artifact instead
// of the local dist/ build (used by the npm-pack gate).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_PATH =
  process.env.STDIO_CLI_PATH || resolve(__dirname, '..', 'dist', 'cli.js');

const EXPECTED_TOOLS = [
  'check_visibility',
  'get_visibility_history',
  'compare_competitors',
  'get_citations',
  'get_observation_evidence',
  'get_content_gaps',
  'refresh_brand',
  // Local management tools — CLI only, not present on the Worker.
  'track_brand',
  'update_brand',
  'list_brands',
  'list_prompts',
  'set_prompts',
  'generate_prompts',
];

function rpc(child, body) {
  child.stdin.write(JSON.stringify(body) + '\n');
}

function observeRpcChild(child, responsesById, stderrText) {
  let childClose = null;
  let childError = null;
  child.once('close', (code, signal) => {
    childClose = { code, signal };
  });
  child.once('error', (error) => {
    childError = error.message;
  });

  const waitFor = (id, timeoutMs = 15_000) =>
    new Promise((resolvePromise, rejectPromise) => {
      const startedAt = Date.now();
      const tick = () => {
        if (responsesById.has(id)) return resolvePromise(responsesById.get(id));
        if (childError !== null) {
          return rejectPromise(new Error(`stdio child process error: ${childError}`));
        }
        // 'close' follows stdout drain, so no further JSON-RPC response can arrive.
        if (childClose !== null) {
          return rejectPromise(
            new Error(
              `stdio child closed before JSON-RPC response id=${id}; ` +
                `exit=${childClose.code}, signal=${childClose.signal}; stderr:\n${stderrText()}`,
            ),
          );
        }
        if (Date.now() - startedAt > timeoutMs) {
          return rejectPromise(
            new Error(
              `timed out waiting for JSON-RPC response id=${id}; ` +
                `child pid=${child.pid ?? 'unknown'} still open, ` +
                `received ${responsesById.size} responses; stderr so far:\n${stderrText()}`,
            ),
          );
        }
        setTimeout(tick, 25);
      };
      tick();
    });

  const stop = async () => {
    if (childClose === null) {
      child.kill();
      await new Promise((resolvePromise) => child.once('close', resolvePromise));
    }
  };
  return { waitFor, stop };
}

test('stdio smoke harness reports an early CLI exit without waiting for the RPC timeout', async () => {
  const child = spawn(process.execPath, ['-e', 'process.exit(17)'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const { waitFor, stop } = observeRpcChild(child, new Map(), () => '');
  try {
    await assert.rejects(waitFor(1), /child closed before JSON-RPC response id=1; exit=17/);
  } finally {
    await stop();
  }
});

test('stdio smoke harness distinguishes an unresponsive live CLI from an exited child', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const { waitFor, stop } = observeRpcChild(child, new Map(), () => '');
  try {
    await assert.rejects(
      waitFor(1, 500),
      /timed out waiting for JSON-RPC response id=1; child pid=\d+ still open, received 0 responses/,
    );
  } finally {
    await stop();
  }
});

test('CLI installation preflight exits without opening or creating a database', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-cli-preflight-'));
  const dbPath = join(tmp, 'not-created', 'smoke.sqlite');
  const version = JSON.parse(
    readFileSync(join(dirname(CLI_PATH), '..', 'package.json'), 'utf8'),
  ).version;
  const env = {
    ...process.env,
    DIGESTSEO_DB_PATH: dbPath,
    OPENAI_API_KEY: '',
    ANTHROPIC_API_KEY: '',
    GEMINI_API_KEY: '',
    PERPLEXITY_API_KEY: '',
    XAI_API_KEY: '',
    SERPAPI_API_KEY: '',
  };
  try {
    for (const flag of ['--help', '-h', '--version', '-v']) {
      const result = spawnSync(process.execPath, [CLI_PATH, flag], {
        env,
        encoding: 'utf8',
        timeout: 5000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, `${flag}: ${result.stderr}`);
      if (flag === '--version' || flag === '-v') {
        assert.equal(result.stdout.trim(), version);
      } else {
        assert.match(result.stdout, /Usage: digestseo-mcp/);
        assert.match(result.stdout, /DIGESTSEO_DB_PATH/);
        assert.match(result.stdout, /stdio/);
        assert.match(result.stdout, /--check-config/);
        assert.match(result.stdout, /--require-engines ENGINE/);
        assert.match(result.stdout, /--demo-report/);
        assert.match(result.stdout, /--demo-report \[--output FILE\] \[--markdown\]/);
        assert.match(result.stdout, /--audit-report BRAND_ID[^\n]*\[--output FILE\]/);
        assert.match(result.stdout, /--list-brands/);
        assert.match(result.stdout, /--list-prompts BRAND_ID/);
        assert.match(result.stdout, /--engines/);
        assert.match(result.stdout, /--days/);
        assert.match(result.stdout, /--measurement-mode/);
        assert.match(result.stdout, /--observation BRAND_ID RUN_ID RESPONSE_ID/);
        assert.match(result.stdout, /--render-report FILE/);
        assert.match(result.stdout, /--render-citation-page FILE/);
        assert.match(result.stdout, /--render-source-window FILE/);
        assert.match(result.stdout, /--inspect-report-observation FILE RUN_ID RESPONSE_ID/);
        assert.match(result.stdout, /--compare-reports BASELINE FOLLOW_UP/);
        assert.match(result.stdout, /--review-report-questions BASELINE FOLLOW_UP/);
        assert.match(result.stdout, /--demo-comparison \[--json\]/);
        assert.match(result.stdout, /--demo-comparison-input baseline\|follow-up/);
        assert.match(result.stdout, /--demo-readiness/);
      }
      assert.doesNotMatch(result.stderr, /ready on stdio|no engine API keys configured/);
      assert.equal(existsSync(dirname(dbPath)), false, `${flag} created the database directory`);
    }
    for (const args of [['--typo'], ['--version', '--help'], ['--check-config', '--help'], ['--demo', '--help'], ['--demo-report', '--demo'], ['--markdown'], ['--demo', '--markdown'], ['--check-config', '--markdown'], ['--audit-report', '--markdown'], ['--demo-report', '--markdown', '--markdown'], ['--list-brands', '--markdown'], ['--list-brands', '--demo']]) {
      const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
        env,
        encoding: 'utf8',
        timeout: 5000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /unrecognized CLI arguments.*--help/);
      assert.equal(existsSync(dirname(dbPath)), false);
    }
    for (const flags of [
      ['--engines'], ['--engines', ''], ['--engines', 'chatgpt,'], ['--engines', 'chatgpt,chatgpt'],
      ['--engines', 'unknown'], ['--engines', 'chatgpt', '--engines', 'claude'],
      ['--days'], ['--days', '0'], ['--days', '91'], ['--days', '1.5'], ['--days', '1e1'],
      ['--days', '7', '--days', '14'], ['--unknown', '7'],
      ['--measurement-mode'], ['--measurement-mode', ''], ['--measurement-mode', 'both'],
      ['--measurement-mode', 'model_only', '--measurement-mode', 'search_requested'],
    ]) {
      const result = spawnSync(process.execPath, [CLI_PATH, '--audit-report', 'demo', ...flags], { env, encoding: 'utf8', timeout: 5000 });
      assert.ifError(result.error);
      assert.equal(result.status, 2, JSON.stringify(flags) + ': ' + result.stderr);
      assert.equal(result.stdout, '');
      assert.equal(existsSync(dirname(dbPath)), false);
    }
    for (const command of ['--demo-report', '--demo', '--check-config', '--list-brands']) {
      const result = spawnSync(process.execPath, [CLI_PATH, command, '--engines', 'chatgpt'], { env, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.status, 2, command + ': ' + result.stderr);
      assert.equal(result.stdout, '');
      assert.equal(existsSync(dirname(dbPath)), false);
      const modeResult = spawnSync(process.execPath, [CLI_PATH, command, '--measurement-mode', 'model_only'], { env, encoding: 'utf8', timeout: 5000 });
      assert.equal(modeResult.status, 2, command + ': ' + modeResult.stderr);
      assert.equal(modeResult.stdout, '');
      assert.equal(existsSync(dirname(dbPath)), false);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('synthetic audit rehearsal safely saves and renders evidence without a database or network', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-demo-output-'));
  const dbPath = join(tmp, 'not-created', 'audit.sqlite');
  const jsonPath = join(tmp, 'demo evidence.json');
  const markdownPath = join(tmp, 'demo summary.md');
  const networkGuard = 'data:text/javascript,' + encodeURIComponent(
    "globalThis.fetch = () => { throw new Error('DEMO_NETWORK_FORBIDDEN'); };",
  );
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send' };
  const run = (...args) => spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, ...args], { env, encoding: 'utf8', timeout: 15000 });
  try {
    const saved = run('--demo-report', '--output', jsonPath);
    assert.ifError(saved.error);
    assert.equal(saved.status, 0, saved.stderr);
    assert.equal(saved.stdout, '');
    const original = readFileSync(jsonPath);
    assert.equal(JSON.parse(original.toString('utf8')).synthetic, true);
    const reviewed = run('--render-report', jsonPath);
    assert.equal(reviewed.status, 0, reviewed.stderr);
    assert.match(reviewed.stdout, /synthetic/i);
    const citationReview = run('--render-citation-page', jsonPath);
    assert.equal(citationReview.status, 0, citationReview.stderr);
    assert.match(citationReview.stdout, /Synthetic demonstration only/i);
    assert.match(citationReview.stdout, /embedded first page/i);
    const sourceReview = run('--render-source-window', jsonPath);
    assert.equal(sourceReview.status, 0, sourceReview.stderr);
    assert.match(sourceReview.stdout, /Synthetic demonstration only/i);
    assert.match(sourceReview.stdout, /2 of 2 distinct stored source domains/);
    assert.match(sourceReview.stdout, /example\.com/);
    assert.doesNotMatch(citationReview.stdout + sourceReview.stdout, /https:\/\/|synthetic-demo-user|Which project planning tools|sentinel-never-send|DEMO_NETWORK_FORBIDDEN/);
    assert.deepEqual(readFileSync(jsonPath), original);
    const summary = run('--demo-report', '--output', markdownPath, '--markdown');
    assert.equal(summary.status, 0, summary.stderr);
    assert.equal(summary.stdout, '');
    assert.match(readFileSync(markdownPath, 'utf8'), /synthetic/i);
    const rejected = run('--demo-report', '--output', jsonPath);
    assert.equal(rejected.status, 1, rejected.stderr);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /could not save audit report/i);
    assert.deepEqual(readFileSync(jsonPath), original);
    const missing = run('--demo-report', '--output', join(tmp, 'missing', 'demo.json'));
    assert.equal(missing.status, 1, missing.stderr);
    assert.equal(missing.stdout, '');
    for (const flags of [['--output'], ['--output', ''], ['--output', '--markdown'], ['--output', jsonPath, '--output', markdownPath], ['--output', jsonPath, '--engines', 'chatgpt']]) {
      const invalid = run('--demo-report', ...flags);
      assert.equal(invalid.status, 2, invalid.stderr);
      assert.equal(invalid.stdout, '');
    }
    assert.equal(run('--demo', '--output', jsonPath).status, 2);
    assert.equal(existsSync(dirname(dbPath)), false);
    assert.deepEqual(readdirSync(tmp).sort(), ['demo evidence.json', 'demo summary.md']);
    assert.doesNotMatch(reviewed.stdout + saved.stderr + summary.stderr + rejected.stderr, /sentinel-never-send|DEMO_NETWORK_FORBIDDEN/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('synthetic comparison rehearsal demonstrates comparable and blocked evidence without files or network', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-demo-comparison-'));
  const dbPath = join(tmp, 'not-created', 'audit.sqlite');
  const networkGuard = 'data:text/javascript,' + encodeURIComponent(
    "globalThis.fetch = () => { throw new Error('DEMO_NETWORK_FORBIDDEN'); };",
  );
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send' };
  const run = (...args) => spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, ...args], { env, encoding: 'utf8', timeout: 15000 });
  try {
    const markdown = run('--demo-comparison');
    assert.ifError(markdown.error);
    assert.equal(markdown.status, 0, markdown.stderr);
    assert.match(markdown.stdout, /^# Synthetic audit comparison/m);
    assert.match(markdown.stdout, /Fixed fictional snapshots, not input files/);
    assert.match(markdown.stdout, /\+34 pp/);
    assert.match(markdown.stdout, /-34 pp/);
    assert.match(markdown.stdout, /incomplete prompt coverage/);
    assert.match(markdown.stdout, /Overall visibility comparison: unavailable/);
    const json = run('--demo-comparison', '--json');
    assert.equal(json.status, 0, json.stderr);
    const result = JSON.parse(json.stdout);
    assert.equal(result.synthetic, true);
    assert.equal(result.prompt_roster_comparison.status, 'matching');
    assert.equal(result.rows.find(row => row.engine === 'chatgpt').change_pp, 34);
    assert.equal(result.rows.find(row => row.engine === 'perplexity').change_pp, -34);
    assert.equal(result.rows.find(row => row.engine === 'claude').change_pp, null);
    assert.equal(result.rows.find(row => row.engine === 'claude').assessment, 'incomplete_prompt_coverage');
    assert.deepEqual(result.rows.find(row => row.engine === 'claude').possible_complete_sample_change_pp, { minimum: 0, maximum: 34 });
    assert.equal(result.overall_visibility_comparison.change_pp, null);
    assert.deepEqual(result.measurement_mode_comparisons, {
      unclassified_engines: [],
      search_requested: { assessment: 'comparable_stored_samples', engines: ['chatgpt', 'perplexity'], baseline_score: 50, follow_up_score: 50, change_pp: 0 },
      model_only: { assessment: 'noncomparable_engine_samples', engines: ['claude'], baseline_score: null, follow_up_score: null, change_pp: null },
    });
    assert.match(markdown.stdout, /\| search_requested \| chatgpt, perplexity \| 50\/100 \| 50\/100 \| 0 pp \|/);
    assert.match(markdown.stdout, /\| model_only \| claude \| n\/a \| n\/a \| n\/a \|/);
    assert.deepEqual(result.source_window_context, { baseline: null, follow_up: null });
    assert.equal(run('--demo-comparison', '--json').stdout, json.stdout);
    for (const flags of [['--json', '--json'], ['--require-comparable'], ['--output', join(tmp, 'unused.json')], ['--demo']]) {
      const invalid = run('--demo-comparison', ...flags);
      assert.equal(invalid.status, 2, invalid.stderr);
      assert.equal(invalid.stdout, '');
    }
    assert.deepEqual(readdirSync(tmp), []);
    assert.doesNotMatch(markdown.stdout + json.stdout + markdown.stderr + json.stderr, /sentinel-never-send|DEMO_NETWORK_FORBIDDEN|synthetic-comparison-prompt/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('synthetic comparison inputs rehearse the real saved-file gate without overwriting evidence', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-comparison-inputs-'));
  const dbPath = join(tmp, 'not-created', 'audit.sqlite');
  const guard = 'data:text/javascript,' + encodeURIComponent("globalThis.fetch = () => { throw new Error('NETWORK_FORBIDDEN'); };");
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send' };
  const run = (...args) => spawnSync(process.execPath, ['--import', guard, CLI_PATH, ...args], { env, encoding: 'utf8', timeout: 15000 });
  try {
    const first = join(tmp, 'baseline.json');
    const second = join(tmp, 'follow-up.json');
    for (const [kind, path] of [['baseline', first], ['follow-up', second]]) {
      const printed = run('--demo-comparison-input', kind);
      assert.equal(printed.status, 0, printed.stderr);
      const snapshot = JSON.parse(printed.stdout);
      assert.equal(snapshot.synthetic, true);
      assert.match(snapshot.notice, /not a full audit export/i);
      assert.equal(snapshot.visibility.per_engine.find(row => row.engine === 'perplexity').measurement_mode, 'search_requested');
      assert.equal(snapshot.visibility.per_engine.some(row => row.engine === 'gemini'), false);
      const saved = run('--demo-comparison-input', kind, '--output', path);
      assert.equal(saved.status, 0, saved.stderr);
      assert.equal(saved.stdout, '');
      assert.equal(readFileSync(path, 'utf8'), printed.stdout);
      const overwrite = run('--demo-comparison-input', kind, '--output', path);
      assert.equal(overwrite.status, 1, overwrite.stderr);
      assert.equal(readFileSync(path, 'utf8'), printed.stdout);
    }
    const comparison = run('--compare-reports', first, second, '--json', '--require-comparable');
    assert.equal(comparison.status, 1, comparison.stderr);
    const result = JSON.parse(comparison.stdout);
    const demo = JSON.parse(run('--demo-comparison', '--json').stdout);
    assert.equal(result.synthetic, true);
    assert.deepEqual(result.rows, demo.rows);
    assert.deepEqual(result.measurement_mode_comparisons, demo.measurement_mode_comparisons);
    assert.equal(result.overall_visibility_comparison.change_pp, null);
    const review = run('--review-report-questions', first, second);
    assert.equal(review.status, 0, review.stderr);
    assert.equal(JSON.parse(review.stdout).prompt_roster_comparison.status, 'matching');
    for (const flags of [[], ['unknown'], ['baseline', '--output'], ['follow-up', '--json']]) {
      assert.equal(run('--demo-comparison-input', ...flags).status, 2);
    }
    assert.deepEqual(readdirSync(tmp).sort(), ['baseline.json', 'follow-up.json']);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('synthetic audit readiness rehearses the real gate without provider calls or a local database', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-demo-readiness-'));
  const dbPath = join(tmp, 'not-created', 'audit.sqlite');
  const networkGuard = 'data:text/javascript,' + encodeURIComponent(
    "globalThis.fetch = () => { process.stderr.write('DEMO_READINESS_NETWORK_FORBIDDEN'); throw new Error('network forbidden'); };",
  );
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send' };
  const run = (...args) => {
    const result = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--demo-readiness', ...args], { env, encoding: 'utf8', timeout: 15000 });
    assert.ifError(result.error);
    assert.doesNotMatch(result.stdout + result.stderr, /sentinel-never-send|DEMO_READINESS_NETWORK_FORBIDDEN|raw_response|synthetic-prompt|Which project planning tools/);
    assert.equal(existsSync(dirname(dbPath)), false);
    return result;
  };
  try {
    const partial = run();
    assert.equal(partial.status, 0, partial.stderr);
    const report = JSON.parse(partial.stdout);
    assert.equal(report.synthetic, true);
    assert.equal(report.evidence_status, 'partial');
    assert.deepEqual(report.per_engine.map(row => [row.engine, row.status, row.usable_prompts]), [
      ['chatgpt', 'complete', 3], ['claude', 'partial', 2],
    ]);
    const blocked = run('--require-ready', '--markdown');
    assert.equal(blocked.status, 1, blocked.stderr);
    assert.match(blocked.stdout, /^# Synthetic audit readiness/);
    assert.match(blocked.stdout, /Not real brand coverage or client evidence/);
    assert.match(blocked.stdout, /Partial coverage/);
    const ready = run('--engines', 'chatgpt', '--require-ready', '--markdown');
    assert.equal(ready.status, 0, ready.stderr);
    assert.match(ready.stdout, /Complete coverage/);
    assert.match(ready.stdout, /--demo-report/);
    assert.doesNotMatch(ready.stdout, /Export stored evidence with --audit-report/);
    const incompatible = run('--measurement-mode', 'search_requested', '--require-ready');
    assert.equal(incompatible.status, 1, incompatible.stderr);
    assert.equal(JSON.parse(incompatible.stdout).per_engine[1].status, 'incompatible_mode');
    for (const flags of [['--engines'], ['--engines', 'chatgpt,chatgpt'], ['--days', '7'], ['--max-capture-age-hours', '1'], ['--output', 'unused.json'], ['--markdown', '--markdown']]) {
      const invalid = run(...flags);
      assert.equal(invalid.status, 2, invalid.stderr);
      assert.equal(invalid.stdout, '');
    }
    assert.deepEqual(readdirSync(tmp), []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('saved audit JSON renders the exact aggregate summary without a database or network', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-render-report-'));
  const dbPath = join(tmp, 'not-created', 'audit.sqlite');
  const networkGuard = 'data:text/javascript,' + encodeURIComponent(
    "globalThis.fetch = () => { throw new Error('RENDER_NETWORK_FORBIDDEN'); };",
  );
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send' };
  try {
    const run = (...args) => spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, ...args], { env, encoding: 'utf8', timeout: 15000 });
    const demo = run('--demo-report');
    assert.equal(demo.status, 0, demo.stderr);
    const bundle = JSON.parse(demo.stdout);
    const { renderAuditMarkdown } = await import(pathToFileURL(join(dirname(CLI_PATH), 'core', 'audit-markdown.js')).href);
    const expected = renderAuditMarkdown(bundle);
    assert.match(expected, /Citation review: exported page only/);
    assert.equal(bundle.citations.identity_filter.applied, false);
    assert.match(expected, /Active questions only/);
    assert.match(expected, /Requested current-identity filter was not applied; historical evidence may be present/);
    assert.doesNotMatch(expected, /Current identity and active prompts only/);
    const filtered = structuredClone(bundle);
    filtered.citations.identity_filter.applied = true;
    assert.match(renderAuditMarkdown(filtered), /Recorded current-identity filter was applied/);
    const historical = structuredClone(bundle);
    historical.citations.identity_filter.selection = 'full_history';
    historical.citations.prompt_set_scope.selection = 'full_history';
    const historicalSummary = renderAuditMarkdown(historical);
    assert.match(historicalSummary, /Full historical identity scope was selected/);
    assert.match(historicalSummary, /Full historical question scope was selected/);
    historical.citations.identity_filter.applied = true;
    assert.throws(() => renderAuditMarkdown(historical), /Inconsistent saved citation identity scope/);
    const legacyScope = structuredClone(bundle);
    delete legacyScope.citations.identity_filter;
    delete legacyScope.citations.prompt_set_scope;
    const legacyScopeSummary = renderAuditMarkdown(legacyScope);
    assert.match(legacyScopeSummary, /Identity filter provenance unavailable/);
    assert.match(legacyScopeSummary, /Prompt scope provenance unavailable/);
    assert.doesNotMatch(legacyScopeSummary, /Current identity and active prompts only/);
    assert.ok(expected.indexOf('Ranked source attribution by engine') < expected.indexOf('Citation review: exported page only'));
    const reviewBundle = structuredClone(bundle);
    reviewBundle.citations.total_matching_rows = 6;
    reviewBundle.citations.has_more = true;
    const privateRow = { engine: 'chatgpt', measurement_mode: 'search_requested',
      prompt: 'private-citation-prompt', response_excerpt: 'private-citation-excerpt',
      cited_url: 'https://private-citation.example/path' };
    reviewBundle.citations.citations = [
      { ...privateRow, response_id: 'private-citation-1', citation_type: 'mention_without_link', cited_url: null, url_source: null, url_redacted: false },
      { ...privateRow, response_id: 'private-citation-2', citation_type: 'mention_with_link', url_source: 'provider_source', url_redacted: true },
      { ...privateRow, response_id: 'private-citation-3', citation_type: 'source_link_only', url_source: 'answer_text', url_redacted: false },
      { ...privateRow, response_id: 'private-citation-4', engine: 'claude', measurement_mode: 'model_only',
        citation_type: 'source_link_only', cited_url: null, url_source: null, url_redacted: false },
    ];
    const reviewSummary = renderAuditMarkdown(reviewBundle);
    assert.match(reviewSummary, /Exported rows: 4 of 6 matching rows/);
    assert.match(reviewSummary, /Synthetic evidence cannot be continued using a real brand database/);
    const continuing = structuredClone(reviewBundle);
    continuing.synthetic = false;
    continuing.citations.next_cursor = 'private-cursor';
    assert.match(renderAuditMarkdown(continuing), /--citation-page BRAND_ID --cursor CURSOR/);
    for (const changeScope of [
      (c) => { delete c.identity_filter; },
      (c) => { delete c.prompt_set_scope; },
      (c) => { c.identity_filter.selection = 'full_history'; },
      (c) => { c.prompt_set_scope.selection = 'full_history'; },
      (c) => { delete c.next_cursor; },
    ]) {
      const incompatible = structuredClone(continuing);
      changeScope(incompatible.citations);
      const summary = renderAuditMarkdown(incompatible);
      assert.match(summary, /cannot establish a compatible continuation/i);
      assert.doesNotMatch(summary, /--citation-page BRAND_ID --cursor CURSOR/);
    }
    assert.throws(() => renderAuditMarkdown({ ...bundle, citations: {
      ...bundle.citations, identity_filter: { selection: 'current_identity_only', applied: 'true' },
    } }));
    assert.match(reviewSummary, /\| chatgpt \| search requested \| 1 \| 1 \| 1 \| 1 \| 1 \| 1 \| 1 \|/);
    assert.match(reviewSummary, /\| claude \| model only \| 0 \| 0 \| 1 \| 0 \| 0 \| 1 \| 0 \|/);
    assert.match(reviewSummary, /not independently verified links/);
    assert.doesNotMatch(reviewSummary, /private-citation/);
    const legacyReview = structuredClone(reviewBundle);
    delete legacyReview.citations.citations[0].url_source;
    assert.match(renderAuditMarkdown(legacyReview), /Individual citation provenance unavailable/);
    const emptyReview = structuredClone(reviewBundle);
    emptyReview.citations.citations = [];
    emptyReview.citations.total_matching_rows = 0;
    emptyReview.citations.has_more = false;
    assert.match(renderAuditMarkdown(emptyReview), /No matching rows on the exported page; this does not establish zero visibility/);
    for (const corrupt of [
      (c) => { c.citations.has_more = false; },
      (c) => { c.citations.citations[1].response_id = c.citations.citations[0].response_id; },
      (c) => { c.citations.citations[0].engine = 'not-selected'; },
      (c) => { c.citations.citations[0].url_redacted = true; },
      (c) => { c.citations.citations[0].cited_url = 'https://private-citation.example/path'; },
    ]) {
      const invalid = structuredClone(reviewBundle);
      corrupt(invalid);
      assert.throws(() => renderAuditMarkdown(invalid), /Inconsistent saved citation page evidence/);
    }
    assert.match(expected, /\| example\.com \| chatgpt \| 1\/3 \| 1 \| \d{4}-\d{2}-\d{2}T/);
    assert.match(expected, /\| example\.org \| chatgpt \| 1\/3 \| 1 \| \d{4}-\d{2}-\d{2}T/);
    assert.doesNotMatch(expected, /\| example\.(?:com|org) \| claude \|/);
    assert.match(expected, /\| demo-rival\.example \| chatgpt \| search requested \| 1 \| 3 \|/);
    assert.match(expected, /\| demo-rival\.example \| claude \| model only \| 1 \| 2 \|/);
    assert.match(expected, /shortlist only; not a full loss count/i);
    assert.doesNotMatch(expected, /synthetic-prompt-2|Which project planning tools/);
    const lossSummary = bundle.content_gaps.loss_summary;
    assert.match(expected, new RegExp(`Full observed competitor-only losses: ${lossSummary.total_losing_prompt_count} distinct buyer questions?; ${lossSummary.total_losing_observation_count} prompt-engine observations?`));
    assert.match(expected, /Full observed losses \| Latest usable questions/);
    assert.match(expected, /\| chatgpt \| 1 \| 3 \|/);
    assert.match(expected, /\| claude \| 1 \| 2 \|/);
    const legacyLoss = structuredClone(bundle);
    delete legacyLoss.content_gaps.loss_summary;
    assert.match(renderAuditMarkdown(legacyLoss), /Full observed loss counts unavailable/);
    const noCompetitors = structuredClone(bundle);
    noCompetitors.content_gaps.losing_prompt_evidence.prompts = [];
    Object.assign(noCompetitors.content_gaps.loss_summary, {
      configured_competitor_count: 0, total_losing_prompt_count: 0,
      total_losing_observation_count: 0, shortlisted_prompt_count: 0,
      omitted_prompt_count: 0,
    });
    for (const engine of noCompetitors.content_gaps.loss_summary.per_engine) engine.losing_prompt_count = 0;
    assert.match(renderAuditMarkdown(noCompetitors), /No tracked competitors are configured; competitive losses cannot be assessed/);
    for (const corrupt of [
      (summary) => { summary.total_losing_observation_count += 1; },
      (summary) => { summary.shortlisted_prompt_count = 0; },
      (summary) => { summary.omitted_prompt_count += 1; },
      (summary) => { summary.per_engine[0].losing_prompt_count = 0; },
      (summary) => { summary.per_engine[0].usable_prompt_count += 1; },
      (summary) => { summary.per_engine.push(summary.per_engine[0]); },
      (summary) => { summary.configured_competitor_count = 0; },
    ]) {
      const invalid = structuredClone(bundle);
      corrupt(invalid.content_gaps.loss_summary);
      assert.throws(() => renderAuditMarkdown(invalid), /Inconsistent saved content-gap evidence/);
    }
    const gapBundle = structuredClone(bundle);
    // This older fixture mutates shortlist-only evidence and intentionally has no full counts.
    delete gapBundle.content_gaps.loss_summary;
    const originalGap = gapBundle.content_gaps.losing_prompt_evidence.prompts[0];
    const chatgptLoss = originalGap.observations.find(({ engine }) => engine === 'chatgpt');
    chatgptLoss.competitors_mentioned.push('second-rival.example');
    gapBundle.content_gaps.losing_prompt_evidence.prompts.push({
      ...originalGap, prompt_id: 'additional-private-prompt',
      observations: [{ ...chatgptLoss, response_id: 'additional-private-response', competitors_mentioned: ['demo-rival.example'] }],
    });
    const gapSummary = renderAuditMarkdown(gapBundle);
    assert.match(gapSummary, /\| demo-rival\.example \| chatgpt \| search requested \| 2 \| 3 \|/);
    assert.match(gapSummary, /\| second-rival\.example \| chatgpt \| search requested \| 1 \| 3 \|/);
    assert.doesNotMatch(gapSummary, /additional-private-prompt|additional-private-response|\| second-rival\.example \| claude \|/);
    assert.ok(gapSummary.indexOf('| demo-rival.example | chatgpt | search requested | 2 | 3 |') < gapSummary.indexOf('| second-rival.example | chatgpt | search requested | 1 | 3 |'));
    const conflictingMode = structuredClone(gapBundle);
    conflictingMode.content_gaps.losing_prompt_evidence.prompts[1].observations[0].measurement_mode = 'model_only';
    assert.throws(() => renderAuditMarkdown(conflictingMode), /Inconsistent saved content-gap evidence/);
    const impossibleCoverage = structuredClone(gapBundle);
    impossibleCoverage.content_gaps.observation_coverage.per_engine.find(({ engine }) => engine === 'chatgpt').usable_prompt_count = 1;
    assert.throws(() => renderAuditMarkdown(impossibleCoverage), /Inconsistent saved content-gap evidence/);
    gapBundle.content_gaps.losing_prompt_evidence.prompts.push(originalGap);
    assert.throws(() => renderAuditMarkdown(gapBundle), /Inconsistent saved content-gap evidence/);
    const outOfScope = structuredClone(bundle);
    outOfScope.content_gaps.losing_prompt_evidence.prompts[0].observations[0].engine = 'not-selected';
    assert.throws(() => renderAuditMarkdown(outOfScope), /Inconsistent saved content-gap evidence/);
    const legacy = structuredClone(bundle);
    for (const source of legacy.citations.top_sources) {
      delete source.per_engine_citation_count;
      delete source.per_engine_distinct_prompt_count;
      delete source.per_engine_last_observed_at;
    }
    const legacySummary = renderAuditMarkdown(legacy);
    assert.match(legacySummary, /Engine-level source attribution unavailable/);
    assert.match(legacySummary, /\| example\.com \| 1 \|/);
    assert.doesNotMatch(legacySummary, /\| example\.com \| chatgpt \|/);
    const shared = structuredClone(bundle);
    const source = shared.citations.top_sources.find(({ domain }) => domain === 'example.com');
    source.citation_count++;
    source.per_engine_citation_count.claude = 1;
    source.per_engine_distinct_prompt_count.claude = 1;
    source.per_engine_last_observed_at.claude = source.per_engine_last_observed_at.chatgpt;
    const claudeCoverage = shared.citations.source_observation_coverage.per_engine.find(({ engine }) => engine === 'claude');
    claudeCoverage.observations_with_rankable_sources = 1;
    claudeCoverage.with_rankable_sources_percent = 50;
    const sharedSummary = renderAuditMarkdown(shared);
    assert.match(sharedSummary, /\| example\.com \| chatgpt \| 1\/3 \| 1 \|/);
    assert.match(sharedSummary, /\| example\.com \| claude \| 1\/2 \| 1 \|/);
    assert.doesNotMatch(sharedSummary, /\| example\.org \| claude \|/);
    const inconsistent = structuredClone(bundle);
    inconsistent.citations.top_sources[0].per_engine_citation_count.chatgpt = 4;
    assert.throws(() => renderAuditMarkdown(inconsistent));
    inconsistent.citations.top_sources[0].citation_count = 4;
    assert.throws(() => renderAuditMarkdown(inconsistent));
    for (const [name, bytes] of [
      ['audit evidence.json', Buffer.from(demo.stdout, 'utf8')],
      ['utf8-bom.json', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(demo.stdout, 'utf8')])],
      ['windows-powershell.json', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(demo.stdout, 'utf16le')])],
    ]) {
      const path = join(tmp, name);
      writeFileSync(path, bytes);
      const result = run('--render-report', path);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, expected);
      assert.match(result.stdout, /^# Synthetic AI visibility summary/m);
      assert.doesNotMatch(result.stdout + result.stderr, /sentinel-never-send|RENDER_NETWORK_FORBIDDEN|Which project planning tools/);
      assert.deepEqual(readFileSync(path), bytes);
    }
    const compared = run('--compare-reports', join(tmp, 'audit evidence.json'), join(tmp, 'windows-powershell.json'));
    assert.equal(compared.status, 0, compared.stderr);
    assert.match(compared.stdout, /^# Synthetic audit comparison/m);
    assert.match(compared.stdout, /prompt roster changed or unavailable/);
    assert.match(compared.stdout, /Active question roster: unavailable/);
    assert.doesNotMatch(compared.stdout + compared.stderr, /sentinel-never-send|RENDER_NETWORK_FORBIDDEN|Which project planning tools/);
    const structured = run('--compare-reports', join(tmp, 'audit evidence.json'), join(tmp, 'windows-powershell.json'), '--json');
    assert.equal(structured.status, 0, structured.stderr);
    const parsedComparison = JSON.parse(structured.stdout);
    assert.equal(parsedComparison.schema_version, 1);
    assert.equal(parsedComparison.synthetic, true);
    assert.match(compared.stdout, /Stored source availability \(context only\)/);
    assert.ok(parsedComparison.source_window_context.baseline);
    assert.deepEqual(parsedComparison.source_window_context.baseline, parsedComparison.source_window_context.follow_up);
    assert.deepEqual(parsedComparison.source_window_context.baseline.per_engine,
      JSON.parse(demo.stdout).citations.source_observation_coverage.per_engine.map(({ observations_without_rankable_sources, ...row }) => row));
    assert.deepEqual(parsedComparison.prompt_roster_comparison, {
      status: 'unavailable', baseline_count: null, follow_up_count: null,
      unchanged: null, edited: null, added: null, removed: null,
    });
    assert.ok(parsedComparison.rows.length > 0);
    assert.ok(parsedComparison.rows.every((row) => row.change_pp === null));
    assert.equal(parsedComparison.overall_visibility_comparison.assessment, 'noncomparable_engine_samples');
    assert.equal(parsedComparison.overall_visibility_comparison.change_pp, null);
    assert.match(compared.stdout, /Overall visibility comparison: unavailable/);
    assert.doesNotMatch(structured.stdout + structured.stderr, /sentinel-never-send|RENDER_NETWORK_FORBIDDEN|Which project planning tools|synthetic-prompt|synthetic-demo/);
    // The opt-in gate preserves diagnostic output even when no delta is valid.
    for (const [flags, expectedOutput] of [[[], compared.stdout], [['--json'], structured.stdout]]) {
      const gated = run('--compare-reports', join(tmp, 'audit evidence.json'), join(tmp, 'windows-powershell.json'), '--require-comparable', ...flags);
      assert.equal(gated.status, 1, gated.stderr);
      assert.equal(gated.stdout, expectedOutput);
    }
    const comparable = {
      synthetic: true,
      scope: { brand_id: 'fixture', engines: ['chatgpt'], active_prompts_only: true },
      prompt_roster: { brand_id: 'fixture', prompts: [{ id: 'private-question', text: 'Private fixture question' }], count: 1 },
      visibility: {
        brand: { id: 'fixture', domain: 'fixture.example' },
        prompt_set_scope: { selection: 'active_only', active_prompt_count: 1 },
        configuration_comparability: { brand_updated_at: '2026-12-01T00:00:00.000Z', historical_settings_warning: false },
        identity_attribution: { last_identity_change_at: null },
        per_engine: [{ engine: 'chatgpt', measurement_mode: 'search_requested', score: 0,
          refreshed_at: '2026-12-10T00:00:00.000Z', coverage: { usable_prompts: 1, expected_prompts: 1, partial: false } }],
      },
    };
    const first = join(tmp, 'comparison-baseline.json');
    const second = join(tmp, 'comparison-follow-up.json');
    const newer = structuredClone(comparable);
    newer.visibility.per_engine[0].refreshed_at = '2026-12-11T00:00:00.000Z';
    writeFileSync(first, JSON.stringify(comparable));
    writeFileSync(second, JSON.stringify(newer));
    const changed = structuredClone(newer);
    changed.prompt_roster.prompts[0].text = 'Changed private fixture question';
    const changedPath = join(tmp, 'changed-questions.json');
    writeFileSync(changedPath, JSON.stringify(changed));
    const review = run('--review-report-questions', first, changedPath);
    assert.equal(review.status, 0, review.stderr);
    const reviewedQuestions = JSON.parse(review.stdout);
    assert.equal(reviewedQuestions.synthetic, true);
    assert.deepEqual(reviewedQuestions.changes.edited, [{ id: 'private-question',
      baseline_text: 'Private fixture question', follow_up_text: 'Changed private fixture question' }]);
    assert.match(reviewedQuestions.notice, /Private recorded question changes/);
    assert.doesNotMatch(run('--compare-reports', first, changedPath, '--json').stdout, /Changed private fixture question|private-question/);
    assert.equal(run('--review-report-questions', first).status, 2);
    const rejectedReview = run('--review-report-questions', first, join(tmp, 'missing-input.json'));
    assert.equal(rejectedReview.status, 1);
    assert.equal(rejectedReview.stdout, '');
    assert.doesNotMatch(rejectedReview.stderr, /Private fixture question|missing-input.json/);
    const gate = (...flags) => run('--compare-reports', first, second, ...flags);
    const passing = gate('--json', '--require-comparable');
    assert.equal(passing.status, 0, passing.stderr);
    assert.equal(passing.stdout, gate('--json').stdout);
    assert.equal(JSON.parse(passing.stdout).rows[0].change_pp, 0);
    assert.deepEqual(JSON.parse(passing.stdout).overall_visibility_comparison, {
      assessment: 'comparable_stored_samples', engines: ['chatgpt'],
      baseline_score: 0, follow_up_score: 0, change_pp: 0,
    });
    const passingMarkdown = gate('--require-comparable');
    assert.equal(passingMarkdown.status, 0, passingMarkdown.stderr);
    assert.equal(passingMarkdown.stdout, gate().stdout);
    assert.match(passingMarkdown.stdout, /Overall visibility comparison: 0\/100 to 0\/100 \(0 pp\)/);
    const savedComparison = join(tmp, 'saved comparison.json');
    const saved = gate('--require-comparable', '--output', savedComparison, '--json');
    assert.equal(saved.status, 0, saved.stderr);
    assert.equal(saved.stdout, '');
    assert.equal(readFileSync(savedComparison, 'utf8'), passing.stdout);
    const refused = gate('--output', savedComparison);
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, '');
    assert.match(refused.stderr, /could not save audit comparison/i);
    assert.equal(readFileSync(savedComparison, 'utf8'), passing.stdout);
    const sameInput = gate('--output', first);
    assert.equal(sameInput.status, 1);
    assert.deepEqual(JSON.parse(readFileSync(first, 'utf8')), comparable);
    const diagnostic = join(tmp, 'blocked comparison.md');
    const blockedSaved = run('--compare-reports', first, first, '--output', diagnostic, '--require-comparable');
    assert.equal(blockedSaved.status, 1);
    assert.equal(blockedSaved.stdout, '');
    assert.equal(readFileSync(diagnostic, 'utf8'), run('--compare-reports', first, first).stdout);
    const absent = join(tmp, 'not-created', 'comparison.json');
    const saveFailure = gate('--output', absent);
    assert.equal(saveFailure.status, 1);
    assert.equal(saveFailure.stdout, '');
    assert.match(saveFailure.stderr, /could not save audit comparison/i);
    const unused = join(tmp, 'unused comparison.json');
    const badInput = run('--compare-reports', first, join(tmp, 'missing-input.json'), '--output', unused);
    assert.equal(badInput.status, 1);
    assert.equal(badInput.stdout, '');
    assert.equal(existsSync(unused), false);
    for (const flags of [['--output'], ['--output', '--json'], ['--output', ' '],
      ['--output', unused, '--output', unused], ['--output', unused, '--json', '--json']]) {
      const invalid = gate(...flags);
      assert.equal(invalid.status, 2);
      assert.equal(invalid.stdout, '');
    }
    assert.equal(existsSync(unused), false);
    assert.equal(readdirSync(tmp).some((name) => name.startsWith('.digestseo-audit-')), false);
    for (const mutate of [
      (report) => report.scope.engines.push('claude'),
      (report) => { report.visibility.per_engine[0].measurement_mode = 'model_only'; },
      (report) => { report.prompt_roster.prompts[0].text = 'Changed fixture question'; },
      (report) => { report.visibility.configuration_comparability.historical_settings_warning = true; },
      (report) => { report.visibility.per_engine[0].refreshed_at = comparable.visibility.per_engine[0].refreshed_at; },
    ]) {
      const blocked = structuredClone(newer);
      mutate(blocked);
      writeFileSync(second, JSON.stringify(blocked));
      const diagnostic = gate('--json');
      const gated = gate('--json', '--require-comparable');
      assert.equal(diagnostic.status, 0, diagnostic.stderr);
      assert.equal(gated.status, 1, gated.stderr);
      assert.equal(gated.stdout, diagnostic.stdout);
      assert.equal(JSON.parse(gated.stdout).overall_visibility_comparison.change_pp, null);
      assert.doesNotMatch(gated.stdout + gated.stderr, /private-question|Private fixture question|Changed fixture question|fixture\.example|RENDER_NETWORK_FORBIDDEN/);
    }
    const invalid = join(tmp, 'invalid.json');
    for (const bytes of ['{private-invalid-json', '{"synthetic":false}', Buffer.from([0xff, 0xff])]) {
      writeFileSync(invalid, bytes);
      const result = run('--render-report', invalid);
      assert.notEqual(result.status, 0);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /saved audit report/i);
      assert.doesNotMatch(result.stderr, /private-invalid-json|sentinel-never-send/);
    }
    const huge = join(tmp, 'too-large.json');
    writeFileSync(huge, '');
    truncateSync(huge, 32 * 1024 * 1024 + 1);
    for (const path of [huge, tmp, join(tmp, 'missing.json')]) {
      const result = run('--render-report', path);
      assert.notEqual(result.status, 0);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /saved audit report/i);
    }
    for (const args of [['--render-report'], ['--render-report', '--markdown'], ['--render-report', invalid, '--markdown']]) {
      const result = run(...args);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
    }
    for (const path of [invalid, huge, tmp, join(tmp, 'missing.json')]) {
      const result = run('--compare-reports', join(tmp, 'audit evidence.json'), path);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /saved audit reports/i);
      assert.doesNotMatch(result.stderr, /private-invalid-json|sentinel-never-send/);
      const jsonResult = run('--compare-reports', join(tmp, 'audit evidence.json'), path, '--json');
      assert.equal(jsonResult.status, 1);
      assert.equal(jsonResult.stdout, '');
      assert.match(jsonResult.stderr, /saved audit reports/i);
      assert.doesNotMatch(jsonResult.stderr, /private-invalid-json|sentinel-never-send/);
    }
    for (const args of [['--compare-reports'], ['--compare-reports', invalid], ['--compare-reports', invalid, '--markdown'],
      ['--compare-reports', invalid, '--json'], ['--compare-reports', invalid, invalid, '--json', '--json'],
      ['--compare-reports', invalid, invalid, '--require-comparable', '--require-comparable'],
      ['--compare-reports', invalid, invalid, '--require-comparable', '--markdown'], ['--require-comparable']]) {
      const result = run(...args);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
    }
    assert.equal(existsSync(dirname(dbPath)), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

function assertCompetitiveEvidence(report) {
  const receipt = ({ run_id, response_id }) => ({ run_id, response_id });
  const comparison = report.comparison.mention_evidence_samples;
  const evidence = report.comparison_observations;
  assert.deepEqual(evidence.brand.map(receipt), comparison.brand.map(receipt));
  assert.equal(evidence.brand.length, 3);
  for (const observation of evidence.brand) {
    assert.equal(observation.brand_mentioned, true);
    assert.equal(observation.requested_competitor, null);
    assert.equal(observation.active_prompt, true);
  }
  assert.deepEqual(evidence.competitors.map(({ domain }) => domain), comparison.competitors.map(({ domain }) => domain));
  assert.equal(evidence.competitors.length, 1);
  for (const [index, { domain, observations }] of evidence.competitors.entries()) {
    assert.deepEqual(observations.map(receipt), comparison.competitors[index].samples.map(receipt));
    assert.equal(observations.length, 3);
    for (const observation of observations) {
      assert.equal(observation.requested_competitor, domain);
      assert.ok(observation.competitors_mentioned.includes(domain));
      assert.match(observation.response_excerpt, /demo-rival\.example/);
    }
  }
  const losses = report.content_gaps.losing_prompt_evidence.prompts.flatMap(({ observations }) => observations);
  assert.deepEqual(report.content_gap_observations.map(receipt), losses.map(receipt));
  assert.equal(losses.length, 2);
  for (const [index, observation] of report.content_gap_observations.entries()) {
    assert.equal(observation.brand_id, report.scope.brand_id);
    assert.equal(observation.brand_mentioned, false);
    assert.equal(observation.active_prompt, true);
    assert.equal(observation.requested_competitor, losses[index].competitors_mentioned[0]);
    assert.equal(observation.measurement_mode, losses[index].measurement_mode);
    assert.match(observation.response_excerpt, /demo-rival\.example/);
  }
  assert.match(report.competitive_evidence_note, /shortlist.*not.*independently verified citations/i);
}

test('CLI inspects exact saved audit observation variants offline', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-saved-observation-'));
  const dbPath = join(tmp, 'not-created', 'audit.sqlite');
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send' };
  const guard = 'data:text/javascript,' + encodeURIComponent("globalThis.fetch = () => { throw new Error('OFFLINE_NETWORK_FORBIDDEN'); };");
  const run = (...args) => spawnSync(process.execPath, ['--import', guard, CLI_PATH, ...args], { env, encoding: 'utf8', timeout: 15000 });
  try {
    const demo = run('--demo-report');
    assert.equal(demo.status, 0, demo.stderr);
    const bundle = JSON.parse(demo.stdout);
    const receipt = bundle.comparison_observations.competitors[0].observations.find((item) =>
      bundle.content_gap_observations.some((gap) => gap.run_id === item.run_id && gap.response_id === item.response_id));
    assert.ok(receipt);
    const file = join(tmp, 'private saved report.json');
    writeFileSync(file, '\uFEFF' + JSON.stringify(bundle), 'utf16le');
    const original = readFileSync(file);
    const inspect = (...args) => run('--inspect-report-observation', file, ...args);
    const result = inspect(receipt.run_id, receipt.response_id);
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.synthetic, true);
    assert.match(output.notice, /synthetic.*not independently verified/i);
    assert.ok(output.matches.some(({ role, observation }) => role === 'competitor_mention' && observation.requested_competitor === receipt.requested_competitor));
    assert.ok(output.matches.some(({ role }) => role === 'content_gap'));
    assert.ok(output.matches.every(({ observation }) => observation.run_id === receipt.run_id && observation.response_id === receipt.response_id));
    assert.deepEqual(output.matches.find(({ role }) => role === 'competitor_mention').observation, receipt);
    assert.deepEqual(readFileSync(file), original);
    const list = () => run('--list-report-observations', file);
    const indexed = list();
    assert.equal(indexed.status, 0, indexed.stderr);
    const index = JSON.parse(indexed.stdout);
    assert.equal(index.synthetic, true);
    assert.match(index.notice, /synthetic.*representative/i);
    const allEmbedded = [...bundle.source_observations, ...bundle.comparison_observations.brand,
      ...bundle.comparison_observations.competitors.flatMap(({ observations }) => observations),
      ...bundle.content_gap_observations];
    assert.equal(index.observations.length, new Set(allEmbedded.map(({ run_id, response_id }) => JSON.stringify([run_id, response_id]))).size);
    const entry = index.observations.find(({ run_id, response_id }) => run_id === receipt.run_id && response_id === receipt.response_id);
    assert.equal(entry.engine, receipt.engine);
    assert.equal(entry.measurement_mode, receipt.measurement_mode);
    assert.deepEqual(entry.roles, [...new Set(output.matches.map(({ role }) => role))]);
    assert.ok(index.observations.every((item) => Object.keys(item).sort().join(',') === 'engine,measurement_mode,response_id,roles,run_id'));
    assert.deepEqual(readFileSync(file), original);
    const missing = inspect(receipt.run_id, 'private-missing-response');
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout, '');
    assert.match(missing.stderr, /not embedded/i);
    assert.doesNotMatch(missing.stderr, /private-missing-response|private saved report/);
    const mismatched = structuredClone(bundle);
    mismatched.comparison_observations.competitors[0].observations.find((item) => item.response_id === receipt.response_id).brand_id = 'private-foreign-brand';
    writeFileSync(file, JSON.stringify(mismatched));
    const invalid = inspect(receipt.run_id, receipt.response_id);
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, '');
    assert.doesNotMatch(invalid.stderr, /private-foreign-brand|private saved report/);
    const invalidIndex = list();
    assert.equal(invalidIndex.status, 1);
    assert.equal(invalidIndex.stdout, '');
    assert.doesNotMatch(invalidIndex.stderr, /private-foreign-brand|private saved report/);
    const conflicting = structuredClone(bundle);
    conflicting.content_gap_observations.find((item) => item.response_id === receipt.response_id).measurement_mode =
      receipt.measurement_mode === 'model_only' ? 'search_requested' : 'model_only';
    writeFileSync(file, JSON.stringify(conflicting));
    assert.equal(list().status, 1);
    const conflictingMode = inspect(receipt.run_id, receipt.response_id);
    assert.equal(conflictingMode.status, 1);
    assert.equal(conflictingMode.stdout, '');
    const conflictingEngine = structuredClone(bundle);
    const alternateEngine = bundle.scope.engines.find((engine) => engine !== receipt.engine);
    assert.ok(alternateEngine);
    conflictingEngine.content_gap_observations.find((item) => item.response_id === receipt.response_id).engine = alternateEngine;
    writeFileSync(file, JSON.stringify(conflictingEngine));
    assert.equal(list().status, 1);
    const invalidEngine = inspect(receipt.run_id, receipt.response_id);
    assert.equal(invalidEngine.status, 1);
    assert.equal(invalidEngine.stdout, '');
    assert.doesNotMatch(invalidEngine.stderr + conflictingMode.stderr, /private saved report/);
    const empty = { ...bundle, source_observations: [], comparison_observations: { brand: [], competitors: [] }, content_gap_observations: [] };
    writeFileSync(file, JSON.stringify(empty));
    const emptyIndex = list();
    assert.equal(emptyIndex.status, 0, emptyIndex.stderr);
    assert.deepEqual(JSON.parse(emptyIndex.stdout).observations, []);
    assert.equal(run('--list-report-observations', file, '--extra').status, 2);
    assert.equal(inspect(receipt.run_id).status, 2);
    assert.equal(existsSync(dirname(dbPath)), false);
    assert.doesNotMatch(result.stdout + result.stderr, /sentinel-never-send|OFFLINE_NETWORK_FORBIDDEN/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI lists stored brands for audit export without creating or changing a database', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-list-brands-'));
  const dbPath = join(tmp, 'brands.sqlite');
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send' };
  const networkGuard = 'data:text/javascript,' + encodeURIComponent(
    "globalThis.fetch = () => { process.stderr.write('LIST_NETWORK_FORBIDDEN\\n'); throw new Error('network forbidden'); };",
  );
  const list = () => spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--list-brands'], { env, encoding: 'utf8', timeout: 15000 });
  try {
    const missing = list();
    assert.ifError(missing.error);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /existing local database/);
    assert.equal(missing.stdout, '');
    assert.equal(existsSync(dbPath), false);
    const { openSqliteDb } = await import(pathToFileURL(join(dirname(CLI_PATH), 'db', 'sqlite.js')).href);
    const { seedDemoAudit } = await import(pathToFileURL(join(dirname(CLI_PATH), 'core', 'demo-data.js')).href);
    openSqliteDb(dbPath).close();
    const emptyBefore = readFileSync(dbPath);
    const empty = list();
    assert.equal(empty.status, 0, empty.stderr);
    assert.deepEqual(JSON.parse(empty.stdout).brands, []);
    assert.match(JSON.parse(empty.stdout).hint, /track_brand/);
    assert.deepEqual(readFileSync(dbPath), emptyBefore);
    const db = openSqliteDb(dbPath);
    try { await seedDemoAudit(db); } finally { db.close(); }
    const before = readFileSync(dbPath);
    const result = list();
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /sentinel-never-send|LIST_NETWORK_FORBIDDEN|raw_response|competitors|aliases|exclude_terms/);
    const { brands } = JSON.parse(result.stdout);
    assert.equal(brands.length, 1);
    assert.equal(brands[0].brand_id, 'synthetic-demo');
    assert.equal(brands[0].active_prompts, 3);
    assert.equal(typeof brands[0].name, 'string');
    assert.equal(typeof brands[0].domain, 'string');
    assert.equal(typeof brands[0].category_prompt_review_pending, 'boolean');
    assert.deepEqual(readFileSync(dbPath), before);
    const report = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--audit-report', brands[0].brand_id], { env, encoding: 'utf8', timeout: 15000 });
    assert.equal(report.status, 0, report.stderr);
    assert.equal(JSON.parse(report.stdout).scope.brand_id, brands[0].brand_id);
    assert.deepEqual(readFileSync(dbPath), before);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI reviews active buyer questions and advisory before a scan without changing the database', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-list-prompts-'));
  const dbPath = join(tmp, 'prompts.sqlite');
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send' };
  const guard = 'data:text/javascript,' + encodeURIComponent(
    "globalThis.fetch = () => { process.stderr.write('PROMPTS_NETWORK_FORBIDDEN\\n'); throw new Error('network forbidden'); };",
  );
  const run = (...args) => spawnSync(process.execPath, ['--import', guard, CLI_PATH, '--list-prompts', ...args], { env, encoding: 'utf8', timeout: 15000 });
  try {
    for (const args of [[], ['--markdown'], ['acme', '--markdown', '--markdown'], ['a'.repeat(129)]]) {
      assert.equal(run(...args).status, 2);
    }
    assert.equal(run('acme').status, 1);
    assert.equal(existsSync(dbPath), false);
    const { openSqliteDb } = await import(pathToFileURL(join(dirname(CLI_PATH), 'db', 'sqlite.js')).href);
    const db = openSqliteDb(dbPath);
    try {
      await db.upsertUser('test-user', 'test@example.invalid');
      await db.createBrand({
        id: 'acme', user_id: 'test-user', domain: 'acme.example', name: 'Acme',
        category: null, competitors: [], refresh_frequency: 'manual',
      }, [
        { id: 'p1', text: 'Is Acme good for teams?', intent_stage: 'comparison', shape: 'X for Y' },
        { id: 'p2', text: 'Which tools support A | <b>B</b>?', intent_stage: null, shape: null },
      ]);
      await db.createBrand({
        id: 'empty', user_id: 'test-user', domain: 'empty.example', name: 'Empty',
        category: 'Planning', competitors: [], refresh_frequency: 'manual',
      }, []);
    } finally { db.close(); }
    const before = readFileSync(dbPath);
    const result = run('acme');
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /sentinel-never-send|PROMPTS_NETWORK_FORBIDDEN|raw_response/);
    const review = JSON.parse(result.stdout);
    assert.equal(review.brand_id, 'acme');
    assert.equal(review.count, 2);
    assert.equal(review.prompts[0].text, 'Is Acme good for teams?');
    assert.equal(review.prompt_review.category_missing, true);
    assert.equal(review.prompt_review.prompts_naming_brand, 1);
    assert.equal(review.prompt_review.review_recommended, true);
    const markdown = run('acme', '--markdown');
    assert.equal(markdown.status, 0, markdown.stderr);
    assert.match(markdown.stdout, /Private active buyer-question review/);
    assert.match(markdown.stdout, /Active buyer questions: 2/);
    assert.match(markdown.stdout, /Questions naming the tracked brand: 1/);
    assert.match(markdown.stdout, /Is Acme good for teams\?/);
    assert.match(markdown.stdout, /Which tools support A &#124; &#60;b&#62;B&#60;\/b&#62;\?/);
    assert.match(markdown.stdout, /not classified/);
    assert.match(markdown.stdout, /set_prompts/);
    assert.doesNotMatch(markdown.stdout + markdown.stderr, /sentinel-never-send|PROMPTS_NETWORK_FORBIDDEN|<b>|\| p1 \|/);
    const empty = run('empty');
    assert.equal(empty.status, 0, empty.stderr);
    assert.deepEqual(JSON.parse(empty.stdout).prompts, []);
    const emptyMarkdown = run('empty', '--markdown');
    assert.equal(emptyMarkdown.status, 0, emptyMarkdown.stderr);
    assert.match(emptyMarkdown.stdout, /No active buyer questions; not ready to scan/);
    const unknown = run('unknown');
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown tracked brand ID/);
    assert.equal(unknown.stdout, '');
    assert.equal(run('unknown', '--markdown').status, 1);
    assert.deepEqual(readFileSync(dbPath), before);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI audit readiness reports missing, partial and complete stored evidence without a scan', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-audit-readiness-'));
  const dbPath = join(tmp, 'readiness.sqlite');
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send' };
  const guard = 'data:text/javascript,' + encodeURIComponent(
    "globalThis.fetch = () => { process.stderr.write('READINESS_NETWORK_FORBIDDEN\\n'); throw new Error('network forbidden'); };",
  );
  const run = (brand, ...flags) => spawnSync(process.execPath, ['--import', guard, CLI_PATH, '--audit-readiness', brand, ...flags], { env, encoding: 'utf8', timeout: 15000 });
  const read = (brand, ...flags) => {
    const result = run(brand, ...flags);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /sentinel-never-send|READINESS_NETWORK_FORBIDDEN|raw_response|synthetic-prompt|Which project planning tools|response_id|run_id/);
    return JSON.parse(result.stdout);
  };
  try {
    assert.equal(run('synthetic-demo').status, 1);
    assert.equal(existsSync(dbPath), false);
    const { openSqliteDb } = await import(pathToFileURL(join(dirname(CLI_PATH), 'db', 'sqlite.js')).href);
    const { seedDemoAudit } = await import(pathToFileURL(join(dirname(CLI_PATH), 'core', 'demo-data.js')).href);
    const db = openSqliteDb(dbPath);
    try {
      await seedDemoAudit(db);
      await db.createBrand({
        id: 'unscanned', user_id: 'synthetic-demo-user', domain: 'unscanned.example',
        name: 'Unscanned', category: 'Planning', competitors: [], refresh_frequency: 'manual',
      }, [{ id: 'unscanned-question', text: 'Which planning tools suit small teams?', intent_stage: 'comparison', shape: 'X for Y' }]);
      await db.createBrand({
        id: 'empty-roster', user_id: 'synthetic-demo-user', domain: 'empty.example',
        name: 'Empty', category: 'Planning', competitors: [], refresh_frequency: 'manual',
      }, []);
    } finally { db.close(); }
    const before = readFileSync(dbPath);
    const empty = read('empty-roster', '--engines', 'chatgpt');
    assert.equal(empty.evidence_status, 'no_active_prompts');
    assert.equal(empty.active_prompt_count, 0);
    const unscanned = read('unscanned', '--engines', 'chatgpt');
    assert.equal(unscanned.evidence_status, 'no_usable_observations');
    assert.equal(unscanned.active_prompt_count, 1);
    assert.equal(unscanned.per_engine[0].status, 'no_eligible_run');
    assert.equal(unscanned.per_engine[0].missing_prompts, 1);
    const partial = read('synthetic-demo', '--engines', 'chatgpt,claude,grok');
    assert.equal(partial.evidence_status, 'partial');
    assert.equal(partial.active_prompt_count, 3);
    assert.deepEqual(partial.per_engine.map(row => [row.engine, row.status, row.usable_prompts, row.missing_prompts]), [
      ['chatgpt', 'complete', 3, 0], ['claude', 'partial', 2, 1], ['grok', 'no_eligible_run', 0, 3],
    ]);
    assert.equal(typeof partial.category_prompt_review_pending, 'boolean');
    const complete = read('synthetic-demo', '--engines', 'chatgpt');
    assert.equal(complete.evidence_status, 'complete');
    // Automation can require complete coverage without changing the report
    // or interpreting a successful diagnostic as successful audit readiness.
    const gated = run('synthetic-demo', '--require-ready', '--engines', 'chatgpt');
    assert.ifError(gated.error);
    assert.equal(gated.status, 0, gated.stderr);
    assert.deepEqual(JSON.parse(gated.stdout), complete);
    const ageGate = run('synthetic-demo', '--engines', 'chatgpt', '--require-ready', '--max-capture-age-hours', '1');
    assert.ifError(ageGate.error);
    assert.equal(ageGate.status, 0, ageGate.stderr);
    const ageCheck = JSON.parse(ageGate.stdout).capture_age_check;
    assert.equal(ageCheck.max_age_hours, 1);
    assert.equal(ageCheck.all_within_limit, true);
    assert.equal(ageCheck.per_engine[0].status, 'within_limit');
    assert.equal(complete.capture_age_check, undefined);
    const exportReport = (brand, ...flags) => spawnSync(process.execPath, ['--import', guard, CLI_PATH, '--audit-report', brand, ...flags], { env, encoding: 'utf8', timeout: 15000 });
    const assertBlockedExport = (brand, flags, reason) => {
      const result = exportReport(brand, ...flags);
      assert.ifError(result.error);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /Stored audit export blocked/);
      assert.match(result.stderr, reason);
      assert.doesNotMatch(result.stderr, /sentinel-never-send|READINESS_NETWORK_FORBIDDEN|raw_response|synthetic-prompt|Which project planning tools|response_id|run_id/);
    };
    const checkedAfter = Date.now();
    const readyExport = exportReport('synthetic-demo', '--engines', 'chatgpt', '--require-ready', '--max-capture-age-hours', '1');
    assert.ifError(readyExport.error);
    assert.equal(readyExport.status, 0, readyExport.stderr);
    const gatedReport = JSON.parse(readyExport.stdout);
    assert.deepEqual(gatedReport.scope.engines, ['chatgpt']);
    assert.equal(gatedReport.readiness_gate.status, 'passed');
    assert.equal(gatedReport.readiness_gate.max_capture_age_hours, 1);
    assert.ok(Date.parse(gatedReport.readiness_gate.checked_at) >= checkedAfter);
    assert.ok(Date.parse(gatedReport.readiness_gate.checked_at) <= Date.now());
    const ungated = exportReport('synthetic-demo', '--engines', 'chatgpt');
    assert.equal(ungated.status, 0, ungated.stderr);
    assert.equal(JSON.parse(ungated.stdout).readiness_gate, undefined);
    const ageEvidence = join(tmp, 'age-gated.json');
    writeFileSync(ageEvidence, readyExport.stdout);
    const reviewed = spawnSync(process.execPath, ['--import', guard, CLI_PATH, '--render-report', ageEvidence], { env: { ...env, DIGESTSEO_DB_PATH: join(tmp, 'absent.sqlite') }, encoding: 'utf8', timeout: 15000 });
    assert.equal(reviewed.status, 0, reviewed.stderr);
    assert.match(reviewed.stdout, /Recorded export readiness gate: passed/);
    assert.ok(reviewed.stdout.includes(gatedReport.readiness_gate.checked_at));
    assert.match(reviewed.stdout, /Capture age limit: 1 hour\./);
    assert.doesNotMatch(reviewed.stdout + reviewed.stderr, /READINESS_NETWORK_FORBIDDEN|sentinel-never-send/);
    assert.equal(existsSync(join(tmp, 'absent.sqlite')), false);
    const readyMarkdown = exportReport('synthetic-demo', '--engines', 'chatgpt', '--require-ready', '--markdown');
    assert.ifError(readyMarkdown.error);
    assert.equal(readyMarkdown.status, 0, readyMarkdown.stderr);
    assert.match(readyMarkdown.stdout, /Recorded export readiness gate: passed/);
    assert.match(readyMarkdown.stdout, /Capture age limit: not required\./);
    assert.doesNotMatch(exportReport('synthetic-demo', '--engines', 'chatgpt', '--markdown').stdout, /Recorded export readiness gate/);
    // A scheduled export must never truncate the last successful evidence file.
    const savedJson = join(tmp, 'saved evidence.json');
    const savedMarkdown = join(tmp, 'saved summary.md');
    const notCreated = join(tmp, 'blocked.json');
    const scope = ['--engines', 'chatgpt', '--require-ready'];
    const saved = exportReport('synthetic-demo', ...scope, '--output', savedJson);
    assert.ifError(saved.error);
    assert.equal(saved.status, 0, saved.stderr);
    assert.equal(saved.stdout, '');
    const savedReport = JSON.parse(readFileSync(savedJson, 'utf8'));
    assert.deepEqual(savedReport.scope.engines, ['chatgpt']);
    assert.equal(savedReport.readiness_gate.status, 'passed');
    assert.equal(savedReport.readiness_gate.max_capture_age_hours, null);
    const savedMd = exportReport('synthetic-demo', ...scope, '--output', savedMarkdown, '--markdown');
    assert.equal(savedMd.status, 0, savedMd.stderr);
    assert.equal(savedMd.stdout, '');
    assert.match(readFileSync(savedMarkdown, 'utf8'), /Recorded export readiness gate: passed/);
    assert.match(readFileSync(savedMarkdown, 'utf8'), /Capture age limit: not required\./);
    const previous = readFileSync(savedJson);
    const filesBefore = readdirSync(tmp).sort();
    assertBlockedExport('synthetic-demo', ['--engines', 'chatgpt,claude', '--require-ready', '--output', savedJson], /Partial coverage/);
    assertBlockedExport('unscanned', [...scope, '--output', notCreated], /No usable observations/);
    assert.equal(existsSync(notCreated), false);
    for (const destination of [savedJson, dbPath, tmp, join(tmp, 'missing-directory', 'audit.json')]) {
      const rejected = exportReport('synthetic-demo', ...scope, '--output', destination);
      assert.ifError(rejected.error);
      assert.equal(rejected.status, 1, rejected.stderr);
      assert.equal(rejected.stdout, '');
      assert.match(rejected.stderr, /could not save audit report/i);
    }
    assert.deepEqual(readFileSync(savedJson), previous);
    assert.deepEqual(readdirSync(tmp).sort(), filesBefore);
    for (const flags of [['--output'], ['--output', ''], ['--output', '--require-ready'], ['--output', savedJson, '--output', savedMarkdown]]) {
      const invalid = exportReport('synthetic-demo', ...flags);
      assert.equal(invalid.status, 2, invalid.stderr);
      assert.equal(invalid.stdout, '');
    }
    assert.equal(run('synthetic-demo', '--output', notCreated).status, 2);
    assert.equal(existsSync(notCreated), false);
    assertBlockedExport('synthetic-demo', ['--engines', 'chatgpt,claude,grok', '--require-ready'], /Partial coverage/);
    assertBlockedExport('unscanned', ['--engines', 'chatgpt', '--require-ready'], /No usable observations/);
    assertBlockedExport('empty-roster', ['--engines', 'chatgpt', '--require-ready'], /No active questions/);
    assertBlockedExport('synthetic-demo', ['--engines', 'chatgpt,claude', '--measurement-mode', 'search_requested', '--require-ready', '--markdown'], /Incompatible mode/);
    const ageMissing = run('unscanned', '--engines', 'chatgpt', '--require-ready', '--max-capture-age-hours', '1');
    assert.equal(ageMissing.status, 1, ageMissing.stderr);
    assert.equal(JSON.parse(ageMissing.stdout).capture_age_check.per_engine[0].status, 'unavailable');
    const ageMarkdown = run('synthetic-demo', '--engines', 'chatgpt', '--require-ready', '--max-capture-age-hours', '1', '--markdown');
    assert.equal(ageMarkdown.status, 0, ageMarkdown.stderr);
    assert.match(ageMarkdown.stdout, /Latest stored capture age limit: 1 hour/);
    assert.match(ageMarkdown.stdout, /Within limit/);
    const gatedPartial = run('synthetic-demo', '--engines', 'chatgpt,claude,grok', '--require-ready');
    assert.ifError(gatedPartial.error);
    assert.equal(gatedPartial.status, 1, gatedPartial.stderr);
    assert.deepEqual(JSON.parse(gatedPartial.stdout), partial);
    for (const [brand, expected] of [['empty-roster', empty], ['unscanned', unscanned]]) {
      const result = run(brand, '--engines', 'chatgpt', '--require-ready');
      assert.ifError(result.error);
      assert.equal(result.status, 1, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), expected);
    }
    const markdown = (brand, ...flags) => {
      const result = run(brand, ...flags, '--markdown');
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, /sentinel-never-send|READINESS_NETWORK_FORBIDDEN|raw_response|synthetic-prompt|Which project planning tools|response_id|run_id|synthetic-demo|unscanned-question/);
      return result.stdout;
    };
    const partialMarkdown = markdown('synthetic-demo', '--engines', 'chatgpt,claude,grok');
    const gatedMarkdown = run('synthetic-demo', '--engines', 'chatgpt,claude,grok', '--require-ready', '--markdown');
    assert.ifError(gatedMarkdown.error);
    assert.equal(gatedMarkdown.status, 1, gatedMarkdown.stderr);
    assert.equal(gatedMarkdown.stdout, partialMarkdown);
    assert.match(partialMarkdown, /# Stored audit readiness/);
    assert.match(partialMarkdown, /\| chatgpt \| Complete \| 3\/3 \| 0 \|/);
    assert.match(partialMarkdown, /\| claude \| Partial \| 2\/3 \| 1 \|/);
    assert.match(partialMarkdown, /\| grok \| No eligible run \| 0\/3 \| 3 \|/);
    assert.match(partialMarkdown, /Check the incomplete engines before interpreting or comparing scores/);
    assert.match(markdown('empty-roster', '--engines', 'chatgpt'), /Add or approve buyer questions before scanning/);
    assert.match(markdown('unscanned', '--engines', 'chatgpt'), /Use --check-config to review configured engines/);
    assert.match(markdown('synthetic-demo', '--engines', 'chatgpt'), /Export stored evidence with --audit-report using the same scope/);
    assert.match(markdown('synthetic-demo', '--engines', 'chatgpt,claude', '--measurement-mode', 'search_requested'), /\| claude \| Incompatible mode \| unmeasured \| n\/a \|/);
    const filtered = read('synthetic-demo', '--engines', 'chatgpt,claude', '--measurement-mode', 'search_requested');
    assert.equal(filtered.measurement_mode, 'search_requested');
    assert.equal(filtered.evidence_status, 'partial');
    assert.deepEqual(filtered.per_engine.map(row => [row.engine, row.status, row.missing_prompts]), [
      ['chatgpt', 'complete', 0], ['claude', 'incompatible_mode', null],
    ]);
    const incompatibleGate = run('synthetic-demo', '--require-ready', '--engines', 'chatgpt,claude', '--measurement-mode', 'search_requested');
    assert.ifError(incompatibleGate.error);
    assert.equal(incompatibleGate.status, 1, incompatibleGate.stderr);
    assert.deepEqual(JSON.parse(incompatibleGate.stdout), filtered);
    assert.equal(run('missing').status, 1);
    for (const flags of [['--days', '7'], ['--markdown', '--markdown'], ['--markdown', '--engines', 'chatgpt'], ['--engines', 'chatgpt,chatgpt'], ['--measurement-mode', 'batch'], ['--require-ready', '--require-ready'], ['--require-ready', 'true'], ['--max-capture-age-hours', '1'], ['--require-ready', '--max-capture-age-hours', '0'], ['--require-ready', '--max-capture-age-hours', '2161'], ['--require-ready', '--max-capture-age-hours', '1.5'], ['--require-ready', '--max-capture-age-hours', '1', '--max-capture-age-hours', '2']]) {
      const invalid = run('synthetic-demo', ...flags);
      assert.equal(invalid.status, 2, invalid.stderr);
      assert.equal(invalid.stdout, '');
    }
    assert.deepEqual(readFileSync(dbPath), before);
    for (const flags of [['--max-capture-age-hours', '1'], ['--require-ready', '--require-ready'], ['--require-ready', '--max-capture-age-hours', '0']]) {
      const invalid = exportReport('synthetic-demo', ...flags);
      assert.ifError(invalid.error);
      assert.equal(invalid.status, 2, invalid.stderr);
      assert.equal(invalid.stdout, '');
    }
    const otherCommand = spawnSync(process.execPath, [CLI_PATH, '--citation-page', 'synthetic-demo', '--require-ready'], { env, encoding: 'utf8', timeout: 15000 });
    assert.ifError(otherCommand.error);
    assert.equal(otherCommand.status, 2, otherCommand.stderr);
    assert.equal(otherCommand.stdout, '');
    // Complete coverage alone can pass while the latest stored timestamp is old.
    // Updating only the test fixture's timestamps isolates the new gate.
    for (const [timestamp, expectedStatus] of [[Date.now() - 2 * 3_600_000, 'too_old'], [Date.now() + 3_600_000, 'future_timestamp']]) {
      const ageDb = openSqliteDb(dbPath);
      try {
        ageDb.raw.prepare('UPDATE prompt_responses SET captured_at = ? WHERE engine = ?').run(timestamp, 'chatgpt');
      } finally { ageDb.close(); }
      const ageBefore = readFileSync(dbPath);
      const plain = run('synthetic-demo', '--engines', 'chatgpt', '--require-ready');
      assert.equal(plain.status, 0, plain.stderr);
      const blocked = run('synthetic-demo', '--engines', 'chatgpt', '--require-ready', '--max-capture-age-hours', '1');
      assert.equal(blocked.status, 1, blocked.stderr);
      const diagnostic = JSON.parse(blocked.stdout);
      assert.equal(diagnostic.evidence_status, 'complete');
      assert.equal(diagnostic.capture_age_check.all_within_limit, false);
      assert.equal(diagnostic.capture_age_check.per_engine[0].status, expectedStatus);
      assertBlockedExport('synthetic-demo', ['--engines', 'chatgpt', '--require-ready', '--max-capture-age-hours', '1'], expectedStatus === 'too_old' ? /Too old/ : /Future timestamp/);
      assert.doesNotMatch(blocked.stdout + blocked.stderr, /sentinel-never-send|READINESS_NETWORK_FORBIDDEN/);
      assert.deepEqual(readFileSync(dbPath), ageBefore);
    }
    // Independently exercise review and historical-settings blockers even
    // when the selected engine has complete active-question coverage.
    const pendingDb = openSqliteDb(dbPath);
    try {
      pendingDb.raw.prepare('UPDATE brands SET category_prompt_review_pending = 1 WHERE id = ?').run('synthetic-demo');
    } finally { pendingDb.close(); }
    const pendingBefore = readFileSync(dbPath);
    const pending = read('synthetic-demo', '--engines', 'chatgpt');
    assert.equal(pending.evidence_status, 'complete');
    assert.equal(pending.category_prompt_review_pending, true);
    const pendingGate = run('synthetic-demo', '--engines', 'chatgpt', '--require-ready');
    assert.ifError(pendingGate.error);
    assert.equal(pendingGate.status, 1, pendingGate.stderr);
    assert.deepEqual(JSON.parse(pendingGate.stdout), pending);
    assertBlockedExport('synthetic-demo', ['--engines', 'chatgpt', '--require-ready'], /Category prompt review: pending/);
    assert.deepEqual(readFileSync(dbPath), pendingBefore);
    const settingsDb = openSqliteDb(dbPath);
    try {
      settingsDb.raw.prepare('UPDATE brands SET category_prompt_review_pending = 0, updated_at = ? WHERE id = ?').run(Date.now() + 1000, 'synthetic-demo');
    } finally { settingsDb.close(); }
    const settingsBefore = readFileSync(dbPath);
    const settings = read('synthetic-demo', '--engines', 'chatgpt');
    assert.equal(settings.evidence_status, 'complete');
    assert.equal(settings.category_prompt_review_pending, false);
    assert.equal(settings.per_engine[0].settings_warning, true);
    const settingsGate = run('synthetic-demo', '--engines', 'chatgpt', '--require-ready');
    assert.ifError(settingsGate.error);
    assert.equal(settingsGate.status, 1, settingsGate.stderr);
    assert.deepEqual(JSON.parse(settingsGate.stdout), settings);
    assertBlockedExport('synthetic-demo', ['--engines', 'chatgpt', '--require-ready'], /\| chatgpt \| Complete \| 3\/3 \| 0 \|[^\n]*\| yes \|/);
    assert.deepEqual(readFileSync(dbPath), settingsBefore);
    // A completed run can contain only failures. An identity change can
    // also invalidate previously usable observations without deleting them.
    const changedDb = openSqliteDb(dbPath);
    try {
      const unscannedBrand = await changedDb.getBrand('unscanned');
      const failedRun = await changedDb.createRun(unscannedBrand, 'chatgpt', 'live', 1);
      await changedDb.insertPromptResponse({
        run_id: failedRun.id, prompt_id: 'unscanned-question', engine: 'chatgpt',
        raw_response: '', brand_mentioned: 0, brand_cited_with_link: 0, cited_urls: [],
        competitors_mentioned: [], status: 'failed',
      });
      await changedDb.updateRun(failedRun.id, { status: 'completed', prompts_completed: 0, completed_at: Date.now() });
      await changedDb.createBrand({
        id: 'retired', user_id: 'synthetic-demo-user', domain: 'retired.example',
        name: 'Retired', category: 'Planning', competitors: [], refresh_frequency: 'manual',
      }, [{ id: 'retired-question', text: 'Which old planning tools suit small teams?', intent_stage: 'comparison', shape: 'X for Y' }]);
      const retiredBrand = await changedDb.getBrand('retired');
      const retiredRun = await changedDb.createRun(retiredBrand, 'chatgpt', 'live', 1);
      await changedDb.insertPromptResponse({
        run_id: retiredRun.id, prompt_id: 'retired-question', engine: 'chatgpt',
        raw_response: 'A stored answer to the retired question.', brand_mentioned: 0,
        brand_cited_with_link: 0, cited_urls: [], competitors_mentioned: [], status: 'ok',
      });
      await changedDb.updateRun(retiredRun.id, { status: 'completed', prompts_completed: 1, completed_at: Date.now() });
      await changedDb.replacePrompts('retired', [{ text: 'Which current planning tools suit small teams?', intent_stage: 'comparison', shape: 'X for Y' }]);
      const brand = await changedDb.getBrand('synthetic-demo');
      assert.equal(await changedDb.updateBrand(brand.id, {
        ...brand, name: 'Updated synthetic brand', category: 'New category',
        identity_changed: true, category_changed: true,
      }, brand.updated_at), true);
    } finally { changedDb.close(); }
    const changedBefore = readFileSync(dbPath);
    const failed = read('unscanned', '--engines', 'chatgpt');
    assert.equal(failed.evidence_status, 'no_usable_observations');
    assert.equal(failed.per_engine[0].status, 'no_eligible_run');
    assert.equal(failed.per_engine[0].missing_prompts, 1);
    const retired = read('retired', '--engines', 'chatgpt');
    assert.equal(retired.evidence_status, 'no_usable_observations');
    assert.equal(retired.per_engine[0].status, 'no_usable_active_prompts');
    assert.equal(retired.per_engine[0].missing_prompts, 1);
    const stale = read('synthetic-demo', '--engines', 'chatgpt,claude');
    assert.equal(stale.evidence_status, 'no_usable_observations');
    assert.equal(stale.category_prompt_review_pending, true);
    assert.deepEqual(stale.per_engine.map(row => row.status), ['stale_identity', 'stale_identity']);
    const staleMarkdown = markdown('synthetic-demo', '--engines', 'chatgpt,claude');
    assert.match(staleMarkdown, /Category prompt review: pending/);
    assert.match(staleMarkdown, /Review the category questions before a new scan/);
    assert.match(staleMarkdown, /\| chatgpt \| Stale identity \|/);
    assert.match(staleMarkdown, /requires separate authorization and may incur provider charges/);
    assert.deepEqual(readFileSync(dbPath), changedBefore);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('stored audit export uses an existing local database without provider calls or mutations', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-stored-report-'));
  const dbPath = join(tmp, 'audit.sqlite');
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send', ANTHROPIC_API_KEY: 'sentinel-never-send' };
  const networkGuard = 'data:text/javascript,' + encodeURIComponent(
    "globalThis.fetch = () => { process.stderr.write('REPORT_NETWORK_FORBIDDEN\\n'); throw new Error('network forbidden'); };",
  );
  const run = (brand, ...flags) => spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--audit-report', brand, ...flags], { env, encoding: 'utf8', timeout: 15000 });
  try {
    const missing = run('synthetic-demo');
    assert.notEqual(missing.status, 0);
    assert.equal(missing.stdout, '');
    assert.equal(existsSync(dbPath), false);
    const { openSqliteDb } = await import(pathToFileURL(join(dirname(CLI_PATH), 'db', 'sqlite.js')).href);
    const { seedDemoAudit } = await import(pathToFileURL(join(dirname(CLI_PATH), 'core', 'demo-data.js')).href);
    const db = openSqliteDb(dbPath);
    try {
      await seedDemoAudit(db);
      await db.createBrand({
        id: 'no-rivals', user_id: 'synthetic-demo-user', domain: 'no-rivals.example',
        name: 'No Rivals', category: 'Planning', competitors: [], refresh_frequency: 'manual',
      }, [{ id: 'no-rivals-prompt', text: 'Which planning tools suit small teams?', intent_stage: 'comparison', shape: 'X for Y' }]);
      const brand = await db.getBrand('no-rivals');
      const scan = await db.createRun(brand, 'chatgpt', 'live', 1);
      await db.insertPromptResponse({
        run_id: scan.id, prompt_id: 'no-rivals-prompt', engine: 'chatgpt',
        raw_response: 'No Rivals is a synthetic planning tool.', brand_mentioned: 1,
        brand_cited_with_link: 0, cited_urls: [], competitors_mentioned: [], status: 'ok',
      });
      await db.updateRun(scan.id, { status: 'completed', prompts_completed: 1, completed_at: Date.now() });
      const priorScan = await db.createRun(brand, 'chatgpt', 'batch', 1);
      await db.insertPromptResponse({
        run_id: priorScan.id, prompt_id: 'no-rivals-prompt', engine: 'chatgpt',
        raw_response: 'No brand was mentioned in the older synthetic sample.', brand_mentioned: 0,
        brand_cited_with_link: 0, cited_urls: [], competitors_mentioned: [], status: 'ok',
      });
      const priorTime = Date.now() - 8 * 86400000;
      await db.updateRun(priorScan.id, { status: 'completed', prompts_completed: 1, completed_at: priorTime });
      db.raw.prepare('UPDATE runs SET started_at = ? WHERE id = ?').run(priorTime, priorScan.id);
      db.raw.prepare('UPDATE prompt_responses SET captured_at = ? WHERE run_id = ?').run(priorTime, priorScan.id);
      await db.createBrand({
        id: 'no-mentions', user_id: 'synthetic-demo-user', domain: 'no-mentions.example',
        name: 'No Mentions', category: 'Planning', competitors: ['rival.example'], refresh_frequency: 'manual',
      }, [{ id: 'no-mentions-prompt', text: 'Which tools are useful?', intent_stage: 'comparison', shape: 'X for Y' }]);
      const noMentions = await db.getBrand('no-mentions');
      const noMentionsScan = await db.createRun(noMentions, 'chatgpt', 'live', 1);
      await db.insertPromptResponse({
        run_id: noMentionsScan.id, prompt_id: 'no-mentions-prompt', engine: 'chatgpt',
        raw_response: 'No relevant options were listed.', brand_mentioned: 0,
        brand_cited_with_link: 0, cited_urls: [], competitors_mentioned: [], status: 'ok',
      });
      await db.updateRun(noMentionsScan.id, { status: 'completed', prompts_completed: 1, completed_at: Date.now() });
    } finally { db.close(); }
    const before = readFileSync(dbPath);
    const result = run('synthetic-demo');
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /sentinel-never-send|REPORT_NETWORK_FORBIDDEN/);
    const report = JSON.parse(result.stdout);
    assert.equal(report.synthetic, false);
    assert.equal(report.scope.brand_id, 'synthetic-demo');
    assert.equal(report.scope.active_prompts_only, true);
    assert.equal(report.scope.comparison_and_citation_days, 30);
    assert.equal(report.scope.citation_current_identity_only, true);
    assert.equal(report.scope.citation_page_limit, 100);
    assert.equal(report.scope.measurement_mode, undefined);
    assert.equal(report.history.days, 30);
    assert.equal(report.history.granularity, 'weekly');
    assert.equal(report.history.identity_scope.selection, 'current_identity_only');
    assert.equal(report.history.prompt_set_scope.selection, 'active_only');
    assert.equal(report.history.series.length, 1);
    const storedWeek = report.history.series[0].date;
    assert.deepEqual(report.history.measurement_scope.by_bucket[storedWeek].chatgpt.search_requested, { brand_mentions: 2, usable_prompts: 3, score: 67 });
    assert.deepEqual(report.history.measurement_scope.by_bucket[storedWeek].claude.model_only, { brand_mentions: 1, usable_prompts: 2, score: 50 });
    assert.equal(report.prompt_roster.prompts.length, 3);
    assert.ok(report.source_observations.length > 0);
    assertCompetitiveEvidence(report);
    const gapReceipt = report.content_gap_observations.find((item) => item.provider_source_urls.length > 0 && item.competitors_mentioned.includes('demo-rival.example'));
    assert.ok(gapReceipt);
    const sourceUrl = gapReceipt.provider_source_urls[0].url;
    const focused = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--observation', 'synthetic-demo', gapReceipt.run_id, gapReceipt.response_id, '--focus-competitor', 'demo-rival.example', '--focus-source-url', sourceUrl], { env, encoding: 'utf8', timeout: 15000 });
    assert.ifError(focused.error);
    assert.equal(focused.status, 0, focused.stderr);
    const focusedEvidence = JSON.parse(focused.stdout);
    assert.equal(focusedEvidence.response_id, gapReceipt.response_id);
    assert.equal(focusedEvidence.requested_competitor, 'demo-rival.example');
    assert.equal(focusedEvidence.requested_source_url, sourceUrl);
    assert.equal(focusedEvidence.provider_source_urls[0].url, sourceUrl);
    assert.match(focusedEvidence.response_excerpt, /demo-rival\.example/);
    assert.doesNotMatch(focused.stdout + focused.stderr, /sentinel-never-send|REPORT_NETWORK_FORBIDDEN/);
    const foreign = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--observation', 'no-rivals', gapReceipt.run_id, gapReceipt.response_id], { env, encoding: 'utf8', timeout: 15000 });
    assert.notEqual(foreign.status, 0);
    assert.equal(foreign.stdout, '');
    assert.match(foreign.stderr, /stored observation/i);
    assert.equal(report.citations.has_more, false);
    assert.match(report.notice, /stored.*not.*fresh/i);
    assert.deepEqual(readFileSync(dbPath), before);
    for (const [mode, engine, score, mentions, citationRows] of [
      ['search_requested', 'chatgpt', 67, 2, 2],
      ['model_only', 'claude', 50, 1, 1],
    ]) {
      const filtered = run('synthetic-demo', '--measurement-mode', mode, '--engines', 'chatgpt,claude', '--days', '7');
      assert.ifError(filtered.error);
      assert.equal(filtered.status, 0, filtered.stderr);
      const evidence = JSON.parse(filtered.stdout);
      assert.equal(evidence.scope.measurement_mode, mode);
      assert.equal(evidence.visibility.overall_score, score);
      assert.deepEqual(evidence.visibility.per_engine.map(({ engine }) => engine), [engine]);
      assert.equal(evidence.comparison.your_mentions, mentions);
      assert.equal(evidence.citations.total_matching_rows, citationRows);
      assert.equal(evidence.citations.total_source_domains, mode === 'search_requested' ? 2 : 0);
      for (const section of ['visibility', 'history', 'comparison', 'content_gaps']) {
        assert.equal(evidence[section].measurement_scope.measurement_mode_filter, mode, section);
      }
      assert.equal(evidence.citations.measurement_mode_filter, mode);
      const savedEvidence = join(tmp, 'saved-filtered-audit.json');
      writeFileSync(savedEvidence, filtered.stdout);
      const reviewEnv = { ...env, DIGESTSEO_DB_PATH: join(tmp, 'not-created', 'other.sqlite') };
      for (const command of ['--render-citation-page', '--render-source-window']) {
        const review = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, command, savedEvidence], { env: reviewEnv, encoding: 'utf8', timeout: 15000 });
        assert.ifError(review.error);
        assert.equal(review.status, 0, review.stderr);
        assert.match(review.stdout, new RegExp('request mode: ' + mode.replace('_', ' ') + '\\.'));
        assert.doesNotMatch(review.stdout + review.stderr, /Synthetic demonstration only|https:\/\/|synthetic-demo|sentinel-never-send|REPORT_NETWORK_FORBIDDEN/);
      }
      assert.equal(readFileSync(savedEvidence, 'utf8'), filtered.stdout);
      assert.equal(existsSync(reviewEnv.DIGESTSEO_DB_PATH), false);
      writeFileSync(savedEvidence, JSON.stringify({ ...evidence, scope: { ...evidence.scope, comparison_and_citation_days: 8 } }));
      for (const command of ['--render-citation-page', '--render-source-window']) {
        const rejected = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, command, savedEvidence], { env: reviewEnv, encoding: 'utf8', timeout: 15000 });
        assert.equal(rejected.status, 1);
        assert.equal(rejected.stdout, '');
        assert.doesNotMatch(rejected.stderr, /saved-filtered-audit|synthetic-demo/);
      }
      assert.deepEqual(evidence.history.measurement_scope.mixed_mode_engines, []);
      const receipts = [...evidence.source_observations, ...evidence.comparison_observations.brand, ...evidence.comparison_observations.competitors.flatMap(({ observations }) => observations), ...evidence.content_gap_observations];
      assert.ok(receipts.length > 0);
      assert.ok(receipts.every((receipt) => receipt.engine === engine && receipt.measurement_mode === mode));
      const filteredMarkdown = run('synthetic-demo', '--measurement-mode', mode, '--markdown');
      assert.equal(filteredMarkdown.status, 0, filteredMarkdown.stderr);
      assert.match(filteredMarkdown.stdout, new RegExp('Selected request mode: ' + mode + '\\.'));
      assert.doesNotMatch(filtered.stdout + filtered.stderr + filteredMarkdown.stdout + filteredMarkdown.stderr, /sentinel-never-send|REPORT_NETWORK_FORBIDDEN/);
      assert.deepEqual(readFileSync(dbPath), before);
    }
    const unavailableMode = run('synthetic-demo', '--engines', 'claude', '--measurement-mode', 'search_requested');
    assert.notEqual(unavailableMode.status, 0);
    assert.equal(unavailableMode.stdout, '');
    assert.match(unavailableMode.stderr, /check_visibility/);
    assert.deepEqual(readFileSync(dbPath), before);
    const scoped = run('synthetic-demo', '--engines', 'claude', '--days', '7');
    assert.ifError(scoped.error);
    assert.equal(scoped.status, 0, scoped.stderr);
    const scopedReport = JSON.parse(scoped.stdout);
    assert.deepEqual(scopedReport.scope.engines, ['claude']);
    assert.equal(scopedReport.scope.comparison_and_citation_days, 7);
    assert.equal(scopedReport.visibility.overall_score, 50);
    assert.deepEqual(scopedReport.visibility.per_engine.map(({ engine }) => engine), ['claude']);
    assert.deepEqual(scopedReport.visibility.unmeasured_engines, []);
    for (const section of ['history', 'comparison', 'citations', 'content_gaps']) {
      assert.deepEqual(scopedReport[section].engine_scope.requested_engines, ['claude'], section);
    }
    for (const section of ['history', 'comparison', 'citations']) assert.equal(scopedReport[section].days, 7, section);
    assert.equal(scopedReport.comparison.your_mentions, 1);
    assert.equal(scopedReport.citations.total_source_domains, 0);
    assert.deepEqual(scopedReport.source_observations, []);
    const scopedObservations = [...scopedReport.comparison_observations.brand, ...scopedReport.comparison_observations.competitors.flatMap(({ observations }) => observations), ...scopedReport.content_gap_observations];
    assert.ok(scopedObservations.length > 0);
    assert.ok(scopedObservations.every(({ engine }) => engine === 'claude'));
    const scopedMarkdown = run('synthetic-demo', '--days', '7', '--engines', 'claude', '--markdown');
    assert.equal(scopedMarkdown.status, 0, scopedMarkdown.stderr);
    assert.match(scopedMarkdown.stdout, /Selected engines: claude\./);
    assert.match(scopedMarkdown.stdout, /## Weekly visibility history \(7 UTC calendar days\)/);
    assert.match(scopedMarkdown.stdout, /## Competitor comparison \(7-day stored window\)/);
    assert.match(scopedMarkdown.stdout, /## Source evidence \(7-day stored window\)/);
    assert.doesNotMatch(scopedMarkdown.stdout, /\bchatgpt\b|sentinel-never-send|REPORT_NETWORK_FORBIDDEN/);
    const savedScope = join(tmp, 'scoped-evidence.json');
    writeFileSync(savedScope, scoped.stdout, 'utf8');
    const absentDb = join(tmp, 'never-created', 'other.sqlite');
    const savedMarkdown = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--render-report', savedScope], {
      env: { ...env, DIGESTSEO_DB_PATH: absentDb }, encoding: 'utf8', timeout: 15000,
    });
    assert.ifError(savedMarkdown.error);
    assert.equal(savedMarkdown.status, 0, savedMarkdown.stderr);
    assert.equal(savedMarkdown.stdout, scopedMarkdown.stdout);
    const savedComparison = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--compare-reports', savedScope, savedScope], {
      env: { ...env, DIGESTSEO_DB_PATH: absentDb }, encoding: 'utf8', timeout: 15000,
    });
    assert.ifError(savedComparison.error);
    assert.equal(savedComparison.status, 0, savedComparison.stderr);
    assert.match(savedComparison.stdout, /^# Stored audit comparison/m);
    assert.match(savedComparison.stdout, /\| claude \| 50\/100 .*\| 50\/100 .*\| n\/a \|/);
    assert.doesNotMatch(savedComparison.stdout + savedComparison.stderr, /sentinel-never-send|REPORT_NETWORK_FORBIDDEN|Which project planning tools/);
    assert.equal(existsSync(dirname(absentDb)), false);
    assert.equal(readFileSync(savedScope, 'utf8'), scoped.stdout);
    assert.deepEqual(readFileSync(dbPath), before);
    const mixed = run('synthetic-demo', '--engines', 'claude, gemini', '--days', '90');
    assert.equal(mixed.status, 0, mixed.stderr);
    const mixedReport = JSON.parse(mixed.stdout);
    assert.deepEqual(mixedReport.scope.engines, ['claude', 'gemini']);
    assert.deepEqual(mixedReport.visibility.unmeasured_engines, ['gemini']);
    assert.equal(mixedReport.history.days, 90);
    assert.equal(mixedReport.visibility.overall_score, 50);
    assert.deepEqual(readFileSync(dbPath), before);
    const markdown = run('synthetic-demo', '--markdown');
    assert.ifError(markdown.error);
    assert.equal(markdown.status, 0, markdown.stderr);
    assert.match(markdown.stdout, /^# Stored AI visibility summary/m);
    assert.match(markdown.stdout, /\| claude \| model only \| 50 \| 2\/3 \| 33-67 \|/);
    assert.match(markdown.stdout, /not independently verified/i);
    assert.match(markdown.stdout, /## Weekly visibility history \(30 UTC calendar days\)/);
    assert.match(markdown.stdout, /\| \d{4}-\d{2}-\d{2} \| chatgpt \| search requested \| 2\/3 \| 67 \|/);
    assert.match(markdown.stdout, /\| \d{4}-\d{2}-\d{2} \| claude \| model only \| 1\/2 \| 50 \|/);
    assert.match(markdown.stdout, /Missing weeks, engines and modes are unmeasured, not zero/i);
    assert.doesNotMatch(markdown.stdout + markdown.stderr, /sentinel-never-send|REPORT_NETWORK_FORBIDDEN|Which project planning tools|https:\/\/example\.com\/synthetic-demo|Synthetic demo: Synthetic Demo Northstar/);
    assert.deepEqual(readFileSync(dbPath), before);
    const empty = run('no-rivals');
    assert.ifError(empty.error);
    assert.equal(empty.status, 0, empty.stderr);
    const emptyReport = JSON.parse(empty.stdout);
    assert.deepEqual(emptyReport.comparison_observations, { brand: [], competitors: [] });
    assert.deepEqual(emptyReport.content_gap_observations, []);
    assert.equal(emptyReport.comparison.observation_coverage.status, 'not_compared');
    assert.equal(emptyReport.history.series.length, 2);
    const olderWeek = emptyReport.history.series[0].date;
    const newerWeek = emptyReport.history.series[1].date;
    assert.deepEqual(emptyReport.history.measurement_scope.by_bucket[olderWeek].chatgpt.model_only, { brand_mentions: 0, usable_prompts: 1, score: 0 });
    assert.deepEqual(emptyReport.history.measurement_scope.by_bucket[newerWeek].chatgpt.search_requested, { brand_mentions: 1, usable_prompts: 1, score: 100 });
    assert.deepEqual(emptyReport.history.measurement_scope.mixed_mode_engines, ['chatgpt']);
    const olderMode = run('no-rivals', '--engines', 'chatgpt', '--measurement-mode', 'model_only');
    assert.equal(olderMode.status, 0, olderMode.stderr);
    const olderModeReport = JSON.parse(olderMode.stdout);
    assert.equal(olderModeReport.visibility.overall_score, 0);
    assert.equal(olderModeReport.visibility.per_engine[0].measurement_mode, 'model_only');
    assert.deepEqual(olderModeReport.history.series.map(({ date }) => date), [olderWeek]);
    assert.deepEqual(readFileSync(dbPath), before);
    const recent = run('no-rivals', '--days', '7');
    assert.equal(recent.status, 0, recent.stderr);
    const recentReport = JSON.parse(recent.stdout);
    assert.equal(recentReport.history.series.length, 1);
    assert.deepEqual(recentReport.history.measurement_scope.mixed_mode_engines, []);
    assert.equal(recentReport.citations.source_observation_coverage.per_engine.find(({ engine }) => engine === 'chatgpt').successful_observation_count, 1);
    assert.equal(recentReport.visibility.overall_score, emptyReport.visibility.overall_score);
    assert.deepEqual(readFileSync(dbPath), before);
    const emptyMarkdown = run('no-rivals', '--markdown');
    assert.equal(emptyMarkdown.status, 0, emptyMarkdown.stderr);
    assert.match(emptyMarkdown.stdout, /not compared: no competitors configured/i);
    assert.doesNotMatch(emptyMarkdown.stdout, /## Competitor-only question review/);
    assert.match(emptyMarkdown.stdout, /\| chatgpt \| 0\/2 \| 0% \|/);
    assert.match(emptyMarkdown.stdout, /\| \d{4}-\d{2}-\d{2} \| chatgpt \| model only \| 0\/1 \| 0 \|/);
    assert.match(emptyMarkdown.stdout, /\| \d{4}-\d{2}-\d{2} \| chatgpt \| search requested \| 1\/1 \| 100 \|/);
    assert.match(emptyMarkdown.stdout, /Request modes differ for: chatgpt/);
    assert.match(emptyMarkdown.stdout, /\| claude \| 0\/0 \| unmeasured \|/);
    assert.deepEqual(readFileSync(dbPath), before);
    const noMentionsMarkdown = run('no-mentions', '--markdown');
    assert.equal(noMentionsMarkdown.status, 0, noMentionsMarkdown.stderr);
    assert.match(noMentionsMarkdown.stdout, /Observed score: \*\*0\/100\*\*/);
    assert.match(noMentionsMarkdown.stdout, /\| \d{4}-\d{2}-\d{2} \| chatgpt \| search requested \| 0\/1 \| 0 \|/);
    assert.match(noMentionsMarkdown.stdout, /Successful observations: 1\. Total compared mentions: 0\./);
    assert.match(noMentionsMarkdown.stdout, /\| rival\.example \| 0 \| not applicable \|/);
    assert.match(noMentionsMarkdown.stdout, /\| chatgpt \| rival\.example \| 1 \| 0 \| 0 \| not applicable \| 0 \|/);
    assert.deepEqual(readFileSync(dbPath), before);
    const { renderAuditMarkdown } = await import(pathToFileURL(join(dirname(CLI_PATH), 'core', 'audit-markdown.js')).href);
    const hostile = structuredClone(report);
    hostile.visibility.brand.domain = 'unsafe|<script>\n# heading';
    const escaped = renderAuditMarkdown(hostile);
    assert.match(escaped, /unsafe&#124;&#60;script&#62; &#35; heading/);
    assert.doesNotMatch(escaped, /<script>|\n# heading|unsafe\|/);
    const unknown = run('missing-brand');
    assert.notEqual(unknown.status, 0);
    assert.equal(unknown.stdout, '');
    assert.deepEqual(readFileSync(dbPath), before);

    // Export a second actual stored sample with full coverage, then compare
    // the two immutable JSON files with the database deliberately unavailable.
    const followUpDb = openSqliteDb(dbPath);
    try {
      const brand = await followUpDb.getBrand('synthetic-demo');
      const scan = await followUpDb.createRun(brand, 'claude', 'live', 3);
      for (let index = 1; index <= 3; index++) {
        await followUpDb.insertPromptResponse({
          run_id: scan.id, prompt_id: `synthetic-prompt-${index}`, engine: 'claude',
          raw_response: 'No brand was mentioned in this synthetic follow-up.', brand_mentioned: 0,
          brand_cited_with_link: 0, cited_urls: [], competitors_mentioned: [], status: 'ok',
        });
      }
      await followUpDb.updateRun(scan.id, { status: 'completed', prompts_completed: 3, completed_at: Date.now() });
    } finally { followUpDb.close(); }
    const followUpBefore = readFileSync(dbPath);
    const followUp = run('synthetic-demo', '--engines', 'claude', '--days', '7');
    assert.equal(followUp.status, 0, followUp.stderr);
    const followUpPath = join(tmp, 'follow-up-evidence.json');
    writeFileSync(followUpPath, followUp.stdout, 'utf8');
    const boundedComparison = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--compare-reports', savedScope, followUpPath], {
      env: { ...env, DIGESTSEO_DB_PATH: absentDb }, encoding: 'utf8', timeout: 15000,
    });
    assert.ifError(boundedComparison.error);
    assert.equal(boundedComparison.status, 0, boundedComparison.stderr);
    assert.match(boundedComparison.stdout, /\| claude \| 50\/100 .*\| 0\/100 .*\| n\/a \| incomplete prompt coverage; possible complete-sample change: -67 to -33 pp \|/);
    const boundedJson = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--compare-reports', savedScope, followUpPath, '--json'], {
      env: { ...env, DIGESTSEO_DB_PATH: absentDb }, encoding: 'utf8', timeout: 15000,
    });
    assert.ifError(boundedJson.error);
    assert.equal(boundedJson.status, 0, boundedJson.stderr);
    const bounded = JSON.parse(boundedJson.stdout);
    assert.equal(bounded.synthetic, false);
    assert.deepEqual(bounded.prompt_roster_comparison, {
      status: 'matching', baseline_count: 3, follow_up_count: 3,
      unchanged: 3, edited: 0, added: 0, removed: 0,
    });
    assert.match(boundedComparison.stdout, /Active question roster: matching/);
    assert.match(boundedComparison.stdout, /Recorded settings and identity: matching markers/);
    assert.deepEqual(bounded.configuration_comparison, { status: 'matching_recorded_markers', reasons: [] });
    const claude = bounded.rows.find((row) => row.engine === 'claude');
    assert.equal(claude.change_pp, null);
    assert.equal(claude.assessment, 'incomplete_prompt_coverage');
    assert.deepEqual(claude.possible_complete_sample_change_pp, { minimum: -67, maximum: -33 });
    const boundedGate = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--compare-reports', savedScope, followUpPath, '--json', '--require-comparable'], {
      env: { ...env, DIGESTSEO_DB_PATH: absentDb }, encoding: 'utf8', timeout: 15000,
    });
    assert.ifError(boundedGate.error);
    assert.equal(boundedGate.status, 1, boundedGate.stderr);
    assert.equal(boundedGate.stdout, boundedJson.stdout);
    const changedSettings = JSON.parse(followUp.stdout);
    changedSettings.visibility.configuration_comparability.historical_settings_warning = true;
    changedSettings.visibility.configuration_comparability.brand_updated_at = '2000-01-01T00:00:00.000Z';
    const changedSettingsPath = join(tmp, 'changed-settings.json');
    writeFileSync(changedSettingsPath, JSON.stringify(changedSettings), 'utf8');
    for (const flags of [[], ['--json']]) {
      const result = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--compare-reports', savedScope, changedSettingsPath, ...flags], {
        env: { ...env, DIGESTSEO_DB_PATH: absentDb }, encoding: 'utf8', timeout: 15000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      if (flags.length) {
        const compared = JSON.parse(result.stdout);
        assert.deepEqual(compared.configuration_comparison, {
          status: 'blocked', reasons: ['follow_up_historical_settings_warning', 'brand_update_marker_differs'],
        });
        const row = compared.rows.find((item) => item.engine === 'claude');
        assert.equal(row.assessment, 'settings_or_identity_changed_or_stale');
        assert.equal(row.change_pp, null);
        assert.equal(row.possible_complete_sample_change_pp, null);
      } else {
        assert.match(result.stdout, /Follow-up includes scans started before its recorded brand update/);
        assert.match(result.stdout, /Recorded brand update markers differ/);
        assert.doesNotMatch(result.stdout, /possible complete-sample change: -67 to -33 pp/);
      }
      assert.doesNotMatch(result.stdout + result.stderr, /2000-01-01T|REPORT_NETWORK_FORBIDDEN|sentinel-never-send/);
    }
    assert.doesNotMatch(boundedJson.stdout + boundedJson.stderr, /sentinel-never-send|REPORT_NETWORK_FORBIDDEN|Which project planning tools|No brand was mentioned/);
    assert.doesNotMatch(boundedComparison.stdout + boundedComparison.stderr, /sentinel-never-send|REPORT_NETWORK_FORBIDDEN|Which project planning tools|No brand was mentioned/);
    assert.equal(existsSync(dirname(absentDb)), false);
    assert.equal(readFileSync(savedScope, 'utf8'), scoped.stdout);
    assert.equal(readFileSync(followUpPath, 'utf8'), followUp.stdout);
    assert.deepEqual(readFileSync(dbPath), followUpBefore);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI continues stored audit citation pages with the original scope and no provider calls', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-citation-page-'));
  const dbPath = join(tmp, 'citations.sqlite');
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send' };
  const networkGuard = 'data:text/javascript,' + encodeURIComponent(
    "globalThis.fetch = () => { process.stderr.write('CITATION_NETWORK_FORBIDDEN\\n'); throw new Error('network forbidden'); };",
  );
  const run = (...args) => spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, ...args], { env, encoding: 'utf8', timeout: 15000 });
  const scope = ['page-brand', '--engines', 'chatgpt', '--days', '7', '--measurement-mode', 'search_requested'];
  try {
    const missing = run('--citation-page', ...scope);
    assert.notEqual(missing.status, 0);
    assert.equal(existsSync(dbPath), false);
    const missingObservation = run('--observation', 'page-brand', 'run', 'response');
    assert.notEqual(missingObservation.status, 0);
    assert.equal(missingObservation.stdout, '');
    assert.equal(existsSync(dbPath), false);
    const { openSqliteDb } = await import(pathToFileURL(join(dirname(CLI_PATH), 'db', 'sqlite.js')).href);
    const db = openSqliteDb(dbPath);
    try {
      await db.upsertUser('synthetic-demo-user', 'demo@example.invalid');
      await db.createBrand({
        id: 'page-brand', user_id: 'synthetic-demo-user', domain: 'page-brand.example',
        name: 'Page Brand', category: 'Planning', competitors: [], refresh_frequency: 'manual',
      }, [{ id: 'page-prompt', text: 'Which planning tools are useful?', intent_stage: 'comparison', shape: 'X for Y' }]);
      const brand = await db.getBrand('page-brand');
      for (let index = 0; index < 103; index++) {
        const scan = await db.createRun(brand, 'chatgpt', index === 102 ? 'batch' : 'live', 1);
        await db.insertPromptResponse({
          run_id: scan.id, prompt_id: 'page-prompt', engine: 'chatgpt',
          raw_response: 'Page Brand is a synthetic planning tool.', brand_mentioned: 1,
          brand_cited_with_link: 0, cited_urls: [], competitors_mentioned: [], status: 'ok',
        });
        await db.updateRun(scan.id, { status: 'completed', prompts_completed: 1, completed_at: Date.now() });
      }
    } finally { db.close(); }
    const before = readFileSync(dbPath);
    const audit = run('--audit-report', ...scope);
    assert.equal(audit.status, 0, audit.stderr);
    const first = JSON.parse(audit.stdout).citations;
    assert.equal(first.total_matching_rows, 102);
    assert.equal(first.citations.length, 100);
    assert.ok(first.next_cursor);
    const markdown = run('--audit-report', ...scope, '--markdown');
    assert.equal(markdown.status, 0, markdown.stderr);
    assert.match(markdown.stdout, /--citation-page BRAND_ID --cursor CURSOR/);
    assert.match(markdown.stdout, /Exported rows: 100 of 102 matching rows/);
    assert.match(markdown.stdout, /\| chatgpt \| search requested \| 100 \| 0 \| 0 \| 0 \| 0 \| 100 \| 0 \|/);
    assert.doesNotMatch(markdown.stdout, /Which planning tools are useful\?|page-prompt/);
    const readPage = (...flags) => {
      const result = run('--citation-page', ...scope, ...flags);
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, /sentinel-never-send|CITATION_NETWORK_FORBIDDEN/);
      assert.deepEqual(readFileSync(dbPath), before);
      return JSON.parse(result.stdout);
    };
    const direct = readPage();
    assert.deepEqual(direct.citations.map(({ response_id }) => response_id), first.citations.map(({ response_id }) => response_id));
    const second = readPage('--cursor', first.next_cursor, '--limit', '1');
    const third = readPage('--cursor', second.next_cursor, '--limit', '1');
    assert.equal(second.citations.length, 1);
    assert.equal(second.has_more, true);
    assert.equal(third.citations.length, 1);
    assert.equal(third.has_more, false);
    assert.equal(third.next_cursor, null);
    const firstExport = join(tmp, 'citation-first.json');
    const secondExport = join(tmp, 'citation-second.json');
    const thirdExport = join(tmp, 'citation-third.md');
    const savedFirst = run('--citation-page', ...scope, '--output', firstExport);
    assert.ifError(savedFirst.error);
    assert.equal(savedFirst.status, 0, savedFirst.stderr);
    assert.equal(savedFirst.stdout, '');
    const firstFile = JSON.parse(readFileSync(firstExport, 'utf8'));
    assert.deepEqual(firstFile.citations.map(({ response_id }) => response_id), direct.citations.map(({ response_id }) => response_id));
    assert.ok(firstFile.next_cursor);
    const savedSecond = run('--citation-page', ...scope, '--cursor', firstFile.next_cursor, '--limit', '1', '--output', secondExport);
    assert.ifError(savedSecond.error);
    assert.equal(savedSecond.status, 0, savedSecond.stderr);
    assert.equal(savedSecond.stdout, '');
    const secondFile = JSON.parse(readFileSync(secondExport, 'utf8'));
    assert.deepEqual(secondFile.citations, second.citations);
    assert.ok(secondFile.next_cursor);
    const savedThird = run('--citation-page', ...scope, '--cursor', secondFile.next_cursor, '--limit', '1', '--output', thirdExport, '--markdown');
    assert.ifError(savedThird.error);
    assert.equal(savedThird.status, 0, savedThird.stderr);
    assert.equal(savedThird.stdout, '');
    const thirdText = readFileSync(thirdExport, 'utf8');
    assert.match(thirdText, /Exported rows: 1 of 102 matching rows/);
    assert.match(thirdText, /More pages recorded: no/);
    assert.doesNotMatch(thirdText, /Which planning tools are useful|page-brand|sentinel-never-send/);
    const original = readFileSync(firstExport);
    for (const destination of [firstExport, dbPath, join(tmp, 'missing', 'page.json')]) {
      const rejected = run('--citation-page', ...scope, '--output', destination);
      assert.equal(rejected.status, 1, rejected.stderr);
      assert.equal(rejected.stdout, '');
      assert.match(rejected.stderr, /could not save citation page/i);
      assert.doesNotMatch(rejected.stderr, /sentinel-never-send|CITATION_NETWORK_FORBIDDEN|page-brand|citation-first\.json/);
    }
    assert.deepEqual(readFileSync(firstExport), original);
    assert.deepEqual(readFileSync(dbPath), before);
    assert.ok(!readdirSync(tmp).some(name => name.startsWith('.digestseo-audit-')));
    const invalidDestination = join(tmp, 'invalid-page.json');
    for (const flags of [['--output'], ['--output', ''], ['--output', invalidDestination, '--output', invalidDestination]]) {
      const rejected = run('--citation-page', ...scope, ...flags);
      assert.equal(rejected.status, 2, rejected.stderr);
      assert.equal(rejected.stdout, '');
      assert.equal(existsSync(invalidDestination), false);
    }
    const wrongScope = run('--citation-page', 'page-brand', '--engines', 'chatgpt', '--days', '8', '--measurement-mode', 'search_requested', '--cursor', firstFile.next_cursor, '--output', invalidDestination);
    assert.equal(wrongScope.status, 1, wrongScope.stderr);
    assert.equal(wrongScope.stdout, '');
    assert.equal(existsSync(invalidDestination), false);
    const savedPage = join(tmp, 'saved-citation-page.json');
    const absentDb = join(tmp, 'never-created', 'other.sqlite');
    const renderPage = (...args) => spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--render-citation-page', ...args], {
      env: { ...env, DIGESTSEO_DB_PATH: absentDb }, encoding: 'utf8', timeout: 15000,
    });
    for (const page of [direct, second, third]) {
      writeFileSync(savedPage, JSON.stringify(page));
      const review = renderPage(savedPage);
      assert.ifError(review.error);
      assert.equal(review.status, 0, review.stderr);
      assert.match(review.stdout, new RegExp(`Exported rows: ${page.citations.length} of 102 matching rows`));
      assert.match(review.stdout, new RegExp(`More pages recorded: ${page.has_more ? 'yes' : 'no'}`));
      assert.match(review.stdout, /not all matching rows/);
      assert.doesNotMatch(review.stdout + review.stderr, /Which planning tools are useful|page-brand|sentinel-never-send|CITATION_NETWORK_FORBIDDEN/);
      assert.ok(!review.stdout.includes(page.citations[0].response_id));
      if (page.next_cursor) assert.ok(!review.stdout.includes(page.next_cursor));
    }
    for (const [page, flags] of [
      [direct, []],
      [second, ['--cursor', first.next_cursor, '--limit', '1']],
      [third, ['--cursor', second.next_cursor, '--limit', '1']],
    ]) {
      writeFileSync(savedPage, JSON.stringify(page));
      const review = run('--citation-page', ...scope, ...flags, '--markdown');
      assert.ifError(review.error);
      assert.equal(review.status, 0, review.stderr);
      assert.equal(review.stdout, renderPage(savedPage).stdout);
      assert.doesNotMatch(review.stdout + review.stderr, /Which planning tools are useful|page-brand|sentinel-never-send|CITATION_NETWORK_FORBIDDEN/);
      assert.ok(!review.stdout.includes(page.citations[0].response_id));
      if (page.next_cursor) assert.ok(!review.stdout.includes(page.next_cursor));
      assert.deepEqual(readFileSync(dbPath), before);
    }
    writeFileSync(savedPage, JSON.stringify({ ...third, next_cursor: 'private-invalid-cursor' }));
    const invalidReview = renderPage(savedPage);
    assert.equal(invalidReview.status, 1);
    assert.equal(invalidReview.stdout, '');
    assert.doesNotMatch(invalidReview.stderr, /private-invalid-cursor|saved-citation-page\.json/);
    assert.equal(renderPage().status, 2);
    assert.equal(existsSync(absentDb), false);
    const receipt = third.citations[0];
    const observation = run('--observation', 'page-brand', receipt.run_id, receipt.response_id);
    assert.ifError(observation.error);
    assert.equal(observation.status, 0, observation.stderr);
    const evidence = JSON.parse(observation.stdout);
    assert.equal(evidence.brand_id, 'page-brand');
    assert.equal(evidence.run_id, receipt.run_id);
    assert.equal(evidence.response_id, receipt.response_id);
    assert.equal(evidence.measurement_mode, 'search_requested');
    assert.equal(evidence.active_prompt, true);
    assert.match(evidence.response_excerpt, /Page Brand/);
    assert.match(evidence.evidence_note, /not a full answer or an independently verified source citation/);
    assert.doesNotMatch(observation.stdout + observation.stderr, /sentinel-never-send|CITATION_NETWORK_FORBIDDEN/);
    for (const ids of [
      ['page-brand', receipt.run_id, second.citations[0].response_id],
      ['missing-brand', receipt.run_id, receipt.response_id],
      ['page-brand', 'missing-run', receipt.response_id],
    ]) {
      const rejected = run('--observation', ...ids);
      assert.notEqual(rejected.status, 0);
      assert.equal(rejected.stdout, '');
      assert.match(rejected.stderr, /stored observation/i);
    }
    for (const focus of [['--focus-competitor', 'unrecorded.example'], ['--focus-source-url', 'https://unrecorded.example/']]) {
      const rejected = run('--observation', 'page-brand', receipt.run_id, receipt.response_id, ...focus);
      assert.notEqual(rejected.status, 0);
      assert.equal(rejected.stdout, '');
      assert.doesNotMatch(rejected.stderr, /unrecorded\.example/);
    }
    const all = [...first.citations, ...second.citations, ...third.citations];
    assert.equal(new Set(all.map(({ response_id }) => response_id)).size, 102);
    assert.ok(all.every(({ measurement_mode, citation_type }) => measurement_mode === 'search_requested' && citation_type === 'mention_without_link'));
    for (const page of [direct, second, third]) {
      assert.equal(page.total_matching_rows, 102);
      assert.equal(page.prompt_set_scope.selection, 'active_only');
      assert.equal(page.identity_filter.selection, 'current_identity_only');
      assert.deepEqual(page.engine_scope.requested_engines, ['chatgpt']);
    }
    const mismatch = run('--citation-page', 'page-brand', '--engines', 'chatgpt', '--days', '8', '--measurement-mode', 'search_requested', '--cursor', first.next_cursor);
    assert.notEqual(mismatch.status, 0);
    assert.equal(mismatch.stdout, '');
    assert.match(mismatch.stderr, /original audit scope/i);
    const empty = run('--citation-page', 'page-brand', '--engines', 'claude');
    assert.equal(empty.status, 0, empty.stderr);
    assert.equal(JSON.parse(empty.stdout).total_matching_rows, 0);
    assert.deepEqual(JSON.parse(empty.stdout).citations, []);
    const emptyReview = run('--citation-page', 'page-brand', '--engines', 'claude', '--markdown');
    assert.equal(emptyReview.status, 0, emptyReview.stderr);
    assert.match(emptyReview.stdout, /does not establish zero visibility/);
    for (const invalid of [
      ['--citation-page', ...scope, '--limit', '101'],
      ['--citation-page', ...scope, '--limit', '0'],
      ['--citation-page', ...scope, '--cursor', ''],
      ['--citation-page', ...scope, '--cursor', 'a', '--cursor', 'b'],
      ['--citation-page', ...scope, '--markdown', '--markdown'],
      ['--audit-report', ...scope, '--cursor', first.next_cursor],
      ['--observation', 'page-brand', receipt.run_id],
      ['--observation', 'page-brand', receipt.run_id, receipt.response_id, '--markdown'],
      ['--observation', 'page-brand', receipt.run_id, receipt.response_id, '--focus-competitor', ''],
      ['--observation', 'page-brand', receipt.run_id, receipt.response_id, '--focus-source-url', 'https://example.com/', '--focus-source-url', 'https://example.org/'],
    ]) {
      const rejected = run(...invalid);
      assert.equal(rejected.status, 2, rejected.stderr);
      assert.equal(rejected.stdout, '');
    }
    assert.deepEqual(readFileSync(dbPath), before);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI looks up a ranked source outside the shortlist without changing citation page scope', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-ranked-source-'));
  const dbPath = join(tmp, 'sources.sqlite');
  const guard = 'data:text/javascript,' + encodeURIComponent("globalThis.fetch = () => { process.stderr.write('RANKED_SOURCE_NETWORK_FORBIDDEN\\n'); throw new Error('network forbidden'); };");
  const env = { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'sentinel-never-send' };
  const run = (...args) => spawnSync(process.execPath, ['--import', guard, CLI_PATH, ...args], { env, encoding: 'utf8', timeout: 15000 });
  const scope = ['--citation-page', 'source-brand', '--engines', 'chatgpt', '--measurement-mode', 'search_requested', '--limit', '1'];
  try {
    for (const flags of [
      ['--ranked-source-domain', ''], ['--ranked-source-domain', 'not-a-domain'],
      ['--ranked-source-domain', 'rare.example', '--ranked-source-domain', 'other.example'],
      ['--ranked-source-domain', 'rare.example', '--markdown'],
    ]) {
      const rejected = run(...scope, ...flags);
      assert.equal(rejected.status, 2, rejected.stderr);
      assert.equal(rejected.stdout, '');
      assert.equal(existsSync(dbPath), false);
    }
    const { openSqliteDb } = await import(pathToFileURL(join(dirname(CLI_PATH), 'db', 'sqlite.js')).href);
    const db = openSqliteDb(dbPath);
    try {
      await db.upsertUser('source-user', 'source@example.invalid');
      await db.createBrand({ id: 'source-brand', user_id: 'source-user', domain: 'brand.example', name: 'Source Brand',
        category: 'Planning', competitors: [], refresh_frequency: 'manual' },
      [{ id: 'source-prompt', text: 'Which planning tools are useful?', intent_stage: 'comparison', shape: 'X for Y' }]);
      const brand = await db.getBrand('source-brand');
      const common = Array.from({ length: 11 }, (_, i) => `https://source${i}.example/page`);
      for (let index = 0; index < 3; index++) {
        const scan = await db.createRun(brand, 'chatgpt', 'live', 1);
        const urls = index === 0 ? ['https://rare.example/page'] : common;
        await db.insertPromptResponse({ run_id: scan.id, prompt_id: 'source-prompt', engine: 'chatgpt',
          raw_response: 'Source Brand is a planning tool.', brand_mentioned: 1, brand_cited_with_link: 0,
          cited_urls: urls, engine_citations: urls, competitors_mentioned: [], status: 'ok' });
        await db.updateRun(scan.id, { status: 'completed', prompts_completed: 1, completed_at: Date.now() });
      }
    } finally { db.close(); }
    const before = readFileSync(dbPath);
    const read = (...flags) => {
      const result = run(...scope, ...flags);
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, /sentinel-never-send|RANKED_SOURCE_NETWORK_FORBIDDEN/);
      assert.deepEqual(readFileSync(dbPath), before);
      return JSON.parse(result.stdout);
    };
    const unfiltered = read();
    assert.equal(unfiltered.total_source_domains, 12);
    assert.equal(unfiltered.top_sources.length, 10);
    assert.ok(!unfiltered.top_sources.some(({ domain }) => domain === 'rare.example'));
    const targeted = read('--ranked-source-domain', 'rare.example');
    assert.equal(targeted.ranked_source_domain_filter, 'rare.example');
    assert.equal(targeted.ranked_source_domain_match_found, true);
    assert.deepEqual(targeted.top_sources.map(({ domain, citation_count }) => [domain, citation_count]), [['rare.example', 1]]);
    assert.ok(targeted.top_sources[0].per_engine_examples.chatgpt.response_id);
    assert.equal(targeted.total_matching_rows, unfiltered.total_matching_rows);
    assert.equal(targeted.total_source_domains, unfiltered.total_source_domains);
    assert.deepEqual(targeted.source_observation_coverage, unfiltered.source_observation_coverage);
    assert.deepEqual(targeted.citations, unfiltered.citations);
    assert.ok(targeted.next_cursor);
    const next = read('--ranked-source-domain', 'rare.example', '--cursor', targeted.next_cursor);
    assert.deepEqual(next.top_sources, targeted.top_sources);
    assert.notEqual(next.citations[0].response_id, targeted.citations[0].response_id);
    const missing = read('--ranked-source-domain', 'absent.example');
    assert.equal(missing.ranked_source_domain_match_found, false);
    assert.deepEqual(missing.top_sources, []);
    assert.equal(missing.total_matching_rows, unfiltered.total_matching_rows);
    const savedWindow = join(tmp, 'saved-source-window.json');
    const absentDb = join(tmp, 'not-created', 'other.sqlite');
    const reviewWindow = (...args) => spawnSync(process.execPath, ['--import', guard, CLI_PATH, '--render-source-window', ...args], {
      env: { ...env, DIGESTSEO_DB_PATH: absentDb }, encoding: 'utf8', timeout: 15000,
    });
    for (const [evidence, expected] of [
      [unfiltered, /Ranked shortlist: 10 of 12 distinct stored source domains/],
      [targeted, /Exact domain lookup: rare\.example - observed/],
      [next, /Exact domain lookup: rare\.example - observed/],
      [missing, /Exact domain lookup: absent\.example - no stored match/],
    ]) {
      writeFileSync(savedWindow, JSON.stringify(evidence));
      const review = reviewWindow(savedWindow);
      assert.ifError(review.error);
      assert.equal(review.status, 0, review.stderr);
      assert.match(review.stdout, expected);
      assert.match(review.stdout, /\| chatgpt \| 3\/3 \| 100% \|/);
      assert.doesNotMatch(review.stdout + review.stderr, /sentinel-never-send|RANKED_SOURCE_NETWORK_FORBIDDEN|source-brand|Which planning tools|https:\/\//);
      if (evidence.next_cursor) assert.ok(!review.stdout.includes(evidence.next_cursor));
      if (evidence === targeted || evidence === next) assert.match(review.stdout, /\| rare\.example \| chatgpt \| 1\/3 \| 1 \|/);
    }
    writeFileSync(savedWindow, JSON.stringify({ ...targeted, ranked_source_domain_match_found: false }));
    const invalidWindow = reviewWindow(savedWindow);
    assert.equal(invalidWindow.status, 1);
    assert.equal(invalidWindow.stdout, '');
    assert.doesNotMatch(invalidWindow.stderr, /rare\.example|saved-source-window\.json/);
    assert.equal(reviewWindow().status, 2);
    assert.equal(existsSync(absentDb), false);
    for (const flags of [[], ['--ranked-source-domain', 'absent.example']]) {
      const mismatch = run(...scope, ...flags, '--cursor', targeted.next_cursor);
      assert.equal(mismatch.status, 1);
      assert.equal(mismatch.stdout, '');
      assert.match(mismatch.stderr, /original audit scope/i);
    }
    assert.deepEqual(readFileSync(dbPath), before);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI configuration preflight reports actual engine opt-ins without opening a database or exposing credentials', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-cli-config-'));
  const dbPath = join(tmp, 'not-created', 'smoke.sqlite');
  const env = {
    ...process.env,
    DIGESTSEO_DB_PATH: dbPath,
    OPENAI_API_KEY: '',
    ANTHROPIC_API_KEY: '',
    GEMINI_API_KEY: '',
    PERPLEXITY_API_KEY: '',
    XAI_API_KEY: '',
    SERPAPI_API_KEY: '',
    SERPAPI_AI_MODE_ENABLED: '',
  };
  const check = (overrides = {}) => {
    const result = spawnSync(process.execPath, [CLI_PATH, '--check-config'], {
      env: { ...env, ...overrides },
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.doesNotMatch(result.stdout, /sentinel-secret|not-created/);
    assert.equal(existsSync(dirname(dbPath)), false);
    const report = JSON.parse(result.stdout);
    assert.equal(report.credentials_verified, false);
    assert.equal(report.live_scans_may_incur_charges, true);
    return report;
  };
  try {
    const empty = check({ OPENAI_API_KEY: '  ', SERPAPI_AI_MODE_ENABLED: 'true' });
    assert.deepEqual(empty.configured_engines, []);
    assert.equal(empty.unavailable_engines.length, 7);
    assert.ok(empty.unavailable_engines.every((entry) => entry.reason === 'missing_api_key'));
    assert.ok(empty.unavailable_engines.some((entry) =>
      entry.engine === 'chatgpt' && entry.required_setting === 'OPENAI_API_KEY'));
    assert.ok(empty.unavailable_engines.some((entry) =>
      entry.engine === 'ai_mode' && entry.required_setting === 'SERPAPI_API_KEY'));

    const partial = check({ OPENAI_API_KEY: 'sentinel-secret-openai', SERPAPI_API_KEY: 'sentinel-secret-serp', SERPAPI_AI_MODE_ENABLED: 'sentinel-secret-invalid-flag' });
    assert.deepEqual(partial.configured_engines, ['chatgpt', 'ai_overviews']);
    assert.deepEqual(partial.unavailable_engines.find((entry) => entry.engine === 'ai_mode'), {
      engine: 'ai_mode', reason: 'opt_in_required', required_setting: 'SERPAPI_AI_MODE_ENABLED=true',
    });

    const all = check({
      OPENAI_API_KEY: 'sentinel-secret-openai', ANTHROPIC_API_KEY: 'sentinel-secret-anthropic',
      GEMINI_API_KEY: 'sentinel-secret-gemini', PERPLEXITY_API_KEY: 'sentinel-secret-perplexity',
      XAI_API_KEY: 'sentinel-secret-xai', SERPAPI_API_KEY: 'sentinel-secret-serp',
      SERPAPI_AI_MODE_ENABLED: ' YeS ',
    });
    assert.deepEqual(new Set(all.configured_engines), new Set([
      'chatgpt', 'claude', 'gemini', 'perplexity', 'grok', 'ai_overviews', 'ai_mode',
    ]));
    assert.deepEqual(all.unavailable_engines, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI required-engine preflight gates only the selected configuration without network or database access', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-cli-required-engines-'));
  const dbPath = join(tmp, 'not-created', 'smoke.sqlite');
  const guard = join(tmp, 'network-guard.mjs');
  const env = {
    ...process.env,
    DIGESTSEO_DB_PATH: dbPath,
    OPENAI_API_KEY: 'sentinel-secret-openai',
    ANTHROPIC_API_KEY: ' ',
    GEMINI_API_KEY: '', PERPLEXITY_API_KEY: '', XAI_API_KEY: '',
    SERPAPI_API_KEY: 'sentinel-secret-serp', SERPAPI_AI_MODE_ENABLED: '',
  };
  try {
    writeFileSync(guard, "globalThis.fetch = () => { throw new Error('network must not be used'); };\n");
    const run = (args, overrides = {}) => {
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(guard).href, CLI_PATH, ...args], {
        env: { ...env, ...overrides }, encoding: 'utf8', timeout: 5000,
      });
      assert.ifError(result.error);
      assert.doesNotMatch(result.stdout + result.stderr, /sentinel-secret|not-created/);
      assert.equal(existsSync(dirname(dbPath)), false);
      return result;
    };
    const baseline = run(['--check-config']);
    assert.equal(baseline.status, 0, baseline.stderr);
    assert.equal(JSON.parse(baseline.stdout).required_engines, undefined);

    const ready = run(['--check-config', '--require-engines', 'chatgpt, ai_overviews']);
    assert.equal(ready.status, 0, ready.stderr);
    const readyReport = JSON.parse(ready.stdout);
    assert.deepEqual(readyReport.required_engines, ['chatgpt', 'ai_overviews']);
    assert.deepEqual(readyReport.missing_required_engines, []);
    assert.equal(readyReport.required_engines_configured, true);
    assert.equal(readyReport.credentials_verified, false);
    assert.equal(readyReport.live_scans_may_incur_charges, true);
    assert.ok(readyReport.unavailable_engines.some((entry) => entry.engine === 'claude'));

    const missing = run(['--check-config', '--require-engines', 'claude,ai_mode,chatgpt']);
    assert.equal(missing.status, 1, missing.stderr);
    const missingReport = JSON.parse(missing.stdout);
    assert.deepEqual(missingReport.required_engines, ['claude', 'ai_mode', 'chatgpt']);
    assert.deepEqual(missingReport.missing_required_engines, ['claude', 'ai_mode']);
    assert.equal(missingReport.required_engines_configured, false);
    assert.equal(missingReport.unavailable_engines.find((entry) => entry.engine === 'ai_mode').reason, 'opt_in_required');
    const optedIn = run(['--check-config', '--require-engines', 'ai_mode'], { SERPAPI_AI_MODE_ENABLED: 'true' });
    assert.equal(optedIn.status, 0, optedIn.stderr);
    assert.deepEqual(JSON.parse(optedIn.stdout).missing_required_engines, []);
    const noKey = run(['--check-config', '--require-engines', 'ai_mode'], { SERPAPI_API_KEY: '', SERPAPI_AI_MODE_ENABLED: 'true' });
    assert.equal(noKey.status, 1, noKey.stderr);
    assert.equal(JSON.parse(noKey.stdout).unavailable_engines.find((entry) => entry.engine === 'ai_mode').reason, 'missing_api_key');

    for (const args of [
      ['--check-config', '--require-engines'], ['--check-config', '--require-engines', ''],
      ['--check-config', '--require-engines', 'chatgpt,'], ['--check-config', '--require-engines', 'chatgpt,chatgpt'],
      ['--check-config', '--require-engines', 'unknown'], ['--check-config', '--require-engines', 'chatgpt', '--help'],
      ['--require-engines', 'chatgpt'], ['--demo-report', '--require-engines', 'chatgpt'],
    ]) {
      const rejected = run(args);
      assert.equal(rejected.status, 2, rejected.stderr);
      assert.equal(rejected.stdout, '');
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('stdio CLI: initialize + tools/list returns all thirteen tools, local brand/prompt management works offline, stdout stays pure JSON', async () => {
  assert.ok(
    existsSync(CLI_PATH),
    `CLI artifact not found at ${CLI_PATH} — run \`npm run build\` first`,
  );

  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-stdio-smoke-'));
  const child = spawn(process.execPath, [CLI_PATH], {
    env: {
      ...process.env,
      // Fake key: availability checks only test key PRESENCE; no engine
      // call happens during initialize/tools/list.
      OPENAI_API_KEY: 'sk-fake-smoke-test-key',
      ANTHROPIC_API_KEY: '',
      GEMINI_API_KEY: '',
      PERPLEXITY_API_KEY: '',
      XAI_API_KEY: '',
      SERPAPI_API_KEY: '',
      // Never touch the developer's real ~/.digestseo database.
      DIGESTSEO_DB_PATH: join(tmp, 'smoke.sqlite'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const stdoutLines = [];
  const responsesById = new Map();
  let stdoutBuffer = '';
  let stderrText = '';
  const { waitFor, stop } = observeRpcChild(child, responsesById, () => stderrText);

  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk.toString('utf8');
    let nl;
    while ((nl = stdoutBuffer.indexOf('\n')) !== -1) {
      const line = stdoutBuffer.slice(0, nl).replace(/\r$/, '');
      stdoutBuffer = stdoutBuffer.slice(nl + 1);
      if (line.trim().length === 0) continue;
      stdoutLines.push(line);
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined) responsesById.set(msg.id, msg);
      } catch {
        // leave the non-JSON line in stdoutLines; asserted below
      }
    }
  });
  child.stderr.on('data', (chunk) => {
    stderrText += chunk.toString('utf8');
  });

  try {
    rpc(child, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'digestseo-stdio-smoke', version: '1.0.0' },
      },
    });
    const init = await waitFor(1);
    assert.ok(!init.error, `initialize errored: ${JSON.stringify(init.error)}`);
    assert.equal(init.result?.serverInfo?.name, 'digestseo-mcp');
    assert.match(init.result?.instructions ?? '', /track_brand/);
    assert.match(init.result?.instructions ?? '', /refresh_brand/);
    assert.match(init.result?.instructions ?? '', /not be treated as zero visibility/);

    rpc(child, { jsonrpc: '2.0', method: 'notifications/initialized' });
    rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const list = await waitFor(2);
    assert.ok(!list.error, `tools/list errored: ${JSON.stringify(list.error)}`);
    const names = new Set((list.result?.tools ?? []).map((t) => t.name));
    for (const tool of EXPECTED_TOOLS) {
      assert.ok(
        names.has(tool),
        `tools/list missing '${tool}' (got: ${[...names].sort().join(', ')})`,
      );
    }
    assert.equal(
      names.size,
      EXPECTED_TOOLS.length,
      `expected exactly ${EXPECTED_TOOLS.length} tools, got ${names.size}`,
    );
    const contentGaps = (list.result?.tools ?? []).find(
      (tool) => tool.name === 'get_content_gaps',
    );
    assert.ok(contentGaps, 'get_content_gaps tool metadata missing');
    assert.equal(contentGaps.annotations?.readOnlyHint, true);
    assert.equal(contentGaps.annotations?.openWorldHint, true);

    // End-to-end seeding flow, fully offline: with no ANTHROPIC_API_KEY
    // the generator falls back to the three starter prompts, so
    // track_brand never touches the network.
    rpc(child, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'track_brand',
        arguments: {
          brand_id: 'smoke-brand',
          name: 'Smoke Test Brand',
          domain: 'https://www.Smoke-Test.example/pricing',
          category: 'Smoke testing software',
          competitors: ['rival.example'],
        },
      },
    });
    const tracked = await waitFor(3);
    assert.ok(
      !tracked.error,
      `track_brand errored: ${JSON.stringify(tracked.error)}`,
    );
    assert.ok(
      !tracked.result?.isError,
      `track_brand returned isError: ${JSON.stringify(tracked.result)}`,
    );
    const trackPayload = JSON.parse(tracked.result.content[0].text);
    assert.equal(trackPayload.seeded, true);
    assert.equal(trackPayload.brand_id, 'smoke-brand');
    assert.equal(trackPayload.prompt_source, 'fallback');
    assert.equal(trackPayload.prompts_inserted, 3);
    assert.equal(
      trackPayload.domain,
      'smoke-test.example',
      'domain was not normalized (scheme/www/path stripping)',
    );

    rpc(child, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'list_brands', arguments: {} },
    });
    const listed = await waitFor(4);
    assert.ok(
      !listed.error && !listed.result?.isError,
      `list_brands failed: ${JSON.stringify(listed.error ?? listed.result)}`,
    );
    const listPayload = JSON.parse(listed.result.content[0].text);
    const smoke = (listPayload.brands ?? []).find(
      (b) => b.brand_id === 'smoke-brand',
    );
    assert.ok(smoke, 'tracked brand missing from list_brands');
    assert.equal(smoke.domain, 'smoke-test.example');
    assert.equal(Number(smoke.active_prompts), 3);
    assert.deepEqual(smoke.competitors, ['rival.example']);

    rpc(child, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'list_prompts', arguments: { brand_id: 'smoke-brand' } },
    });
    const listedPrompts = await waitFor(5);
    assert.ok(
      !listedPrompts.error && !listedPrompts.result?.isError,
      `list_prompts failed: ${JSON.stringify(listedPrompts.error ?? listedPrompts.result)}`,
    );
    const promptsPayload = JSON.parse(listedPrompts.result.content[0].text);
    assert.equal(promptsPayload.brand_id, 'smoke-brand');
    assert.equal(promptsPayload.count, 3);
    assert.equal(promptsPayload.prompts.length, 3);
    assert.ok(promptsPayload.prompts.every((prompt) => typeof prompt.text === 'string' && prompt.text.length > 0));

    rpc(child, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: {
        name: 'set_prompts',
        arguments: {
          brand_id: 'smoke-brand',
          prompts: ['Which smoke testing tool is best?', 'Compare smoke testing platforms'],
        },
      },
    });
    const setPrompts = await waitFor(6);
    assert.ok(
      !setPrompts.error && !setPrompts.result?.isError,
      `set_prompts failed: ${JSON.stringify(setPrompts.error ?? setPrompts.result)}`,
    );
    const setPayload = JSON.parse(setPrompts.result.content[0].text);
    assert.equal(setPayload.changed, true);
    assert.equal(setPayload.prompts_inserted, 2);

    rpc(child, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'list_prompts', arguments: { brand_id: 'smoke-brand' } },
    });
    const relistedPrompts = await waitFor(7);
    assert.ok(
      !relistedPrompts.error && !relistedPrompts.result?.isError,
      `list_prompts after set failed: ${JSON.stringify(relistedPrompts.error ?? relistedPrompts.result)}`,
    );
    const relistedPayload = JSON.parse(relistedPrompts.result.content[0].text);
    assert.deepEqual(
      relistedPayload.prompts.map((prompt) => prompt.text),
      ['Which smoke testing tool is best?', 'Compare smoke testing platforms'],
    );

    rpc(child, {
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'set_prompts',
        arguments: {
          brand_id: 'smoke-brand',
          prompts: ['Which smoke testing tool is best?', 'Compare smoke testing platforms'],
        },
      },
    });
    const setPromptsAgain = await waitFor(8);
    assert.ok(
      !setPromptsAgain.error && !setPromptsAgain.result?.isError,
      `idempotent set_prompts failed: ${JSON.stringify(setPromptsAgain.error ?? setPromptsAgain.result)}`,
    );
    const setAgainPayload = JSON.parse(setPromptsAgain.result.content[0].text);
    assert.equal(setAgainPayload.changed, false);
    assert.equal(setAgainPayload.prompts_inserted, 0);

    rpc(child, {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: {
        name: 'update_brand',
        arguments: {
          brand_id: 'smoke-brand',
          domain: 'https://www.New-Smoke.example/pricing',
          category: 'Continuous integration',
          competitors: ['rival.example', 'new-smoke.example'],
          aliases: ['Smoke Suite', ' smoke suite '],
          refresh_frequency: 'manual',
        },
      },
    });
    const updated = await waitFor(9);
    assert.ok(
      !updated.error && !updated.result?.isError,
      `update_brand failed: ${JSON.stringify(updated.error ?? updated.result)}`,
    );
    const updatePayload = JSON.parse(updated.result.content[0].text);
    assert.equal(updatePayload.updated, true);
    assert.equal(updatePayload.prompt_set_review_recommended, true);
    assert.match(updatePayload.next_steps, /set_prompts/);
    assert.equal(updatePayload.brand.domain, 'new-smoke.example');
    assert.deepEqual(updatePayload.brand.competitors, ['rival.example']);
    assert.deepEqual(updatePayload.brand.aliases, ['Smoke Suite']);
    assert.equal(updatePayload.brand.refresh_frequency, 'manual');

    rpc(child, {
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'list_prompts', arguments: { brand_id: 'smoke-brand' } },
    });
    const promptsAfterBrandUpdate = await waitFor(10);
    assert.ok(
      !promptsAfterBrandUpdate.error && !promptsAfterBrandUpdate.result?.isError,
      `list_prompts after update_brand failed: ${JSON.stringify(promptsAfterBrandUpdate.error ?? promptsAfterBrandUpdate.result)}`,
    );
    const promptsAfterBrandUpdatePayload = JSON.parse(
      promptsAfterBrandUpdate.result.content[0].text,
    );
    assert.deepEqual(
      promptsAfterBrandUpdatePayload.prompts.map((prompt) => prompt.text),
      ['Which smoke testing tool is best?', 'Compare smoke testing platforms'],
    );


    // No provider keys or stored scans: the real MCP transport must return
    // an explicit unmeasured loss summary, not a competitive finding.
    rpc(child, {
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'get_content_gaps',
        arguments: { brand_id: 'smoke-brand', engines: ['chatgpt'], ai_analysis: false },
      },
    });
    const gaps = await waitFor(11);
    assert.ok(
      !gaps.error && !gaps.result?.isError,
      `get_content_gaps failed: ${JSON.stringify(gaps.error ?? gaps.result)}`,
    );
    const gapPayload = JSON.parse(gaps.result.content[0].text);
    assert.equal(gapPayload.loss_summary.configured_competitor_count, 1);
    assert.equal(gapPayload.loss_summary.total_losing_prompt_count, 0);
    assert.equal(gapPayload.loss_summary.total_losing_observation_count, 0);
    assert.equal(gapPayload.loss_summary.shortlisted_prompt_count, 0);
    assert.equal(gapPayload.loss_summary.omitted_prompt_count, 0);
    assert.deepEqual(gapPayload.loss_summary.per_engine, []);
    assert.deepEqual(gapPayload.observation_coverage.unmeasured_engines, ['chatgpt']);
    assert.deepEqual(gapPayload.recommendations, []);
    assert.match(gapPayload.reason, /no usable scan responses/i);

    // stdout purity: every line the process ever wrote must be JSON.
    for (const line of stdoutLines) {
      assert.doesNotThrow(
        () => JSON.parse(line),
        `non-JSON output on stdout: ${JSON.stringify(line)}`,
      );
    }
  } finally {
    await stop();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('stdio CLI: zero engine keys support discovery and the first-audit preflight', async () => {
  assert.ok(existsSync(CLI_PATH), `CLI artifact not found at ${CLI_PATH}`);
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-stdio-nokeys-'));
  const child = spawn(process.execPath, [CLI_PATH], {
    env: {
      ...process.env,
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      GEMINI_API_KEY: '',
      PERPLEXITY_API_KEY: '',
      XAI_API_KEY: '',
      SERPAPI_API_KEY: '',
      DIGESTSEO_DB_PATH: join(tmp, 'smoke.sqlite'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderrText = '';
  child.stderr.on('data', (c) => (stderrText += c.toString('utf8')));
  let stdoutBuffer = '';
  const responsesById = new Map();
  const { waitFor, stop } = observeRpcChild(child, responsesById, () => stderrText);
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk.toString('utf8');
    let nl;
    while ((nl = stdoutBuffer.indexOf('\n')) !== -1) {
      const line = stdoutBuffer.slice(0, nl).replace(/\r$/, '');
      stdoutBuffer = stdoutBuffer.slice(nl + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      if (message.id !== undefined) responsesById.set(message.id, message);
    }
  });

  try {
    rpc(child, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'digestseo-stdio-nokeys', version: '1.0.0' },
      },
    });
    const init = await waitFor(1);
    assert.ok(!init.error, `initialize errored: ${JSON.stringify(init.error)}`);
    assert.equal(init.result?.serverInfo?.name, 'digestseo-mcp');

    rpc(child, { jsonrpc: '2.0', method: 'notifications/initialized' });
    rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const list = await waitFor(2);
    assert.ok(!list.error, `tools/list errored: ${JSON.stringify(list.error)}`);
    assert.equal(list.result?.tools?.length, EXPECTED_TOOLS.length);
    assert.match(stderrText, /no engine API keys configured/i);

    // Exercise the documented first-audit workflow without enabling a provider.
    async function call(id, name, args) {
      rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
      const response = await waitFor(id);
      assert.ok(!response.error && !response.result?.isError, `${name}: ${JSON.stringify(response)}`);
      return JSON.parse(response.result.content[0].text);
    }
    const brand_id = 'acme';
    const seeded = await call(3, 'track_brand', {
      brand_id, name: 'Acme Project Tool', domain: 'acme.example',
      category: 'Project management software', competitors: ['rival.example'],
      prompt_generation: 'fallback', refresh_frequency: 'manual',
    });
    assert.equal(seeded.prompt_source, 'fallback');
    assert.equal(seeded.prompts_inserted, 3);
    assert.equal((await call(4, 'list_prompts', { brand_id })).count, 3);
    const prompts = [
      'Which project management tools are best for small agencies?',
      'Which project management platforms support client approvals?',
    ];
    assert.equal((await call(5, 'set_prompts', { brand_id, prompts })).changed, true);
    assert.deepEqual((await call(6, 'list_prompts', { brand_id })).prompts.map((prompt) => prompt.text), prompts);
    const preview = await call(7, 'refresh_brand', { brand_id, engines: ['claude'], preview_only: true });
    assert.equal(preview.ready_to_refresh, false);
    assert.equal(preview.category_prompt_review_pending, false);
    assert.equal(preview.prompt_review_note, null);
    assert.equal(preview.active_prompt_count, 2);
    assert.equal(preview.planned_prompt_engine_pairs, 0);
    assert.deepEqual(preview.planned_engines, []);
    assert.deepEqual(preview.skipped_unconfigured_engines, ['claude']);
    assert.deepEqual(preview.run_ids, {});
    rpc(child, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: {
      name: 'check_visibility', arguments: { brand_id, engines: ['claude'], active_prompts_only: true },
    } });
    const empty = await waitFor(8);
    assert.equal(empty.result?.isError, true);
    assert.match(empty.result.content[0].text, /No visibility data yet for the selected engines/);
  } finally {
    await stop();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('one-shot synthetic audit report returns scoped evidence and exits without a client or providers', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-demo-report-'));
  const dbPath = join(tmp, 'not-created', 'private.sqlite');
  const networkGuard = 'data:text/javascript,' + encodeURIComponent(
    "globalThis.fetch = () => { process.stderr.write('DEMO_NETWORK_FORBIDDEN\\n'); throw new Error('network forbidden'); };",
  );
  try {
    const result = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--demo-report'], {
      env: {
        ...process.env,
        DIGESTSEO_DB_PATH: dbPath,
        OPENAI_API_KEY: 'synthetic-not-a-real-key',
        ANTHROPIC_API_KEY: 'synthetic-not-a-real-key',
        SERPAPI_API_KEY: 'synthetic-not-a-real-key',
        SERPAPI_AI_MODE_ENABLED: 'true',
      },
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.synthetic, true);
    assert.match(report.notice, /not.*real/i);
    assert.deepEqual(report.scope.engines, ['chatgpt', 'claude']);
    assert.equal(report.scope.brand_id, 'synthetic-demo');
    assert.equal(report.scope.active_prompts_only, true);
    assert.equal(report.scope.comparison_and_citation_days, 30);
    assert.equal(report.scope.citation_current_identity_only, true);
    assert.equal(report.visibility.overall_score, 59);
    assert.equal(report.history.series.length, 1);
    assert.deepEqual(report.history.engine_scope.requested_engines, ['chatgpt', 'claude']);
    assert.equal(report.comparison.your_mentions, 3);
    assert.equal(report.content_gaps.observation_coverage.active_prompt_count, 3);
    assert.deepEqual(report.content_gaps.observation_coverage.incomplete_engines, ['claude']);
    assertCompetitiveEvidence(report);
    assert.equal(report.citations.total_source_domains, 2);
    assert.equal(report.source_observations.length, 2);
    for (const observation of report.source_observations) {
      assert.equal(observation.brand_id, 'synthetic-demo');
      assert.match(observation.response_excerpt, /Synthetic demo/);
      assert.equal(observation.measurement_mode, 'search_requested');
      const source = report.citations.top_sources.find((item) =>
        item.per_engine_examples[observation.engine]?.response_id === observation.response_id);
      assert.ok(source);
      assert.equal(source.per_engine_examples[observation.engine].run_id, observation.run_id);
      assert.ok(observation.provider_source_urls.some((item) =>
        item.url === source.per_engine_examples[observation.engine].sample_url));
    }
    assert.equal(existsSync(dirname(dbPath)), false);
    assert.doesNotMatch(result.stdout + result.stderr, /DEMO_NETWORK_FORBIDDEN|synthetic-not-a-real-key/);
    const markdown = spawnSync(process.execPath, ['--import', networkGuard, CLI_PATH, '--demo-report', '--markdown'], {
      env: { ...process.env, DIGESTSEO_DB_PATH: dbPath, OPENAI_API_KEY: 'synthetic-not-a-real-key' },
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.ifError(markdown.error);
    assert.equal(markdown.status, 0, markdown.stderr);
    assert.match(markdown.stdout, /^# Synthetic AI visibility summary/m);
    assert.match(markdown.stdout, /not real AI visibility measurements/i);
    assert.match(markdown.stdout, /## Weekly visibility history \(30 UTC calendar days\)/);
    assert.match(markdown.stdout, /\| chatgpt \| search requested \| 67 \| 3\/3 \| 67-67 \|/);
    assert.match(markdown.stdout, /\| claude \| model only \| 50 \| 2\/3 \| 33-67 \|/);
    assert.match(markdown.stdout, /\| demo-rival\.example \| 3 \| 50% \|/);
    assert.match(markdown.stdout, /\| chatgpt \| 2\/3 \|/);
    assert.match(markdown.stdout, /\| example\.com \| chatgpt \| 1\/3 \| 1 \| \d{4}-\d{2}-\d{2}T/);
    assert.match(markdown.stdout, /\| example\.org \| chatgpt \| 1\/3 \| 1 \| \d{4}-\d{2}-\d{2}T/);
    assert.doesNotMatch(markdown.stdout + markdown.stderr, /DEMO_NETWORK_FORBIDDEN|synthetic-not-a-real-key|Which project planning tools|https:\/\/example\.com\/synthetic-demo/);
    assert.equal(existsSync(dirname(dbPath)), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('synthetic audit demo uses real stored-evidence tools without touching the configured database or providers', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'digestseo-demo-smoke-'));
  const dbPath = join(tmp, 'not-created', 'private.sqlite');
  const networkGuard = 'data:text/javascript,' + encodeURIComponent(
    "globalThis.fetch = () => { process.stderr.write('DEMO_NETWORK_FORBIDDEN\\n'); throw new Error('network forbidden'); };",
  );
  const child = spawn(process.execPath, ['--import', networkGuard, CLI_PATH, '--demo'], {
    env: {
      ...process.env,
      DIGESTSEO_DB_PATH: dbPath,
      OPENAI_API_KEY: 'synthetic-not-a-real-key',
      ANTHROPIC_API_KEY: 'synthetic-not-a-real-key',
      GEMINI_API_KEY: 'synthetic-not-a-real-key',
      PERPLEXITY_API_KEY: 'synthetic-not-a-real-key',
      XAI_API_KEY: 'synthetic-not-a-real-key',
      SERPAPI_API_KEY: 'synthetic-not-a-real-key',
      SERPAPI_AI_MODE_ENABLED: 'true',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const responsesById = new Map();
  let buffer = '';
  let stderr = '';
  const { waitFor, stop } = observeRpcChild(child, responsesById, () => stderr);
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.trim()) {
        const message = JSON.parse(line);
        if (message.id !== undefined) responsesById.set(message.id, message);
      }
    }
  });
  let id = 1;
  const call = async (name, args, expectError = false) => {
    const requestId = ++id;
    rpc(child, {
      jsonrpc: '2.0', id: requestId, method: 'tools/call',
      params: { name, arguments: args },
    });
    const reply = await waitFor(requestId);
    assert.ok(!reply.error, JSON.stringify(reply.error));
    if (expectError) {
      assert.equal(reply.result?.isError, true, JSON.stringify(reply.result));
      return reply.result;
    }
    assert.ok(!reply.result?.isError, JSON.stringify(reply.result));
    return JSON.parse(reply.result.content[0].text);
  };
  try {
    rpc(child, {
      jsonrpc: '2.0', id, method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'demo-smoke', version: '1' } },
    });
    const init = await waitFor(id);
    assert.equal(init.result?.serverInfo?.name, 'digestseo-mcp-demo');
    assert.match(init.result?.instructions ?? '', /synthetic/i);
    assert.match(init.result?.instructions ?? '', /not.*real/i);
    rpc(child, { jsonrpc: '2.0', method: 'notifications/initialized' });

    const brands = await call('list_brands', {});
    assert.equal(brands.brands.length, 1);
    const brand = brands.brands[0];
    assert.equal(brand.brand_id, 'synthetic-demo');
    assert.match(brand.name, /Synthetic Demo/);
    assert.equal(brand.active_prompts, 3);

    const scope = { brand_id: brand.brand_id, engines: ['chatgpt', 'claude'], active_prompts_only: true };
    const visibility = await call('check_visibility', scope);
    assert.equal(visibility.overall_score, 59);
    assert.equal(visibility.per_engine.length, 2);
    const comparison = await call('compare_competitors', scope);
    assert.equal(comparison.your_mentions, 3);
    assert.equal(comparison.per_engine_comparison.length, 2);
    assert.ok(comparison.competitors[0].mentions > 0);

    const citations = await call('get_citations', { ...scope, current_identity_only: true });
    const source = citations.top_sources.find((item) => item.domain === 'example.com');
    assert.ok(source, JSON.stringify(citations.top_sources));
    const receipt = source.per_engine_examples.chatgpt;
    const evidence = await call('get_observation_evidence', {
      brand_id: brand.brand_id, run_id: receipt.run_id, response_id: receipt.response_id,
    });
    assert.match(evidence.response_excerpt, /Synthetic demo/);
    assert.equal(evidence.brand_mentioned, true);
    assert.deepEqual(evidence.provider_source_urls.map((source) => source.url), ['https://example.com/synthetic-demo/planning']);
    const gaps = await call('get_content_gaps', { brand_id: brand.brand_id, engines: scope.engines, ai_analysis: true });
    assert.ok(gaps.observation_coverage);

    await call('refresh_brand', { brand_id: brand.brand_id, engines: ['chatgpt'] }, true);
    await call('generate_prompts', { brand_id: brand.brand_id, count: 3 }, true);
    assert.equal(existsSync(dirname(dbPath)), false);
    assert.doesNotMatch(stderr, /DEMO_NETWORK_FORBIDDEN|synthetic-not-a-real-key/);
  } finally {
    await stop();
    rmSync(tmp, { recursive: true, force: true });
  }
});
