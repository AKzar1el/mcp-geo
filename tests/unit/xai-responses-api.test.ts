import assert from 'node:assert/strict';
import test from 'node:test';

import { chatCompletion, MODEL, runLive } from '../../src/core/xai.js';

test('xAI uses Responses API with required web search and captures only answer-linked citations', async () => {
  const originalFetch = globalThis.fetch;
  const citedText = 'Acme is visible in this answer. [[1]](https://acme.example/source)';
  const citedStart = citedText.indexOf('[[1]]');
  let seenUrl = '';
  let seenInit: RequestInit | undefined;

  globalThis.fetch = async (input, init) => {
    seenUrl = String(input);
    seenInit = init;
    return new Response(
      JSON.stringify({
        status: 'completed',
        output: [
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: citedText,
                annotations: [
                  {
                    type: 'url_citation',
                    url: 'https://acme.example/source',
                    start_index: citedStart,
                    end_index: citedText.length,
                  },
                ],
              },
            ],
          },
        ],
        citations: [
          'https://example.com/source-a',
          { url: 'https://example.org/source-b' },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  try {
    const result = await chatCompletion(
      'test-key',
      'Where is Acme visible?',
      'Be concise.',
    );

    assert.equal(MODEL, 'grok-4.7');
    assert.equal(seenUrl, 'https://api.x.ai/v1/responses');
    assert.equal(seenInit?.method, 'POST');
    assert.equal(
      (seenInit?.headers as Record<string, string>).Authorization,
      'Bearer test-key',
    );
    assert.deepEqual(JSON.parse(String(seenInit?.body)), {
      model: 'grok-4.7',
      store: false,
      input: [
        { role: 'system', content: 'Be concise.' },
        { role: 'user', content: 'Where is Acme visible?' },
      ],
      tools: [{ type: 'web_search' }],
      tool_choice: 'required',
    });
    assert.deepEqual(result, {
      text: citedText,
      citations: ['https://acme.example/source'],
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('xAI surfaces non-2xx Responses API failures', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response('{"error":{"message":"bad key"}}', { status: 401 });

  try {
    await assert.rejects(
      () => chatCompletion('bad-key', 'Question', 'System'),
      /xAI Responses API failed: 401/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('xAI only returns valid web citation evidence from provider metadata', async () => {
  const originalFetch = globalThis.fetch;
  const citedText = 'The answer names Acme. [[1]](https://acme.example/article)';
  const citedStart = citedText.indexOf('[[1]]');
  globalThis.fetch = async () => new Response(JSON.stringify({
    status: 'completed',
    output: [{ type: 'message', content: [{
      type: 'output_text', text: citedText,
      annotations: [
        { url: 'ftp://acme.example/other' },
        { type: 'url_citation', url_citation: { url: 'https://acme.example/article' }, start_index: citedStart, end_index: citedText.length },
        { type: 'url_citation', url: 'https://acme.example/unpositioned-outside-text', start_index: 200, end_index: 210 },
        { url: 'https://example.org:bad/path' },
        { url_citation: { url: 'https://[::1]/internal' } },
        { url: 'https://acme.example../malformed-root' },
      ],
    }, {
      type: 'output_text',
      annotations: [{ type: 'url_citation', url: 'https://acme.example/no-answer-text', start_index: 0, end_index: 5 }],
    }] }],
    citations: [
      'acme.example',
      'javascript:alert(1)',
      'https://user:password@example.com/private',
      'http://localhost/internal',
      'https://127.0.0.1/secret',
      'https://example.org/source',
      { url: 'https://acme.example/article' },
    ],
  }), { status: 200 });
  try {
    const result = await chatCompletion('test-key', 'Question', 'System');
    assert.deepEqual(result.citations, ['https://acme.example/article']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('xAI rejects annotation URLs that the URL parser would silently normalize', async () => {
  const originalFetch = globalThis.fetch;
  const valid = 'https://acme.example/verified';
  const invalid = 'https://acme.example/normalized';
  const citedPart = (inlineUrl: string, metadataUrl: string) => {
    const text = `Evidence [[1]](${inlineUrl})`;
    return {
      type: 'output_text', text,
      annotations: [{
        type: 'url_citation', url: metadataUrl,
        start_index: text.indexOf('[[1]]'), end_index: text.length,
      }],
    };
  };
  globalThis.fetch = async () => new Response(JSON.stringify({
    status: 'completed',
    output: [{ type: 'message', content: [
      citedPart(valid, valid),
      citedPart(invalid, ` ${invalid}`),
      citedPart(invalid, `${invalid}\n`),
      citedPart(invalid, `\t${invalid}`),
      citedPart(invalid, invalid.replace('example', 'exam\nple')),
      citedPart(invalid, invalid.replace('https://', 'https:')),
      citedPart(invalid, invalid.replace('https://', 'https:///')),
      citedPart(invalid, invalid.replace('https://', 'https://@')),
      citedPart(invalid, invalid.replace('/normalized', '\\normalized')),
    ] }],
  }), { status: 200 });

  try {
    const result = await chatCompletion('offline-key', 'Question', 'System');
    assert.deepEqual(result.citations, [valid]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('xAI inline metadata cannot attribute a URL absent from its cited text span', async () => {
  const originalFetch = globalThis.fetch;
  const unrelated = 'Acme appears without any source link.';
  const otherUrl = 'https://other.example/article';
  const otherText = `The link is [[1]](${otherUrl})`;
  const otherStart = otherText.indexOf('[[1]]');
  const verifiedUrl = 'https://acme.example/verified';
  const verifiedText = `🔎 Sources: [[2]](${verifiedUrl})`;
  const verifiedStart = Array.from(verifiedText.slice(0, verifiedText.indexOf('[[2]]'))).length;
  const verifiedEnd = Array.from(verifiedText).length;
  globalThis.fetch = async () => new Response(JSON.stringify({
    status: 'completed',
    output: [{ type: 'message', content: [
      { type: 'output_text', text: unrelated, annotations: [
        { type: 'url_citation', url: 'https://acme.example/phantom', start_index: 0, end_index: 8 },
      ] },
      { type: 'output_text', text: otherText, annotations: [
        { type: 'url_citation', url: 'https://acme.example/misattributed', start_index: otherStart, end_index: otherText.length },
      ] },
      { type: 'output_text', text: verifiedText, annotations: [
        { type: 'url_citation', url: verifiedUrl, start_index: verifiedStart, end_index: verifiedEnd },
      ] },
    ] }],
    citations: ['https://acme.example/visited-only'],
  }), { status: 200 });
  try {
    const result = await chatCompletion('offline-key', 'Question', 'System');
    assert.deepEqual(result.citations, [verifiedUrl]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('xAI positioned annotations cannot credit links hidden across output text blocks', async () => {
  const originalFetch = globalThis.fetch;
  const source = (id: number, url: string) => {
    const text = `[[${id}]](${url})`;
    return { type: 'output_text', text, annotations: [{
      type: 'url_citation', url, start_index: 0, end_index: text.length,
    }] };
  };
  const visibleUrl = 'https://research.org/verified';
  const content = [
    { type: 'output_text', text: 'Acme is mentioned.\n```md\n' },
    source(1, 'https://acme.com/code'),
    { type: 'output_text', text: '\n```\n<span hidden>' },
    source(2, 'https://acme.com/hidden'),
    { type: 'output_text', text: '</span>\n`' },
    source(3, 'https://acme.com/inline-code'),
    { type: 'output_text', text: '`\n<!--' },
    source(4, 'https://acme.com/comment'),
    { type: 'output_text', text: '-->\nVisible source: ' },
    source(5, visibleUrl),
  ];
  globalThis.fetch = async () => new Response(JSON.stringify({
    status: 'completed', output: [{ type: 'message', content }],
  }), { status: 200 });
  const persisted: Array<{ brand_cited_with_link: number; cited_urls: string[]; engine_citations?: string[] }> = [];
  try {
    const result = await chatCompletion('offline-key', 'Question', 'System');
    assert.equal(result.text, content.map((part) => part.text).join(''));
    assert.deepEqual(result.citations, [visibleUrl]);
    await runLive({
      XAI_API_KEY: 'offline-key',
      db: { persistEngineRun: async (_runId, _engine, _model, _ttl, results) => {
        persisted.push(...results);
      } },
    } as Parameters<typeof runLive>[0], {
      domain: 'acme.com', name: 'Acme', competitors: [], aliases: [], exclude_terms: [],
    } as Parameters<typeof runLive>[1], [{ id: 'p1', text: 'Question' }] as Parameters<typeof runLive>[2], 'offline-run');
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].brand_cited_with_link, 0);
    assert.deepEqual(persisted[0].engine_citations, [visibleUrl]);
    assert.deepEqual(persisted[0].cited_urls, ['research.org']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('xAI search-encountered brand URLs do not inflate answer-linked brand evidence', async () => {
  const originalFetch = globalThis.fetch;
  const persisted: Array<{ brand_cited_with_link: number; cited_urls: string[]; engine_citations?: string[] }> = [];
  const env = {
    XAI_API_KEY: 'offline-key',
    db: {
      persistEngineRun: async (
        _runId: string, _engine: string, _model: string, _ttl: number,
        results: typeof persisted,
      ) => { persisted.push(...results); },
    },
  } as unknown as Parameters<typeof runLive>[0];
  const brand = {
    domain: 'acme.example', name: 'Acme', competitors: [], aliases: [], exclude_terms: [],
  } as Parameters<typeof runLive>[1];
  const prompts = [{ id: 'p1', text: 'What are the options?' }] as Parameters<typeof runLive>[2];
  globalThis.fetch = async () => new Response(JSON.stringify({
    status: 'completed',
    output: [{ type: 'message', content: [{
      type: 'output_text', text: 'Acme was mentioned, but no sources linked.',
      annotations: [{ type: 'url_citation', url: 'https://acme.example/encountered-unpositioned' }],
    }] }],
    citations: ['https://acme.example/visited-only'],
  }), { status: 200 });

  try {
    await runLive(env, brand, prompts, 'offline-run');
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].brand_cited_with_link, 0);
    assert.deepEqual(persisted[0].cited_urls, []);
    assert.deepEqual(persisted[0].engine_citations, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('xAI rejects responses without output text', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ status: 'completed', output: [], citations: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  try {
    await assert.rejects(
      () => chatCompletion('test-key', 'Question', 'System'),
      /xAI response missing output_text/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('xAI rejects malformed answer envelopes rather than scoring partial text', async () => {
  const originalFetch = globalThis.fetch;
  const valid = { type: 'message', content: [{ type: 'output_text', text: 'Acme is mentioned.' }] };
  const invalidItems = [
    { type: 'message', content: {} },
    { type: 'message', content: [{ type: 'output_text', text: 42 }] },
    null,
    {},
    { type: 'message', content: [null] },
    { type: 'message', content: [{ type: 'output_text', text: 'More', annotations: {} }] },
    { type: 'message', content: [{ type: 'output_text', text: 'More', annotations: [null] }] },
  ];
  try {
    for (const payload of [null, [], 'invalid', { status: 'completed' }]) {
      globalThis.fetch = async () => new Response(JSON.stringify(payload), { status: 200 });
      await assert.rejects(chatCompletion('offline-key', 'Question', 'System'), /xAI Responses API invalid response shape/);
    }
    for (const invalid of invalidItems) {
      globalThis.fetch = async () => new Response(JSON.stringify({
        status: 'completed', output: [valid, invalid],
      }), { status: 200 });
      await assert.rejects(chatCompletion('offline-key', 'Question', 'System'), /xAI Responses API invalid response shape/);
    }
    for (const output of [null, {}, 'invalid']) {
      globalThis.fetch = async () => new Response(JSON.stringify({ status: 'completed', output }), { status: 200 });
      await assert.rejects(chatCompletion('offline-key', 'Question', 'System'), /xAI Responses API invalid response shape/);
    }
    // Unknown, well-formed tool output must remain forward compatible.
    globalThis.fetch = async () => new Response(JSON.stringify({
      status: 'completed', output: [{ type: 'future_tool_output' }, valid],
    }), { status: 200 });
    assert.deepEqual(await chatCompletion('offline-key', 'Question', 'System'), {
      text: 'Acme is mentioned.', citations: [],
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('xAI rejects nonterminal Responses API status even when output text exists', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    status: 'incomplete',
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'Partial Acme mention' }] }],
  }), { status: 200 });
  try {
    await assert.rejects(chatCompletion('test-key', 'Question', 'System'), /response incomplete: incomplete/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
