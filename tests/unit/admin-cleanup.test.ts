import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleAdminCleanupFailedRuns } from '../../src/admin-cleanup.ts';

function mockDb() {
  const calls: { sql: string; params: unknown[] }[] = [];
  const batches: unknown[][] = [];
  const db = {
    prepare(sql: string) {
      const call = { sql, params: [] as unknown[] };
      calls.push(call);
      return {
        bind(...params: unknown[]) {
          call.params = params;
          return {
            all: async () => { throw new Error('Count must execute inside the batch'); },
            run: async () => { throw new Error('Delete must execute inside the batch'); },
          };
        },
      };
    },
    async batch(statements: unknown[]) {
      batches.push(statements);
      return [{ results: [{ engine: 'chatgpt', n: 2 }] }, { success: true }];
    },
  };
  return { db: db as unknown as Parameters<typeof handleAdminCleanupFailedRuns>[1], calls, batches };
}

function request(body?: string): Request {
  return new Request('https://example.test/admin/cleanup-failed-runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
}

test('invalid cleanup scope never reaches the database', async () => {
  for (const body of [
    '{"brand_id":', undefined, '', ' ', 'null', 'true', '42', '"acme"', '[]',
    '{"brandId":"acme"}', '{"brand_id":"acme","unexpected":true}',
    '{"brand_id":null}', '{"brand_id":""}', '{"brand_id":"  "}', '{"brand_id":42}',
  ]) {
    const { db, calls, batches } = mockDb();
    const response = await handleAdminCleanupFailedRuns(request(body), db);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(calls, [], JSON.stringify(body));
    assert.deepEqual(batches, [], JSON.stringify(body));
  }
});

test('scoped cleanup binds the same brand for count and delete', async () => {
  const { db, calls, batches } = mockDb();
  const response = await handleAdminCleanupFailedRuns(request('{"brand_id":"acme"}'), db);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 2);
  assert.match(calls[0].sql, /^SELECT/);
  assert.match(calls[1].sql, /^DELETE/);
  for (const call of calls) {
    assert.match(call.sql, /prompt_id IN \(SELECT id FROM prompts WHERE brand_id = \?\)/);
    assert.deepEqual(call.params, ['acme']);
  }
  assert.deepEqual(await response.json(), {
    cleaned: true, brand_id: 'acme', total_deleted: 2, per_engine: { chatgpt: 2 },
  });
});

test('explicit empty object retains all-brand cleanup', async () => {
  const { db, calls, batches } = mockDb();
  const response = await handleAdminCleanupFailedRuns(request('{}'), db);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 2);
  for (const call of calls) {
    assert.doesNotMatch(call.sql, /brand_id =/);
    assert.deepEqual(call.params, []);
  }
  assert.equal((await response.json()).brand_id, null);
});
