import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectBatch, submitBatch } from '../../src/core/openai.js';
import type { Brand, Db, EnginePromptResult, Prompt, Run } from '../../src/db/types.js';

const key = 'sk-OFFLINE-BATCH-KEY+/=123456';
const encodedKey = encodeURIComponent(key);
const formKey = new URLSearchParams({ key }).toString().slice('key='.length);
const echoed = `raw ${key}; percent ${encodedKey}; form ${formKey}`;
const brand = { id: 'acme', domain: 'acme.com', name: 'Acme', competitors: [], aliases: [], exclude_terms: [] } as Brand;
const prompt = { id: 'p1', brand_id: brand.id, text: 'Which tools compete with Acme?' } as Prompt;
const run = {
  id: 'batch-private', brand_id: brand.id, engine: 'chatgpt', mode: 'batch',
  status: 'in_progress', batch_id: 'batch-id', prompts_total: 1,
  prompts_completed: 0, batch_input_file_id: null, started_at: 0,
  completed_at: null, error: null,
} as Run;

function noSecret(value: string): void {
  assert.ok(!value.includes(key), 'raw key exposed');
  assert.ok(!value.includes(encodedKey), 'percent-encoded key exposed');
  assert.ok(!value.includes(formKey), 'form-encoded key exposed');
  assert.match(value, /\[REDACTED\]/);
}

async function withFetch(
  handler: (path: string) => Response | Promise<Response>,
  operation: () => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => handler(new URL(input.toString()).pathname)) as typeof fetch;
  try {
    await operation();
  } finally {
    globalThis.fetch = original;
  }
}

test('OpenAI Batch submission redacts credential echoes from rejected uploads and creation', async () => {
  for (const stage of ['upload', 'create'] as const) {
    const updates: Array<Partial<Run>> = [];
    const db = {
      updateRun: async (_id: string, fields: Partial<Run>) => { updates.push(fields); },
    } as unknown as Db;
    await withFetch(
      (path) => path === '/v1/files' && stage === 'create'
        ? new Response(JSON.stringify({ id: 'file-id' }), { status: 200 })
        : new Response(echoed, { status: 403 }),
      async () => {
        await assert.rejects(submitBatch({ db, OPENAI_API_KEY: key }, brand, [prompt], run.id),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.match(error.message, /403/);
            noSecret(error.message);
            return true;
          });
      },
    );
    assert.equal(updates.length, 1);
    assert.equal(updates[0].status, 'failed');
    noSecret(String(updates[0].error));
  }
});

test('OpenAI Batch submission redacts network failure and persistence diagnostic echoes', async () => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const logs: string[] = [];
  console.error = (...args: unknown[]) => { logs.push(JSON.stringify(args)); };
  globalThis.fetch = (async () => { throw new Error(`network error: ${echoed}`); }) as typeof fetch;
  const db = {
    updateRun: async () => { throw new Error(`persistence failed: ${echoed}`); },
  } as unknown as Db;
  try {
    await assert.rejects(submitBatch({ db, OPENAI_API_KEY: key }, brand, [prompt], run.id),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        noSecret(error.message);
        return true;
      });
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
  assert.equal(logs.length, 1);
  noSecret(logs[0]);
});

const unsafeResourceIds = ['../models', '..', '.', 'file/child', 'file\\child',
  'file?query=1', 'file#fragment', '%2e%2e', ' file-id', 'file-id\n'];

test('OpenAI Batch rejects malformed submission receipts without exposing raw parser diagnostics', async () => {
  for (const stage of ['upload', 'create'] as const) {
    for (const payload of ['private-provider-payload', 'null', '[]', '{}',
      ...unsafeResourceIds.map((id) => JSON.stringify({ id }))]) {
      const updates: Array<Partial<Run>> = [];
      const paths: string[] = [];
      const db = {
        updateRun: async (_id: string, fields: Partial<Run>) => { updates.push(fields); },
      } as unknown as Db;
      const expected = payload === 'private-provider-payload'
        ? `OpenAI invalid ${stage === 'upload' ? 'file upload' : 'batch create'} JSON response`
        : stage === 'upload'
          ? 'OpenAI file upload returned no file id or an invalid file id'
          : 'OpenAI batch create returned no batch id or an invalid batch id';
      await withFetch((path) => {
        paths.push(path);
        return path === '/v1/files' && stage === 'create'
          ? new Response(JSON.stringify({ id: 'file-id' }))
          : new Response(payload);
      }, async () => {
        await assert.rejects(submitBatch({ db, OPENAI_API_KEY: key }, brand, [prompt], run.id),
          { message: expected });
      });
      assert.deepEqual(paths, stage === 'upload' ? ['/v1/files'] : ['/v1/files', '/v1/batches']);
      assert.equal(updates.length, 1);
      assert.equal(updates[0].status, 'failed');
      assert.equal(updates[0].error, expected);
      assert.equal(typeof updates[0].completed_at, 'number');
    }
  }
});

