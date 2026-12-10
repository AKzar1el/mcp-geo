import assert from 'node:assert/strict';
import test from 'node:test';
import { chatCompletion as anthropicChat, runLive as anthropicLive } from '../../src/core/anthropic.js';
import { chatCompletion as perplexityChat, runLive as perplexityLive } from '../../src/core/perplexity.js';
import { chatCompletion as xaiChat, runLive as xaiLive } from '../../src/core/xai.js';
import { chatCompletion as openaiChat, runLive as openaiLive } from '../../src/core/openai.js';
import { chatCompletion as geminiChat, runLive as geminiLive } from '../../src/core/gemini.js';
import { runLive as aiModeLive } from '../../src/core/ai-mode.js';
import { runLive as aiOverviewsLive } from '../../src/core/ai-overviews.js';
import { redactProviderError } from '../../src/core/provider-error.js';
import type { Brand, Db, EnginePromptResult, Prompt } from '../../src/db/types.js';

const key = 'sk-OFFLINE-CREDENTIAL-Only+/=987654';
const encodedKey = encodeURIComponent(key);
const formEncodedKey = new URLSearchParams({ key }).toString().slice('key='.length);
const lowerEscapeKey = encodedKey.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase());
const noncanonicalKey = encodedKey.replace(/^s/, '%73');
const brand = {
  domain: 'acme.com', name: 'Acme', competitors: [], aliases: [], exclude_terms: [],
} as Brand;
const prompts = [{ id: 'p1', text: 'What tools do agencies use?' } as Prompt];

const providers = [
  {
    name: 'Anthropic',
    keyName: 'ANTHROPIC_API_KEY',
    complete: (secret: string) => anthropicChat(secret, 'Question', 'System'),
    run: (db: Db) => anthropicLive({ db, ANTHROPIC_API_KEY: key }, brand, prompts, 'offline-run'),
    persist: (db: Db) => anthropicLive({ db, ANTHROPIC_API_KEY: key }, brand, [], 'offline-run'),
  },
  {
    name: 'Perplexity',
    keyName: 'PERPLEXITY_API_KEY',
    complete: (secret: string) => perplexityChat(secret, 'Question', 'System'),
    run: (db: Db) => perplexityLive({ db, PERPLEXITY_API_KEY: key }, brand, prompts, 'offline-run'),
    persist: (db: Db) => perplexityLive({ db, PERPLEXITY_API_KEY: key }, brand, [], 'offline-run'),
  },
  {
    name: 'xAI',
    keyName: 'XAI_API_KEY',
    complete: (secret: string) => xaiChat(secret, 'Question', 'System'),
    run: (db: Db) => xaiLive({ db, XAI_API_KEY: key }, brand, prompts, 'offline-run'),
    persist: (db: Db) => xaiLive({ db, XAI_API_KEY: key }, brand, [], 'offline-run'),
  },
  {
    name: 'OpenAI',
    keyName: 'OPENAI_API_KEY',
    complete: (secret: string) => openaiChat(secret, 'Question'),
    run: (db: Db) => openaiLive({ db, OPENAI_API_KEY: key }, brand, prompts, 'offline-run'),
    persist: (db: Db) => openaiLive({ db, OPENAI_API_KEY: key }, brand, [], 'offline-run'),
  },
];

const diagnosticProviders = [...providers,
  {
    name: 'Gemini',
    run: (db: Db) => geminiLive({ db, GEMINI_API_KEY: key }, brand, prompts, 'offline-run'),
    persist: (db: Db) => geminiLive({ db, GEMINI_API_KEY: key }, brand, [], 'offline-run'),
  },
  {
    name: 'AI Mode',
    run: (db: Db) => aiModeLive({ db, SERPAPI_API_KEY: key, SERPAPI_AI_MODE_ENABLED: 'true' }, brand, prompts, 'offline-run'),
    persist: (db: Db) => aiModeLive({ db, SERPAPI_API_KEY: key, SERPAPI_AI_MODE_ENABLED: 'true' }, brand, [], 'offline-run'),
  },
  {
    name: 'AI Overviews',
    run: (db: Db) => aiOverviewsLive({ db, SERPAPI_API_KEY: key }, brand, prompts, 'offline-run'),
    persist: (db: Db) => aiOverviewsLive({ db, SERPAPI_API_KEY: key }, brand, [], 'offline-run'),
  },
];

