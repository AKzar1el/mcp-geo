import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatCompletion as completeAiMode, runLive as runAiMode } from '../../src/core/ai-mode.ts';
import { chatCompletion as completeAiOverviews, runLive as runAiOverviews } from '../../src/core/ai-overviews.ts';
import { redactSerpApiError } from '../../src/core/serpapi-error.ts';
import type { Brand, Db, EnginePromptResult, Prompt } from '../../src/db/types.ts';

const brand = { domain: 'acme.example', name: 'Acme', competitors: [], aliases: [], exclude_terms: [] } as Brand;
const prompt = { id: 'p1', text: 'Where is Acme mentioned?' } as Prompt;
const secret = 'secret+SerpAPI/123';
const encodedSecret = encodeURIComponent(secret);

async function assertFailureKeepsCredentialsPrivate(
  run: (db: Db) => Promise<void>,
  fakeFetch: typeof fetch,
  expectedDiagnostic: RegExp,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const logs: string[] = [];
  let persisted: EnginePromptResult[] = [];
  const db = {
    persistEngineRun: async (
      _runId: string, _engine: string, _model: string, _ttl: number,
      results: EnginePromptResult[],
    ) => { persisted = results; },
  } as unknown as Db;
  globalThis.fetch = fakeFetch;
  console.error = (...args: unknown[]) => { logs.push(JSON.stringify(args)); };
  try {
    await run(db);
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
  }

  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].status, 'failed');
  assert.match(persisted[0].error_message ?? '', expectedDiagnostic);
  const exposed = [persisted[0].error_message ?? '', ...logs].join('\n');
  assert.doesNotMatch(exposed, /secret\+SerpAPI\/123/i);
  assert.ok(!exposed.includes(encodedSecret), 'URL-encoded API key must not enter diagnostics');
  assert.doesNotMatch(exposed, /PRIVATE malformed|PRIVATE ma/);
  assert.doesNotMatch(exposed, /PRIVATE interrupted stream/);
}

test('AI Mode redacts raw and URL-encoded SerpAPI API keys from failed request diagnostics', async () => {
  await assertFailureKeepsCredentialsPrivate(
    (db) => runAiMode(
      { db, SERPAPI_API_KEY: secret, SERPAPI_AI_MODE_ENABLED: 'true' },
      brand, [prompt], 'run-mode',
    ),
    (async (input: RequestInfo | URL) => {
      throw new Error(`network failed for ${String(input)}; credential ${secret}`);
    }) as typeof fetch,
    /network failed/,
  );
});

test('AI Overviews redacts SerpAPI API keys echoed by upstream HTTP failures', async () => {
  await assertFailureKeepsCredentialsPrivate(
    (db) => runAiOverviews(
      { db, SERPAPI_API_KEY: secret },
      brand, [prompt], 'run-overview',
    ),
    (async () => new Response(
      `quota rejected: api_key=${secret}; encoded=${encodedSecret}`,
      { status: 403 },
    )) as typeof fetch,
    /403/,
  );
});