test('OpenAI Batch creation receipts must match the submitted file and endpoint', async () => {
  const valid = { id: 'batch-id', input_file_id: 'file-id', endpoint: '/v1/chat/completions' };
  for (const receipt of [
    { ...valid, input_file_id: 'file-other' },
    { ...valid, input_file_id: undefined },
    { ...valid, input_file_id: echoed },
    { ...valid, endpoint: '/v1/responses' },
    { ...valid, endpoint: undefined },
    { ...valid, endpoint: echoed },
  ]) {
    const updates: Array<Partial<Run>> = [];
    const paths: string[] = [];
    const db = {
      updateRun: async (_id: string, fields: Partial<Run>) => { updates.push(fields); },
    } as unknown as Db;
    const expected = 'OpenAI batch create returned a mismatched input file or endpoint';
    await withFetch((path) => {
      paths.push(path);
      return Response.json(path === '/v1/files' ? { id: 'file-id' } : receipt);
    }, async () => {
      await assert.rejects(submitBatch({ db, OPENAI_API_KEY: key }, brand, [prompt], run.id),
        { message: expected });
    });
    assert.deepEqual(paths, ['/v1/files', '/v1/batches']);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].status, 'failed');
    assert.equal(updates[0].error, expected);
    assert.equal(updates[0].batch_id, undefined);
    assert.equal(typeof updates[0].completed_at, 'number');
  }
});

test('OpenAI Batch does not interpolate malformed stored IDs into provider URLs', async () => {
  const db = {
    updateRun: async () => { assert.fail('invalid stored ID must not mutate the run'); },
  } as unknown as Db;
  await withFetch(() => { assert.fail('invalid stored ID must not reach the provider'); }, async () => {
    for (const batch_id of unsafeResourceIds) {
      await assert.rejects(collectBatch({ db, OPENAI_API_KEY: key }, { ...run, batch_id }, brand),
        { message: 'OpenAI invalid stored batch id' });
    }
  });
});

test('OpenAI Batch polling redacts status and output download errors without closing retryable runs', async () => {
  for (const stage of ['status', 'download'] as const) {
    const updates: Array<Partial<Run>> = [];
    const db = {
      updateRun: async (_id: string, fields: Partial<Run>) => { updates.push(fields); },
    } as unknown as Db;
    await withFetch(
      (path) => path.includes('/batches/') && stage === 'download'
        ? new Response(JSON.stringify({ id: run.batch_id, status: 'completed', output_file_id: 'file-id' }), { status: 200 })
        : new Response(echoed, { status: 503 }),
      async () => {
        await assert.rejects(collectBatch({ db, OPENAI_API_KEY: key }, run, brand),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.match(error.message, /503/);
            noSecret(error.message);
            return true;
          });
      },
    );
    assert.deepEqual(updates, []);
  }
});

function interruptedBatchResponse(status: number): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new Error(`private stream diagnostic: ${echoed}`));
    },
  }), { status });
}

test('OpenAI Batch submission keeps interrupted HTTP error streams private and terminal', async () => {
  for (const [stage, label] of [['upload', 'file upload'], ['create', 'batch create']] as const) {
    const updates: Array<Partial<Run>> = [];
    const paths: string[] = [];
    const db = {
      updateRun: async (_id: string, fields: Partial<Run>) => { updates.push(fields); },
    } as unknown as Db;
    const expected = `OpenAI ${label} failed: 403 (unable to read error response)`;
    await withFetch((path) => {
      paths.push(path);
      return stage === 'create' && path === '/v1/files'
        ? new Response(JSON.stringify({ id: 'file-id' }))
        : interruptedBatchResponse(403);
    }, async () => {
      await assert.rejects(submitBatch({ db, OPENAI_API_KEY: key }, brand, [prompt], run.id),
        { message: expected });
    });
    assert.deepEqual(paths, stage === 'upload' ? ['/v1/files'] : ['/v1/files', '/v1/batches']);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].status, 'failed');
    assert.equal(updates[0].error, expected);
    assert.equal(typeof updates[0].completed_at, 'number');
  }
});