function assertNoSecret(text: string): void {
  assert.ok(!text.includes(key), 'raw provider key must not escape');
  assert.ok(!text.includes(encodedKey), 'percent-encoded provider key must not escape');
  assert.ok(!text.includes(formEncodedKey), 'form-encoded provider key must not escape');
  assert.ok(!text.includes(lowerEscapeKey), 'lowercase percent-encoded provider key must not escape');
  assert.ok(!text.includes(noncanonicalKey), 'noncanonical percent-encoded provider key must not escape');
}

test('provider redaction accepts mixed-case percent escapes without ignoring literal key case', () => {
  const secret = 'Offline-Key+/= space';
  const raw = 'Offline-Key%2b%2F%3d%20space';
  const form = 'Offline-Key%2B%2f%3D+space';
  assert.equal(
    redactProviderError(`${secret}; ${raw}; ${form}; offline-Key%2b%2F%3d%20space`, secret),
    '[REDACTED]; [REDACTED]; [REDACTED]; offline-Key%2b%2F%3d%20space',
  );
});

test('provider redaction consumes the full encoded key before an overlapping raw spelling', () => {
  assert.equal(redactProviderError('raw=a%; encoded=a%25', 'a%'), 'raw=[REDACTED]; encoded=[REDACTED]');
});

test('provider redaction covers noncanonical percent encodings of otherwise literal key characters', () => {
  const secret = 'Offline-Key+/= space';
  const partial = '%4fffline%2dKey%2b%2F%3d%20s%70ace';
  const form = 'O%66fline-Key%2B%2f%3D+s%70ace';
  const allEncoded = Array.from(secret, (character) => `%${character.charCodeAt(0).toString(16).padStart(2, '0')}`).join('');
  const otherCase = '%6fffline%2dKey%2b%2F%3d%20s%70ace';
  assert.equal(decodeURIComponent(partial), secret);
  assert.equal(new URLSearchParams(`key=${form}`).get('key'), secret);
  assert.equal(decodeURIComponent(allEncoded), secret);
  assert.equal(
    redactProviderError(`${partial}; ${form}; ${allEncoded}; ${otherCase}`, secret),
    `[REDACTED]; [REDACTED]; [REDACTED]; ${otherCase}`,
  );
});

test('provider redaction covers mixed UTF-8 percent escapes and literal URL-safe characters', () => {
  const secret = 'key-\u00e9-\ud83d\ude00';
  const encoded = '%6Bey-%c3%A9-%F0%9f%98%80';
  assert.equal(decodeURIComponent(encoded), secret);
  assert.equal(redactProviderError(`key=${encoded}`, secret), 'key=[REDACTED]');
});

test('provider redaction covers partially escaped URI delimiters without changing literal key case', () => {
  const secret = 'offline/key+more=done';
  const query = 'offline/key%2Bmore=done';
  const uri = 'offline%2fkey+more%3Ddone';
  const otherCase = 'Offline/key%2Bmore=done';
  assert.equal(new URLSearchParams(`key=${query}`).get('key'), secret);
  assert.equal(decodeURIComponent(uri), secret);
  assert.equal(
    redactProviderError(`${query}; ${uri}; ${otherCase}`, secret),
    `[REDACTED]; [REDACTED]; ${otherCase}`,
  );
});

test('provider redaction covers partially decoded Unicode, whitespace and percent signs', () => {
  const secret = 'Offline-\u00e9-\ud83d\ude00 %/key';
  const unicodeLiteral = 'Offline-\u00e9-\ud83d\ude00%20%25%2Fkey';
  const partiallyDecoded = 'Offline-%c3%A9-\ud83d\ude00 %%2fkey';
  const form = 'Offline-\u00e9-%F0%9f%98%80+%25/key';
  const otherCase = 'offline-\u00e9-\ud83d\ude00%20%25%2Fkey';
  assert.equal(decodeURIComponent(unicodeLiteral), secret);
  assert.equal(new URLSearchParams(`key=${form}`).get('key'), secret);
  assert.equal(
    redactProviderError(`${unicodeLiteral}; ${partiallyDecoded}; ${form}; ${secret}; ${otherCase}`, secret),
    `[REDACTED]; [REDACTED]; [REDACTED]; [REDACTED]; ${otherCase}`,
  );
});