test('malformed SerpAPI JSON does not expose response excerpts in completion errors', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('PRIVATE malformed provider response');
  try {
    await assert.rejects(completeAiMode(secret, prompt.text), {
      message: 'SerpAPI AI Mode invalid JSON response',
    });
    await assert.rejects(completeAiOverviews(secret, prompt.text), {
      message: 'SerpAPI AI Overview invalid JSON response',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SerpAPI completion helpers redact credentials before propagating upstream failures', async () => {
  const originalFetch = globalThis.fetch;
  const echoed = `raw=${secret}; encoded=${encodedSecret}`;
  const failures: { fetch: typeof fetch; diagnostic: RegExp }[] = [
    {
      fetch: async () => { throw new Error(`network failed: ${echoed}`); },
      diagnostic: /network failed/,
    },
    {
      fetch: async () => new Response(`quota rejected: ${echoed}`, { status: 403 }),
      diagnostic: /403.*quota rejected/,
    },
    {
      fetch: async () => new Response(JSON.stringify({ error: `provider rejected: ${echoed}` })),
      diagnostic: /provider rejected/,
    },
    {
      fetch: async () => new Response(new ReadableStream({
        start(controller) { controller.error(new Error(`body read failed: ${echoed}`)); },
      }), { status: 502 }),
      diagnostic: /502 \(unable to read error response\)$/,
    },
  ];
  try {
    for (const failure of failures) {
      globalThis.fetch = failure.fetch;
      for (const complete of [completeAiMode, completeAiOverviews]) {
        await assert.rejects(complete(secret, prompt.text), (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, failure.diagnostic);
          assert.ok(!error.message.includes(secret), 'raw API key must not enter completion errors');
          assert.ok(!error.message.includes(encodedSecret), 'encoded API key must not enter completion errors');
          assert.equal(error.cause, undefined);
          return true;
        });
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('malformed SerpAPI JSON is recorded as a safe failed prompt by both engines', async () => {
  const malformedFetch = async () => new Response('PRIVATE malformed provider response');
  await assertFailureKeepsCredentialsPrivate(
    (db) => runAiMode({ db, SERPAPI_API_KEY: secret, SERPAPI_AI_MODE_ENABLED: 'true' }, brand, [prompt], 'run-mode'),
    malformedFetch,
    /^SerpAPI AI Mode invalid JSON response$/,
  );
  await assertFailureKeepsCredentialsPrivate(
    (db) => runAiOverviews({ db, SERPAPI_API_KEY: secret }, brand, [prompt], 'run-overview'),
    malformedFetch,
    /^SerpAPI AI Overview invalid JSON response$/,
  );
});

test('interrupted SerpAPI error streams retain HTTP status without exposing transport details', async () => {
  const interruptedFetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.error(new Error(`PRIVATE interrupted stream ${secret}`, {
        cause: new Error(encodedSecret),
      }));
    },
  }), { status: 503 });
  await assertFailureKeepsCredentialsPrivate(
    (db) => runAiMode({ db, SERPAPI_API_KEY: secret, SERPAPI_AI_MODE_ENABLED: 'true' }, brand, [prompt], 'run-mode'),
    interruptedFetch,
    /^SerpAPI AI Mode search failed: 503 \(unable to read error response\)$/,
  );
  await assertFailureKeepsCredentialsPrivate(
    (db) => runAiOverviews({ db, SERPAPI_API_KEY: secret }, brand, [prompt], 'run-overview'),
    interruptedFetch,
    /^SerpAPI search failed: 503 \(unable to read error response\)$/,
  );
});

test('redactSerpApiError redacts unknown raw, URL-encoded, and JSON api_key values', () => {
  const unknownKey = 'unknown_live_key_987';
  const raw = redactSerpApiError(new Error(`upstream failed: api_key=${unknownKey}&engine=google`));
  assert.ok(!raw.includes(unknownKey));
  assert.equal(raw, 'upstream failed: api_key=[REDACTED]&engine=google');

  const encoded = redactSerpApiError(new Error(`redirect=https%3A%2F%2Fserpapi.com%3Fapi_key%3D${unknownKey}%26engine%3Dgoogle`));
  assert.ok(!encoded.includes(unknownKey));
  assert.equal(encoded, 'redirect=https%3A%2F%2Fserpapi.com%3Fapi_key%3D[REDACTED]%26engine%3Dgoogle');

  const jsonBody = redactSerpApiError(new Error(`body={"api_key":"${unknownKey}","status":"error"}`));
  assert.ok(!jsonBody.includes(unknownKey));
  assert.equal(jsonBody, 'body={"api_key":"[REDACTED]","status":"error"}');
});

test('unknown SerpAPI keys remain redacted when JSON strings contain escapes', () => {
  const diagnostic = JSON.stringify({ api_key: 'dummy"secret\\tail', status: 'error' });
  assert.equal(redactSerpApiError(diagnostic), '{"api_key":"[REDACTED]","status":"error"}');
});

test('unknown SerpAPI keys are redacted when URL parameter names are percent-encoded', () => {
  assert.equal(
    redactSerpApiError('redirect=https%3A%2F%2Fexample.test%3Fapi%5Fkey%3Ddummy123%26engine%3Dgoogle'),
    'redirect=https%3A%2F%2Fexample.test%3Fapi%5Fkey%3D[REDACTED]%26engine%3Dgoogle',
  );
  assert.equal(
    redactSerpApiError('https://example.test?%61pi_key=dummy%26secret&engine=google'),
    'https://example.test?%61pi_key=[REDACTED]&engine=google',
  );
  assert.equal(
    redactSerpApiError('https://example.test?api_key=dummy%26secret&engine=google'),
    'https://example.test?api_key=[REDACTED]&engine=google',
  );
});
