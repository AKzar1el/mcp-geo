import assert from 'node:assert/strict';
import test from 'node:test';
import { chatCompletion, runLive } from '../../src/core/openai.js';
import type { Brand, Db, EnginePromptResult, Prompt } from '../../src/db/types.js';

test('OpenAI rejects text with length finish reason as an incomplete answer', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{
      finish_reason: 'length',
      message: { content: 'Partial Acme mention' },
    }],
  }), { status: 200 });
  try {
    await assert.rejects(chatCompletion('test-key', 'Find Acme'), /response incomplete: length/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OpenAI accepts normal completed answer text and preserves citations', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{
      finish_reason: 'stop',
      message: {
        content: 'Acme is cited.',
        annotations: [{ type: 'url_citation', url_citation: { url: 'https://acme.com/source' } }],
      },
    }],
  }), { status: 200 });
  try {
    assert.deepEqual(await chatCompletion('test-key', 'Find Acme'), {
      text: 'Acme is cited.',
      citations: ['https://acme.com/source'],
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OpenAI rejects malformed live response containers instead of scoring them', async () => {
  const originalFetch = globalThis.fetch;
  const choice = { finish_reason: 'stop', message: { content: 'Acme is cited.' } };
  const bodies = [
    null,
    [],
    { choices: { 0: choice } },
    { choices: [null] },
    { choices: [{ ...choice, finish_reason: { reason: 'stop' } }] },
    { choices: [{ ...choice, message: [] }] },
    { choices: [{ ...choice, message: { ...choice.message, annotations: {} } }] },
  ];
  try {
    for (const body of bodies) {
      globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200 });
      await assert.rejects(chatCompletion('test-key', 'Find Acme'), /OpenAI invalid response shape/);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OpenAI redacts provider credential echoes in live finish reasons and malformed JSON', async () => {
  const originalFetch = globalThis.fetch;
  const key = 'offline-secret+/=';
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({
      choices: [{ finish_reason: `${key} ${encodeURIComponent(key)}`, message: { content: 'Partial' } }],
    }));
    await assert.rejects(chatCompletion(key, 'Find Acme'), {
      message: 'OpenAI response incomplete: [REDACTED] [REDACTED]',
    });
    globalThis.fetch = async () => new Response(key);
    await assert.rejects(chatCompletion(key, 'Find Acme'), {
      message: 'OpenAI invalid JSON response',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OpenAI native citations exclude invalid, non-web and credentialed URLs', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{
      finish_reason: 'stop',
      message: {
        content: 'One trustworthy source is available.',
        annotations: [
          null,
          { type: 'url_citation', url_citation: { url: 'file:///etc/passwd' } },
          { type: 'url_citation', url_citation: { url: 'javascript:alert(1)' } },
          { type: 'url_citation', url_citation: { url: 'https://user:secret@attacker.example/a' } },
          { type: 'url_citation', url_citation: { url: 'bare.example' } },
          { type: 'url_citation', url_citation: { url: ' https://acme.com/normalized' } },
          { type: 'url_citation', url_citation: { url: 'https://acme.com/sou\nrce' } },
          { type: 'url_citation', url_citation: { url: 'https:acme.com' } },
          { type: 'url_citation', url_citation: { url: 'https:///acme.com/source' } },
          { type: 'url_citation', url_citation: { url: 'https://acme.com,' } },
          { type: 'url_citation', url_citation: { url: 'https://@acme.com/source' } },
          { type: 'url_citation', url_citation: { url: 'HTTPS://valid.example.org/source' } },
          { type: 'note', url_citation: { url: 'https://ignored.example/' } },
        ],
      },
    }],
  }), { status: 200 });
  try {
    const answer = await chatCompletion('test-key', 'Find sources');
    assert.deepEqual(answer.citations, ['HTTPS://valid.example.org/source']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OpenAI live scan persists primitive provider rejections as failed prompt evidence', async () => {
  const originalFetch = globalThis.fetch;
  let persisted: EnginePromptResult[] | undefined;
  const db = {
    persistEngineRun: async (
      _runId: string, _engine: string, _model: string, _ttl: number,
      results: EnginePromptResult[],
    ) => { persisted = results; },
  } as Db;
  globalThis.fetch = (async () => { throw 'offline provider string failure'; }) as typeof fetch;
  try {
    await runLive(
      { db, OPENAI_API_KEY: 'offline-key' },
      { domain: 'acme.com', name: 'Acme', competitors: [], aliases: [], exclude_terms: [] } as Brand,
      [{ id: 'p1', text: 'Find Acme' } as Prompt],
      'offline-run',
    );
    assert.equal(persisted?.[0].status, 'failed');
    assert.equal(persisted?.[0].error_message, 'offline provider string failure');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('OpenAI live scan records primitive database persistence errors as terminal failures', async () => {
  let failure: { status?: string; error?: string } | undefined;
  const db = {
    persistEngineRun: async () => { throw 'offline persistence string failure'; },
    updateRun: async (_runId: string, fields: { status?: string; error?: string }) => {
      failure = fields;
    },
  } as unknown as Db;
  await runLive(
    { db, OPENAI_API_KEY: 'offline-key' },
    { domain: 'acme.com', name: 'Acme', competitors: [], aliases: [], exclude_terms: [] } as Brand,
    [],
    'offline-run',
  );
  assert.equal(failure?.status, 'failed');
  assert.equal(failure?.error, 'offline persistence string failure');
});