test('OpenAI Batch collection keeps interrupted status and file streams private and retryable', async () => {
  for (const [stage, status, expected] of [
    ['status', 503, 'OpenAI batch status failed: 503 (unable to read error response)'],
    ['output', 503, 'OpenAI batch output file failed: 503 (unable to read error response)'],
    ['error', 503, 'OpenAI batch error file failed: 503 (unable to read error response)'],
    ['output', 200, 'OpenAI batch output file: unable to read response'],
    ['error', 200, 'OpenAI batch error file: unable to read response'],
  ] as const) {
    const paths: string[] = [];
    const db = {
      updateRun: async () => { assert.fail('transport failure must not close the run'); },
      persistEngineRun: async () => { assert.fail('incomplete file must not persist results'); },
    } as unknown as Db;
    await withFetch((path) => {
      paths.push(path);
      if (stage !== 'status' && path === '/v1/batches/batch-id') {
        return new Response(JSON.stringify({ id: run.batch_id, status: 'completed', [`${stage}_file_id`]: 'file-id' }));
      }
      return interruptedBatchResponse(status);
    }, async () => {
      await assert.rejects(collectBatch({ db, OPENAI_API_KEY: key }, run, brand),
        { message: expected });
    });
    assert.deepEqual(paths, stage === 'status' ? ['/v1/batches/batch-id']
      : ['/v1/batches/batch-id', '/v1/files/file-id/content']);
  }
});

test('OpenAI Batch rejects malformed polling payloads without mutating retryable runs or exposing provider data', async () => {
  for (const payload of [
    `not JSON ${echoed}`,
    'null',
    '[]',
    '{}',
    JSON.stringify({ id: run.batch_id, status: null }),
    JSON.stringify({ id: run.batch_id, status: { toString: null } }),
    JSON.stringify({ id: run.batch_id, status: echoed }),
    JSON.stringify({ id: run.batch_id, status: 'completed', output_file_id: {} }),
    JSON.stringify({ id: run.batch_id, status: 'completed', error_file_id: '   ' }),
    ...unsafeResourceIds.flatMap((id) => [
      JSON.stringify({ id: run.batch_id, status: 'completed', output_file_id: id }),
      JSON.stringify({ id: run.batch_id, status: 'completed', error_file_id: id }),
    ]),
    JSON.stringify({ id: run.batch_id, status: 'completed', request_counts: [] }),
    JSON.stringify({ id: run.batch_id, status: 'completed', request_counts: { total: echoed } }),
    JSON.stringify({ id: run.batch_id, status: 'completed', request_counts: { failed: -1 } }),
  ]) {
    const updates: Array<Partial<Run>> = [];
    const db = {
      updateRun: async (_id: string, fields: Partial<Run>) => { updates.push(fields); },
    } as unknown as Db;
    const paths: string[] = [];
    await withFetch((path) => {
      paths.push(path);
      return new Response(payload, { status: 200 });
    }, async () => {
      await assert.rejects(collectBatch({ db, OPENAI_API_KEY: key }, run, brand),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /^OpenAI invalid batch status (?:JSON response|response shape)$/);
          assert.ok(!error.message.includes(key));
          assert.ok(!error.message.includes(encodedKey));
          assert.ok(!error.message.includes(formKey));
          return true;
        });
    });
    assert.deepEqual(paths, ['/v1/batches/batch-id']);
    assert.deepEqual(updates, []);
  }
});

test('OpenAI Batch rejects missing, malformed, and mismatched status identities before downloads or writes', async () => {
  for (const id of [undefined, null, '', 123, { toString: null }, ['batch-id'], 'batch-other', echoed]) {
    for (const status of ['in_progress', 'completed', 'failed']) {
      const db = {
        updateRun: async () => { assert.fail('unbound status must not mutate the run'); },
        getPromptsByIds: async () => { assert.fail('unbound status must not read prompts'); },
        persistEngineRun: async () => { assert.fail('unbound status must not persist evidence'); },
      } as unknown as Db;
      const paths: string[] = [];
      await withFetch((path) => {
        paths.push(path);
        return new Response(JSON.stringify({ id, status, output_file_id: 'output' }));
      }, async () => {
        await assert.rejects(collectBatch({ db, OPENAI_API_KEY: key }, run, brand),
          { message: 'OpenAI invalid batch status response shape' });
      });
      assert.deepEqual(paths, ['/v1/batches/batch-id']);
    }
  }
});

