import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  describePromptSnapshotFailure,
  resolveRunPromptSnapshot,
  runEngines,
} from '../../src/engines.ts';
import type { Brand, Db, Prompt, Run } from '../../src/db/types.ts';

const brand: Brand = {
  id: 'acme',
  user_id: 'test-user',
  domain: 'acme.com',
  name: 'Acme',
  category: null,
  competitors: [],
  aliases: [],
  exclude_terms: [],
  refresh_frequency: 'weekly',
  created_at: 0,
  updated_at: 0,
};

const oldPrompts: Prompt[] = [
  {
    id: 'old-a',
    brand_id: brand.id,
    text: 'original prompt A',
    intent_stage: null,
    shape: null,
    active: 1,
    created_at: 0,
  },
  {
    id: 'old-b',
    brand_id: brand.id,
    text: 'original prompt B',
    intent_stage: null,
    shape: null,
    active: 1,
    created_at: 0,
  },
];

test('snapshot lookup failures expose only fixed integrity diagnostics', async () => {
  const privateId = 'private-prompt-id';
  const privateBrand = 'private-brand-id';
  const row = { ...oldPrompts[0], id: privateId, brand_id: privateBrand };
  const cases: Array<{ ids: string[]; rows: Prompt[]; expected: string }> = [
    { ids: [privateId, privateId], rows: [], expected: 'prompt_ids contains duplicates' },
    { ids: ['requested'], rows: [row], expected: 'prompt lookup returned unexpected IDs' },
    { ids: [privateId], rows: [], expected: 'prompt snapshot IDs not found' },
    { ids: [privateId], rows: [row], expected: 'prompt snapshot IDs do not belong to the requested brand' },
  ];
  for (const { ids, rows, expected } of cases) {
    const db = { getPromptsByIds: async () => rows } as unknown as Db;
    await assert.rejects(resolveRunPromptSnapshot(db, brand.id, ids), (error: unknown) => {
      assert.deepEqual(describePromptSnapshotFailure(error), {
        prefix: 'Prompt snapshot integrity error', message: expected,
      });
      assert.equal((error as Error).message, expected);
      return true;
    });
  }
});

test('snapshot storage failures do not expose raw error text or thrown values', async () => {
  for (const failure of [new Error('private database query and credentials'), 'private thrown value']) {
    const db = { getPromptsByIds: async () => { throw failure; } } as unknown as Db;
    await assert.rejects(resolveRunPromptSnapshot(db, brand.id, ['requested']), (error: unknown) => {
      assert.deepEqual(describePromptSnapshotFailure(error), {
        prefix: 'Prompt snapshot resolution error', message: 'prompt snapshot could not be resolved',
      });
      return true;
    });
  }
});