test('provider redaction masks partly decoded credential echoes at the HTTP error boundary', async (t) => {
  const secret = 'offline key/more=done';
  t.mock.method(globalThis, 'fetch', async () => new Response(
    'invalid key offline key%2Fmore%3Ddone', { status: 403 },
  ));
  await assert.rejects(openaiChat(secret, 'Question'), {
    message: 'OpenAI chat completion failed: 403 invalid key [REDACTED]',
  });
});

test('provider redaction handles mixed JSON and percent escapes without leaving encoded suffixes', () => {
  const secret = 'offline\\path/%';
  const mixed = 'offline\\u005Cpath%2f%25';
  const partial = 'offline\\path%2F%25';
  const otherCase = 'Offline\\u005Cpath%2f%25';
  assert.equal(
    redactProviderError(`${mixed}; ${partial}; ${otherCase}`, secret),
    `[REDACTED]; [REDACTED]; ${otherCase}`,
  );
});

test('provider redaction masks partially escaped credentials echoed in HTTP errors', async (t) => {
  const secret = 'offline/key+more=done';
  t.mock.method(globalThis, 'fetch', async () => new Response(
    'invalid key offline/key%2Bmore=done', { status: 403 },
  ));
  await assert.rejects(openaiChat(secret, 'Question'), {
    message: 'OpenAI chat completion failed: 403 invalid key [REDACTED]',
  });
});

test('provider redaction treats regex metacharacters in a key as literal characters', () => {
  const secret = 'a.[*+?^$(){}|\\]';
  assert.equal(redactProviderError(secret + '; ' + encodeURIComponent(secret), secret), '[REDACTED]; [REDACTED]');
  assert.equal(redactProviderError('unrelated diagnostics', secret), 'unrelated diagnostics');
});

test('provider redaction covers JSON-escaped credentials in raw error bodies', () => {
  const secret = 'offline-"quoted"\\path/+/';
  const json = JSON.stringify({ error: `invalid credential ${secret}` });
  const slashEscaped = json.replace(/\//g, '\\/');
  assert.equal(redactProviderError(json, secret), '{"error":"invalid credential [REDACTED]"}');
  assert.equal(redactProviderError(slashEscaped, secret), '{"error":"invalid credential [REDACTED]"}');
  assert.equal(redactProviderError(json.replace('/', '\\/'), secret), '{"error":"invalid credential [REDACTED]"}');
  assert.equal(redactProviderError('key=offline\\/key', 'offline/key'), 'key=[REDACTED]');
});

test('provider redaction covers mixed JSON Unicode escapes without relaxing key case', () => {
  const secret = 'offline<A>&/Key';
  const encoded = 'offline\\u003cA\\u003E\\u0026\\/Key';
  const otherCase = 'offline\\u003ca\\u003E\\u0026\\/Key';
  const allEscaped = Array.from(secret, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
  assert.equal(
    redactProviderError(`${encoded}; ${allEscaped}; ${otherCase}; ${encodeURIComponent(secret)}; ${secret}`, secret),
    `[REDACTED]; [REDACTED]; ${otherCase}; [REDACTED]; [REDACTED]`,
  );
});

test('provider redaction handles escaped Unicode characters and surrogate pairs', () => {
  const secret = 'offline-\u00e9-\ud83d\ude00-\u0001';
  const encoded = 'offline-\\u00E9-\\uD83d\\uDE00-\\u0001';
  assert.equal(redactProviderError(`${encoded}; ${JSON.stringify(secret)}`, secret), '[REDACTED]; "[REDACTED]"');
});

test('provider redaction consumes Unicode escapes before an overlapping literal backslash key', () => {
  const secret = 'a\\u';
  assert.equal(redactProviderError('a\\u005cu; a\\\\u; a\\u; a%5Cu', secret), '[REDACTED]; [REDACTED]; [REDACTED]; [REDACTED]');
});

test('upstream JSON Unicode escapes cannot expose header credentials', async (t) => {
  const secret = 'offline<A>&/Key';
  const body = '{"error":"invalid credential offline\\u003cA\\u003E\\u0026\\/Key"}';
  assert.equal(JSON.parse(body).error, `invalid credential ${secret}`);
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { status: 403 }));
  await assert.rejects(openaiChat(secret, 'Question'), {
    message: 'OpenAI chat completion failed: 403 {"error":"invalid credential [REDACTED]"}',
  });
});