test('OpenAI Batch rejects inconsistent status file references and endpoints before downloads or writes', async () => {
  for (const metadata of [
    { output_file_id: 'same-file', error_file_id: 'same-file' },
    { input_file_id: 'same-file', output_file_id: 'same-file' },
    { input_file_id: 'same-file', error_file_id: 'same-file' },
    { input_file_id: null },
    { input_file_id: '../other' },
    { endpoint: null },
    { endpoint: '/v1/embeddings' },
    { endpoint: echoed },
  ]) {
    for (const status of ['in_progress', 'completed', 'expired']) {
      const db = {
        updateRun: async () => { assert.fail('invalid status must not mutate the run'); },
        getPromptsByIds: async () => { assert.fail('invalid status must not read prompts'); },
        persistEngineRun: async () => { assert.fail('invalid status must not persist evidence'); },
      } as unknown as Db;
      const paths: string[] = [];
      await withFetch((path) => {
        paths.push(path);
        return new Response(JSON.stringify({ id: run.batch_id, status, ...metadata }));
      }, async () => {
        await assert.rejects(collectBatch({ db, OPENAI_API_KEY: key }, run, brand),
          { message: 'OpenAI invalid batch status response shape' });
      });
      assert.deepEqual(paths, ['/v1/batches/batch-id']);
    }
  }
});

test('OpenAI Batch terminal result files cannot exceed the provider-declared request total', async () => {
  const partialRun = { ...run, prompts_total: 2 };
  const output = JSON.stringify({ custom_id: prompt.id, response: {
    status_code: 200, body: { choices: [{ finish_reason: 'stop', message: { content: 'Acme' } }] },
  } }) + '\n';
  const errorRow = JSON.stringify({ custom_id: 'p2', error: { message: 'Expired' } }) + '\n';

  for (const status of ['failed', 'expired', 'cancelled']) {
    for (const total of [0, 1]) {
      const updates: Array<Partial<Run>> = [];
      const paths: string[] = [];
      const db = {
        updateRun: async (_id: string, fields: Partial<Run>) => { updates.push(fields); },
        getPromptsByIds: async () => { assert.fail('contradictory result files must not resolve prompts'); },
        persistEngineRun: async () => { assert.fail('contradictory result files must not persist evidence'); },
      } as unknown as Db;
      await withFetch((path) => {
        paths.push(path);
        if (path === '/v1/batches/batch-id') {
          return new Response(JSON.stringify({ id: run.batch_id, status, output_file_id: 'output',
            ...(total === 1 ? { error_file_id: 'errors' } : {}), request_counts: { total } }));
        }
        return new Response(path === '/v1/files/output/content' ? output : errorRow);
      }, async () => {
        await assert.rejects(collectBatch({ db, OPENAI_API_KEY: key }, partialRun, brand),
          /OpenAI batch integrity error:.*result row.*declared total/);
      });
      assert.deepEqual(paths, ['/v1/batches/batch-id', '/v1/files/output/content',
        ...(total === 1 ? ['/v1/files/errors/content'] : [])]);
      assert.equal(updates.length, 1);
      assert.equal(updates[0].status, 'failed');
      assert.match(String(updates[0].error), /declared total/);
      assert.equal(typeof updates[0].completed_at, 'number');
    }
  }
});

test('OpenAI Batch accepts each known nonterminal status and nullable file metadata', async () => {
  for (const status of ['validating', 'in_progress', 'finalizing', 'cancelling']) {
    const updates: Array<Partial<Run>> = [];
    const db = {
      updateRun: async (_id: string, fields: Partial<Run>) => { updates.push(fields); },
    } as unknown as Db;
    await withFetch((path) => {
      assert.equal(path, '/v1/batches/batch-id');
      return new Response(JSON.stringify({ id: run.batch_id, status, input_file_id: 'input',
        endpoint: '/v1/chat/completions', output_file_id: null, error_file_id: null,
        request_counts: { total: 1, completed: 0, failed: 0 } }));
    }, async () => {
      assert.deepEqual(await collectBatch({ db, OPENAI_API_KEY: key }, run, brand), { ready: false, status });
    });
    assert.deepEqual(updates, [{ status: 'in_progress' }]);
  }
});

test('OpenAI Batch redacts provider error-file messages before persisting failed prompts', async () => {
  let stored: EnginePromptResult[] = [];
  const db = {
    getPromptsByIds: async () => [prompt],
    persistEngineRun: async (
      _runId: string, _engine: string, _model: string, _ttl: number, results: EnginePromptResult[],
    ) => { stored = results; },
  } as unknown as Db;
  await withFetch((path) => path.includes('/batches/')
    ? new Response(JSON.stringify({ id: run.batch_id, status: 'completed', error_file_id: 'errors' }), { status: 200 })
    : new Response(JSON.stringify({
      custom_id: 'p1', response: { status_code: 403, body: { error: { message: echoed } } },
    }) + '\n', { status: 200 }),
  async () => {
    const result = await collectBatch({ db, OPENAI_API_KEY: key }, run, brand);
    assert.equal(result.ready, true);
  });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].status, 'failed');
  noSecret(String(stored[0].error_message));
});

