import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleAdminGeneratePrompts } from '../../src/core/admin-prompt-set.ts';
import type { Brand, Db, NewPromptInput } from '../../src/db/types.ts';

const brand: Brand = {
  id: 'acme',
  user_id: 'user',
  domain: 'acme.com',
  name: 'Acme',
  category: 'Project management',
  competitors: [],
  aliases: [],
  exclude_terms: [],
  refresh_frequency: 'weekly',
  created_at: 1,
  updated_at: 1,
};
const env = { ANTHROPIC_API_KEY: 'offline-test-key' };

function request(body: unknown = { brand_id: brand.id, count: 1 }): Request {
  return new Request('https://example.test/admin/generate-prompts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function generatedResponse(): Response {
  return new Response(JSON.stringify({
    stop_reason: 'end_turn',
    content: [{
      type: 'text',
      text: JSON.stringify([{ prompt: 'Best tools for agencies?', intent_stage: 'comparison', shape: 'best X' }]),
    }],
  }), { headers: { 'content-type': 'application/json' } });
}

test('admin generation keeps its success response and guarded prompt replacement', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async () => generatedResponse());
  const writes: unknown[][] = [];
  const db = {
    getBrand: async () => brand,
    getActivePrompts: async () => [{ id: 'old-prompt' }],
    replacePrompts: async (...args: [string, NewPromptInput[], string[], string | null]) => {
      writes.push(args);
      return args[1].length;
    },
  } as unknown as Db;
  const response = await handleAdminGeneratePrompts(request(), env, db);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    brand_id: brand.id, prompts_inserted: 1, prompt_source: 'generated',
  });
  assert.equal(provider.mock.callCount(), 1);
  assert.deepEqual(writes, [[brand.id, [{
    text: 'Best tools for agencies?', intent_stage: 'comparison', shape: 'best X',
  }], ['old-prompt'], brand.category]]);
});

test('admin generation reports a concurrent roster conflict as 409 without a second provider call', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async () => generatedResponse());
  let writes = 0;
  const db = {
    getBrand: async () => brand,
    getActivePrompts: async () => [{ id: 'old-prompt' }],
    replacePrompts: async () => { writes++; return 0; },
  } as unknown as Db;
  const response = await handleAdminGeneratePrompts(request(), env, db);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: 'prompt generation failed',
    message: 'Active prompts or brand category changed; review the current prompt set before retrying.',
  });
  assert.equal(provider.mock.callCount(), 1);
  assert.equal(writes, 1);
});

test('admin generation does not reflect storage exceptions or read unsafe error messages', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async () => generatedResponse());
  const diagnostic = t.mock.method(console, 'error', () => {});
  const hostileError = Object.defineProperty(new Error(), 'message', {
    get() { throw new Error('PRIVATE_MESSAGE_ACCESSOR'); },
  });
  const hostilePrototype = new Proxy({}, {
    getPrototypeOf() { throw new Error('PRIVATE_PROTOTYPE_ACCESSOR'); },
  });
  for (const failure of [new Error('PRIVATE_STORAGE_VALUE'), null, hostileError, hostilePrototype]) {
    const db = {
      getBrand: async () => { throw failure; },
    } as unknown as Db;
    const response = await handleAdminGeneratePrompts(request(), env, db);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      error: 'prompt generation failed',
      message: 'Review provider configuration and the current prompt set before retrying.',
    });
  }
  assert.equal(provider.mock.callCount(), 0);
  assert.deepEqual(diagnostic.mock.calls.map((call) => call.arguments), [
    ['handleAdminGeneratePrompts: generation failed'],
    ['handleAdminGeneratePrompts: generation failed'],
    ['handleAdminGeneratePrompts: generation failed'],
    ['handleAdminGeneratePrompts: generation failed'],
  ]);
});

test('admin generation keeps persistence failures private and does not repeat the scan', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async () => generatedResponse());
  const diagnostic = t.mock.method(console, 'error', () => {});
  let writes = 0;
  const db = {
    getBrand: async () => brand,
    getActivePrompts: async () => [],
    replacePrompts: async () => {
      writes++;
      throw new Error('PRIVATE_PROMPT_CONTENT');
    },
  } as unknown as Db;
  const response = await handleAdminGeneratePrompts(request(), env, db);
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /PRIVATE_PROMPT_CONTENT/);
  assert.deepEqual(diagnostic.mock.calls.map((call) => call.arguments), [
    ['handleAdminGeneratePrompts: generation failed'],
  ]);
  assert.equal(provider.mock.callCount(), 1);
  assert.equal(writes, 1);
});

test('admin generation rejects missing or whitespace-only keys and invalid counts before reading storage', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async () => generatedResponse());
  let reads = 0;
  const db = {
    getBrand: async () => { reads++; return brand; },
  } as unknown as Db;
  for (const credentials of [{}, { ANTHROPIC_API_KEY: '   ' }]) {
    const response = await handleAdminGeneratePrompts(request(), credentials, db);
    assert.equal(response.status, 400);
    assert.match(await response.text(), /ANTHROPIC_API_KEY not set/);
  }
  for (const count of [0, 51, 1.5, '2', null]) {
    const response = await handleAdminGeneratePrompts(request({ brand_id: brand.id, count }), env, db);
    assert.equal(response.status, 400);
    assert.match(await response.text(), /count must be an integer/);
  }
  assert.equal(reads, 0);
  assert.equal(provider.mock.callCount(), 0);
});