test('runEngines dispatches the prompt IDs present when the run is created', async () => {
  let dispatchedBody: Record<string, unknown> | undefined;
  let background: Promise<unknown> | undefined;
  let createdPromptsTotal: number | undefined;
  let activePromptLookupUsed = false;
  const regeneratedPrompts: Prompt[] = [
    { ...oldPrompts[0], id: 'new-a', text: 'replacement prompt A' },
    { ...oldPrompts[1], id: 'new-b', text: 'replacement prompt B' },
  ];
  const run: Run = {
    id: 'run-1',
    brand_id: brand.id,
    engine: 'chatgpt',
    mode: 'live',
    status: 'in_progress',
    batch_id: null,
    prompts_total: oldPrompts.length,
    prompts_completed: 0,
    cost_eur_estimate: null,
    error: null,
    started_at: 0,
    completed_at: null,
  };
  const db = {
    reserveLiveRun: async (
      _brand: Brand,
      _engine: string,
      promptsTotal: number,
    ) => {
      createdPromptsTotal = promptsTotal;
      return { run, started: true };
    },
    getActivePrompts: async () => {
      activePromptLookupUsed = true;
      return regeneratedPrompts;
    },
    getPromptsByIds: async (promptIds: string[]) => {
      assert.deepEqual(promptIds, ['old-a', 'old-b']);
      return [oldPrompts[1], oldPrompts[0]];
    },
  } as Db;
  const env = {
    db,
    SEED_SECRET: 'test-secret',
    SELF_URL: 'https://worker.example.test',
    OPENAI_API_KEY: 'test-key',
    SELF: {
      fetch: async (request: Request) => {
        dispatchedBody = (await request.json()) as Record<string, unknown>;
        return new Response(null, { status: 204 });
      },
    },
  };
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      background = promise;
    },
  };

  const result = await runEngines(env, ctx, brand, oldPrompts, ['chatgpt']);
  await background;

  assert.deepEqual(result, { run_ids: { chatgpt: run.id }, engines: ['chatgpt'] });
  assert.equal(createdPromptsTotal, oldPrompts.length);
  assert.deepEqual(dispatchedBody?.prompt_ids, ['old-a', 'old-b']);
  assert.deepEqual(
    (await resolveRunPromptSnapshot(db, brand.id, ['old-a', 'old-b'])).map(
      (prompt) => prompt.id,
    ),
    ['old-a', 'old-b'],
  );
  assert.equal(activePromptLookupUsed, false);
});

test('runEngines dispatches each requested engine only once', async () => {
  const created: string[] = [];
  const dispatched: string[] = [];
  const db = {
    reserveLiveRun: async (_brand: Brand, engine: string) => {
      created.push(engine);
      return { run: { id: `run-${engine}` } as Run, started: true };
    },
  } as Db;
  const env = {
    db,
    SEED_SECRET: 'test-secret',
    SELF_URL: 'https://worker.example.test',
    OPENAI_API_KEY: 'test-key',
    ANTHROPIC_API_KEY: 'test-key',
    SELF: {
      fetch: async (request: Request) => {
        const body = (await request.json()) as { engine: string };
        dispatched.push(body.engine);
        return new Response(null, { status: 204 });
      },
    },
  };
  const ctx = { waitUntil: () => { throw new Error('unexpected background dispatch'); } };

  const result = await runEngines(
    env, ctx, brand, oldPrompts,
    ['chatgpt', 'claude', 'chatgpt', 'claude'], undefined, true,
  );
  assert.deepEqual(result.engines, ['chatgpt', 'claude']);
  assert.deepEqual(result.run_ids, { chatgpt: 'run-chatgpt', claude: 'run-claude' });
  assert.deepEqual(created, ['chatgpt', 'claude']);
  assert.deepEqual(dispatched, ['chatgpt', 'claude']);
});

test('runEngines can keep HTTP admin dispatch attached until service-binding work completes', async () => {
  let releaseFetch!: () => void;
  const fetchGate = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });
  let waitUntilCalls = 0;
  const run: Run = {
    id: 'run-sync',
    brand_id: brand.id,
    engine: 'chatgpt',
    mode: 'live',
    status: 'in_progress',
    batch_id: null,
    prompts_total: oldPrompts.length,
    prompts_completed: 0,
    cost_eur_estimate: null,
    error: null,
    started_at: 0,
    completed_at: null,
  };
  const db = {
    reserveLiveRun: async () => ({ run, started: true }),
  } as Db;
  const env = {
    db,
    SEED_SECRET: 'test-secret',
    SELF_URL: 'https://worker.example.test',
    OPENAI_API_KEY: 'test-key',
    SELF: {
      fetch: async () => {
        await fetchGate;
        return new Response(null, { status: 204 });
      },
    },
  };
  const ctx = {
    waitUntil: (_promise: Promise<unknown>) => {
      waitUntilCalls += 1;
    },
  };

  let settled = false;
  const pending = runEngines(
    env,
    ctx,
    brand,
    oldPrompts,
    ['chatgpt'],
    undefined,
    true,
  ).then((result) => {
    settled = true;
    return result;
  });

  await Promise.resolve();
  assert.equal(settled, false, 'wait mode must not return before SELF.fetch settles');
  assert.equal(waitUntilCalls, 0, 'wait mode must not delegate work to waitUntil');

  releaseFetch();
  assert.deepEqual(await pending, {
    run_ids: { chatgpt: run.id },
    engines: ['chatgpt'],
    failed_engines: [],
  });
  assert.equal(settled, true);
});