test('OpenAI Batch does not score or cache malformed output response containers', async () => {
  const choice = { finish_reason: 'stop', message: { content: 'Acme is cited.' } };
  for (const row of [
    { response: { status_code: '200', body: { choices: [choice] } } },
    { response: { status_code: 200.5, body: { choices: [choice] } } },
    { response: { status_code: null, body: { choices: [choice] } } },
    { response: { status_code: 200, body: { choices: { 0: choice } } } },
    { response: { status_code: 200, body: { choices: [{ ...choice, finish_reason: { toString: null } }] } } },
    { response: { status_code: 200, body: { choices: [choice], error: { message: 'provider error' } } } },
    { response: { status_code: 200, body: { choices: [choice] } }, error: { message: 'provider error' } },
  ]) {
    let stored: EnginePromptResult[] = [];
    const db = {
      getPromptsByIds: async () => [prompt],
      persistEngineRun: async (
        _id: string, _engine: string, _model: string, _ttl: number, results: EnginePromptResult[],
      ) => { stored = results; },
    } as unknown as Db;
    await withFetch((path) => path.includes('/batches/')
      ? new Response(JSON.stringify({ id: run.batch_id, status: 'completed', output_file_id: 'output' }))
      : new Response(JSON.stringify({ custom_id: prompt.id, ...row }) + '\n'), async () => {
      assert.deepEqual(await collectBatch({ db, OPENAI_API_KEY: key }, run, brand),
        { ready: true, status: 'completed', completed: 0, failed: 1 });
    });
    assert.equal(stored.length, 1);
    assert.equal(stored[0].status, 'failed');
    assert.equal(stored[0].raw_response, '');
    assert.equal(stored[0].cache_to_put, undefined);
  }
});

test('OpenAI Batch redacts credential echoes from output finish reasons', async () => {
  let stored: EnginePromptResult[] = [];
  const db = {
    getPromptsByIds: async () => [prompt],
    persistEngineRun: async (
      _id: string, _engine: string, _model: string, _ttl: number, results: EnginePromptResult[],
    ) => { stored = results; },
  } as unknown as Db;
  await withFetch((path) => path.includes('/batches/')
    ? new Response(JSON.stringify({ id: run.batch_id, status: 'completed', output_file_id: 'output' }))
    : new Response(JSON.stringify({ custom_id: prompt.id, response: {
      status_code: 200, body: { choices: [{ finish_reason: echoed, message: { content: 'Partial' } }] },
    } }) + '\n'), async () => {
    await collectBatch({ db, OPENAI_API_KEY: key }, run, brand);
  });
  assert.equal(stored[0].status, 'failed');
  noSecret(String(stored[0].error_message));
});

test('OpenAI Batch integrity failures redact untrusted custom IDs before throwing or persisting', async () => {
  const row = JSON.stringify({ custom_id: echoed });
  for (const [output, errors, expected] of [
    [`${row}\n${row}`, null, /duplicate custom_id.*output file/],
    [null, `${row}\n${row}`, /duplicate custom_id.*error file/],
    [row, row, /appears in both output and error files/],
    [row, null, /do not match stored prompts/],
    [JSON.stringify({ custom_id: `${echoed}${'x'.repeat(1000)}` }), null, /do not match stored prompts/],
  ] as const) {
    const updates: Array<Partial<Run>> = [];
    let persisted = false;
    const db = {
      getPromptsByIds: async () => [],
      updateRun: async (_id: string, fields: Partial<Run>) => { updates.push(fields); },
      persistEngineRun: async () => { persisted = true; },
    } as unknown as Db;
    await withFetch((path) => path.includes('/batches/')
      ? new Response(JSON.stringify({ id: run.batch_id, status: 'completed',
        output_file_id: output === null ? null : 'output',
        error_file_id: errors === null ? null : 'errors',
      }))
      : new Response(path.includes('/files/output/') ? output : errors), async () => {
      await assert.rejects(collectBatch({ db, OPENAI_API_KEY: key }, run, brand), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, expected);
        noSecret(error.message);
        assert.ok(error.message.length <= 500);
        return true;
      });
    });
    assert.equal(persisted, false);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].status, 'failed');
    assert.equal(typeof updates[0].completed_at, 'number');
    noSecret(String(updates[0].error));
    assert.ok(String(updates[0].error).length <= 500);
  }
});