test('upstream JSON error responses cannot expose JSON-escaped header credentials', async (t) => {
  const secret = 'offline-"quoted"\\path/+/';
  t.mock.method(globalThis, 'fetch', async () => new Response(
    JSON.stringify({ error: `invalid credential ${secret}` }), { status: 403 },
  ));
  await assert.rejects(openaiChat(secret, 'Question'), {
    message: 'OpenAI chat completion failed: 403 {"error":"invalid credential [REDACTED]"}',
  });
});

for (const provider of [
  { name: 'OpenAI chat completion', complete: (secret: string) => openaiChat(secret, 'Question') },
  { name: 'Gemini completion', complete: (secret: string) => geminiChat(secret, 'Question', 'System') },
  { name: 'Perplexity Agent API', complete: (secret: string) => perplexityChat(secret, 'Question', 'System') },
  { name: 'xAI Responses API', complete: (secret: string) => xaiChat(secret, 'Question', 'System') },
]) {
  test(`${provider.name} keeps interrupted HTTP error streams private`, async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response(new ReadableStream({
        start(controller) {
          controller.error(new Error(`private stream detail ${key} ${encodedKey}`, {
            cause: new Error(formEncodedKey),
          }));
        },
      }), { status: 503 });
      await assert.rejects(provider.complete(key), (error: unknown) => {
        assert.ok(error instanceof Error);
        assertNoSecret(error.message);
        assert.equal(error.message, `${provider.name} failed: 503 (unable to read error response)`);
        assert.equal(error.cause, undefined);
        return true;
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}

test('live header-auth adapters never expose malformed JSON response bodies in parser errors', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const provider of [...providers, {
      name: 'Gemini', complete: (secret: string) => geminiChat(secret, 'Question', 'System'),
    }]) {
      for (const body of [key, encodedKey, formEncodedKey, '{"unfinished":', '']) {
        globalThis.fetch = async () => new Response(body, { status: 200 });
        await assert.rejects(provider.complete(key), (error: unknown) => {
          assert.ok(error instanceof Error);
          assertNoSecret(error.message);
          assert.equal(error.message, `${provider.name} invalid JSON response`);
          return true;
        }, provider.name);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('live header-auth adapters redact upstream key echoes without hiding HTTP status', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const provider of providers) {
      globalThis.fetch = async () => new Response(
        `provider ${provider.name}: raw ${key}; encoded ${encodedKey}; form ${formEncodedKey}; lower ${lowerEscapeKey}; noncanonical ${noncanonicalKey}`,
        { status: 403 },
      );
      await assert.rejects(provider.complete(key), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /403/);
        assertNoSecret(error.message);
        assert.match(error.message, /\[REDACTED\]/);
        return true;
      }, provider.name);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Perplexity redacts credential echoes in unsuccessful response statuses', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const status of [key, encodedKey, formEncodedKey, [key], { toString: key }]) {
      globalThis.fetch = async () => new Response(JSON.stringify({
        status, error: 'provider failed', output: [],
      }), { status: 200 });
      await assert.rejects(perplexityChat(key, 'Question', 'System'), (error: unknown) => {
        assert.ok(error instanceof Error);
        assertNoSecret(error.message);
        assert.equal(error.message, `Perplexity Agent API status ${
          typeof status === 'string' ? '[REDACTED]' : 'unknown'
        }: provider failed`);
        return true;
      });
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('live adapters sanitize network failures before persisting prompt errors or logging', async () => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  try {
    for (const provider of providers) {
      const diagnostics: string[] = [];
      let saved: EnginePromptResult[] = [];
      globalThis.fetch = async () => { throw new Error(`offline fetch failed: ${key} ${encodedKey} ${lowerEscapeKey} ${noncanonicalKey}`); };
      console.error = (...args: unknown[]) => { diagnostics.push(JSON.stringify(args)); };
      const db = {
        persistEngineRun: async (
          _runId: string, _engine: string, _model: string, _ttl: number,
          results: EnginePromptResult[],
        ) => { saved = results; },
      } as unknown as Db;
      await provider.run(db);
      assert.equal(saved.length, 1, provider.name);
      assert.equal(saved[0]?.status, 'failed', provider.name);
      assertNoSecret(saved[0]?.error_message ?? '');
      assert.match(saved[0]?.error_message ?? '', /\[REDACTED\]/);
      for (const diagnostic of diagnostics) assertNoSecret(diagnostic);
    }
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});

test('provider-key echoes in persistence failures are not written to run diagnostics', async () => {
  const originalError = console.error;
  try {
    for (const provider of diagnosticProviders) {
      let failure: { error?: string; status?: string } | undefined;
      const diagnostics: string[] = [];
      console.error = (...args: unknown[]) => { diagnostics.push(JSON.stringify(args)); };
      const db = {
        persistEngineRun: async () => { throw new Error(`db unavailable while storing ${key}`); },
        updateRun: async (_id: string, fields: { error?: string; status?: string }) => {
          failure = fields;
        },
      } as unknown as Db;
      await provider.persist(db);
      assert.equal(failure?.status, 'failed', provider.name);
      assertNoSecret(failure?.error ?? '');
      assert.match(failure?.error ?? '', /\[REDACTED\]/);
      for (const diagnostic of diagnostics) assertNoSecret(diagnostic);
    }
  } finally {
    console.error = originalError;
  }
});

test('live adapters persist failed prompts even when provider rejection details cannot be read', async () => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const unreadableErrors = [
    Object.create(null),
    { toString() { throw new Error(key); } },
    Object.defineProperty(new Error(), 'message', { get() { throw new Error(key); } }),
  ];
  try {
    for (const provider of diagnosticProviders) {
      for (const rejection of unreadableErrors) {
        const diagnostics: string[] = [];
        let saved: EnginePromptResult[] = [];
        globalThis.fetch = async () => { throw rejection; };
        console.error = (...args: unknown[]) => { diagnostics.push(JSON.stringify(args)); };
        const db = {
          persistEngineRun: async (
            _runId: string, _engine: string, _model: string, _ttl: number,
            results: EnginePromptResult[],
          ) => { saved = results; },
        } as unknown as Db;
        await provider.run(db);
        assert.equal(saved.length, 1, provider.name);
        assert.equal(saved[0]?.status, 'failed', provider.name);
        assert.equal(saved[0]?.error_message, 'Provider error details unavailable', provider.name);
        for (const diagnostic of diagnostics) assertNoSecret(diagnostic);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});

test('live adapters mark runs failed even when persistence rejection details cannot be read', async () => {
  const originalError = console.error;
  try {
    for (const provider of diagnosticProviders) {
      let failure: { error?: string; status?: string } | undefined;
      const diagnostics: string[] = [];
      console.error = (...args: unknown[]) => { diagnostics.push(JSON.stringify(args)); };
      const db = {
        persistEngineRun: async () => {
          throw Object.defineProperty(new Error(), 'message', { get() { throw new Error(key); } });
        },
        updateRun: async (_id: string, fields: { error?: string; status?: string }) => {
          failure = fields;
        },
      } as unknown as Db;
      await provider.persist(db);
      assert.equal(failure?.status, 'failed', provider.name);
      assert.equal(failure?.error, 'Provider error details unavailable', provider.name);
      for (const diagnostic of diagnostics) assertNoSecret(diagnostic);
    }
  } finally {
    console.error = originalError;
  }
});