test('runEngines marks non-2xx and rejected service dispatches terminal without retries', async () => {
  for (const [label, handler, expectedMessage] of [
    ['503', async () => new Response('temporarily unavailable', { status: 503 }), 'Engine dispatch returned HTTP 503'],
    ['rejection', async () => { throw new Error('connection lost'); }, 'Engine dispatch failed before completion'],
  ] as const) {
    let fetchCalls = 0;
    const failures: Array<{ runId: string; error: string }> = [];
    const db = {
      reserveLiveRun: async () => ({
        run: {
          id: 'transport-' + label,
          brand_id: brand.id,
          engine: 'chatgpt',
          mode: 'live' as const,
          status: 'in_progress' as const,
          batch_id: null,
          prompts_total: 1,
          prompts_completed: 0,
          cost_eur_estimate: null,
          error: null,
          started_at: 0,
          completed_at: null,
        },
        started: true,
      }),
      failRunIfInProgress: async (runId: string, error: string) => {
        failures.push({ runId, error });
        return true;
      },
    } as Db;
    const env = {
      db,
      SEED_SECRET: 'test-secret',
      SELF_URL: 'https://worker.example.test',
      OPENAI_API_KEY: 'test-key',
      SELF: {
        fetch: async () => {
          fetchCalls += 1;
          return handler();
        },
      },
    };
    const ctx = { waitUntil: () => { throw new Error('waitUntil not expected'); } };
    const result = await runEngines(env, ctx, brand, [oldPrompts[0]], ['chatgpt'], undefined, true);
    assert.deepEqual(result.engines, ['chatgpt']);
    assert.deepEqual(result.failed_engines, ['chatgpt']);
    assert.deepEqual(failures, [{ runId: 'transport-' + label, error: expectedMessage }]);
    assert.equal(fetchCalls, 1, 'transport failure must not trigger another provider request');
  }
});

test('synchronous dispatch reports only failed newly started engines, preserving all run IDs', async () => {
  const attempts: string[] = [];
  const failures: string[] = [];
  const db = {
    reserveLiveRun: async (_brand: Brand, engine: string) => ({
      run: { id: `run-${engine}` } as Run,
      started: engine !== 'gemini',
    }),
    failRunIfInProgress: async (runId: string) => {
      failures.push(runId);
      return true;
    },
  } as Db;
  const env = {
    db,
    SEED_SECRET: 'test-secret',
    SELF_URL: 'https://worker.example.test',
    OPENAI_API_KEY: 'test-key',
    ANTHROPIC_API_KEY: 'test-key',
    GEMINI_API_KEY: 'test-key',
    SELF: { fetch: async (request: Request) => {
      const { engine } = await request.json() as { engine: string };
      attempts.push(engine);
      return new Response(null, { status: engine === 'claude' ? 500 : 204 });
    } },
  };
  const ctx = { waitUntil: () => { throw new Error('waitUntil not expected'); } };
  const result = await runEngines(env, ctx, brand, oldPrompts,
    ['chatgpt', 'claude', 'gemini'], undefined, true);
  assert.deepEqual(result, {
    run_ids: { chatgpt: 'run-chatgpt', claude: 'run-claude', gemini: 'run-gemini' },
    engines: ['chatgpt', 'claude'],
    failed_engines: ['claude'],
  });
  assert.deepEqual(attempts.sort(), ['chatgpt', 'claude']);
  assert.deepEqual(failures, ['run-claude']);
});

