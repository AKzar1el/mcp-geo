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
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