test('dispatch failures keep private diagnostics out of logs and reconcile every failed engine', async (t) => {
  const diagnostics = t.mock.method(console, 'error', () => {});
  const attempts: string[] = [];
  const failures: Array<{ runId: string; error: string }> = [];
  let conversions = 0;
  const unprintableFailure = {
    toString() {
      conversions += 1;
      throw new Error('private coercion failure');
    },
  };
  const db = {
    reserveLiveRun: async (_brand: Brand, engine: string) => ({
      run: { id: `run-${engine}` } as Run,
      started: true,
    }),
    failRunIfInProgress: async (runId: string, error: string) => {
      failures.push({ runId, error });
      if (runId === 'run-chatgpt') throw new Error('private storage diagnostic');
      if (runId === 'run-claude') throw unprintableFailure;
      return true;
    },
  } as Db;
  const env = {
    db,
    SEED_SECRET: 'test-secret',
    SELF_URL: 'https://worker.example.test',
    OPENAI_API_KEY: 'test-key',
    ANTHROPIC_API_KEY: 'test-key',
    GEMINI_API_KEY: 'test-key',
    SELF: { fetch: async (request: Request) => {
      const { engine } = await request.json() as { engine: string };
      attempts.push(engine);
      if (engine === 'chatgpt') throw new Error('private dispatch diagnostic');
      if (engine === 'claude') throw unprintableFailure;
      return new Response(null, { status: 503 });
    } },
  };
  const ctx = { waitUntil: () => { throw new Error('waitUntil not expected'); } };
  const result = await runEngines(env, ctx, brand, oldPrompts,
    ['chatgpt', 'claude', 'gemini'], undefined, true);
  assert.deepEqual(result.failed_engines, ['chatgpt', 'claude', 'gemini']);
  assert.deepEqual(attempts.sort(), ['chatgpt', 'claude', 'gemini']);
  assert.deepEqual(failures, [
    { runId: 'run-chatgpt', error: 'Engine dispatch failed before completion' },
    { runId: 'run-claude', error: 'Engine dispatch failed before completion' },
    { runId: 'run-gemini', error: 'Engine dispatch returned HTTP 503' },
  ]);
  assert.equal(conversions, 0, 'raw thrown values must not be coerced');
  assert.equal(diagnostics.mock.callCount(), 5);
  const logged = JSON.stringify(diagnostics.mock.calls.map((call) => call.arguments));
  assert.doesNotMatch(logged, /private (dispatch|storage|coercion) diagnostic|private coercion failure/);
  assert.match(logged, /run-chatgpt/);
  assert.match(logged, /run-claude/);
  assert.match(logged, /run-gemini/);
});

test('runEngines releases earlier reservations if a later engine cannot reserve', async () => {
  const failed: string[] = [];
  let dispatched = 0;
  const db = {
    reserveLiveRun: async (_brand: Brand, engine: string) => {
      if (engine === 'claude') throw new Error('database unavailable');
      return { run: { id: 'reserved-chatgpt' } as Run, started: true };
    },
    failRunIfInProgress: async (runId: string) => {
      failed.push(runId);
      return true;
    },
  } as Db;
  const env = {
    db,
    SEED_SECRET: 'test-secret',
    SELF_URL: 'https://worker.example.test',
    OPENAI_API_KEY: 'test-key',
    ANTHROPIC_API_KEY: 'test-key',
    SELF: { fetch: async () => {
      dispatched += 1;
      return new Response(null, { status: 204 });
    } },
  };
  const ctx = { waitUntil: () => { throw new Error('no dispatch should start'); } };
  await assert.rejects(
    runEngines(env, ctx, brand, oldPrompts, ['chatgpt', 'claude']),
    /database unavailable/,
  );
  assert.deepEqual(failed, ['reserved-chatgpt']);
  assert.equal(dispatched, 0);
});
