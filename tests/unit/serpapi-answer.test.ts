import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  flattenSerpApiAnswer,
  flattenSerpApiReferences,
  MAX_SERPAPI_ANSWER_TEXT_LENGTH,
  type SerpApiAnswerBlock,
} from '../../src/core/serpapi-answer.js';

test('SerpAPI citation evidence excludes credential-bearing and non-web reference links', () => {
  const links = flattenSerpApiReferences([
    { link: 'https://example.com/source' },
    { link: 'http://www.example.org/story' },
    { link: 'https://user:password@example.com/private' },
    { link: 'https://example.com@other.example/impersonation' },
    { link: 'javascript:alert(1)' },
    { link: 'example.com/path' },
    { link: 'http://localhost/internal' },
    { link: 'http://127.0.0.1/admin' },
    { link: 'http://0x7f000001/admin' },
    { link: 'http://[::1]/admin' },
    { link: 'https://bad..example/invalid-host' },
    { link: ' https://example.net/padded' },
    { link: 'https://example.net/path\n' },
    { link: 'https://example.net/pa\tth' },
    { link: 'https:example.net/path' },
    { link: 'https:///example.net/path' },
    { link: 'https://example.net\\path' },
    { link: 'https://@example.net/path' },
    { link: 'https://example.net/raw space' },
    { link: 'https://example.net/another' },
  ]);
  assert.deepEqual(links, [
    'https://example.com/source',
    'http://www.example.org/story',
    'https://example.net/another',
  ]);
});

test('SerpAPI expandable sections preserve visible subtitles and nested answer text', () => {
  assert.equal(flattenSerpApiAnswer([{
    type: 'expandable',
    title: 'Recommended analytics tools',
    subtitle: 'Acme Analytics and Beta Insights',
    text_blocks: [
      { type: 'paragraph', snippet: 'Compare capabilities before choosing a tool.' },
      { type: 'list', list: [{ snippet: 'Check citation evidence first' }] },
    ],
  }]), [
    'Recommended analytics tools',
    'Acme Analytics and Beta Insights',
    'Compare capabilities before choosing a tool.',
    '- Check citation evidence first',
  ].join('\n\n'));

  assert.equal(flattenSerpApiAnswer([{
    type: 'paragraph', snippet: 'Visible prose', subtitle: 'Non-expandable metadata',
  }]), 'Visible prose');
  assert.throws(() => flattenSerpApiAnswer([{
    type: 'expandable', subtitle: 'x'.repeat(MAX_SERPAPI_ANSWER_TEXT_LENGTH + 1),
  }]), /structured-text size limit/);
});

test('SerpAPI table parsing ignores non-string metadata and keeps visible cells', () => {
  assert.equal(flattenSerpApiAnswer([{
    type: 'table',
    table: [
      ['Product', 'Benefit'],
      ['Acme', { snippet: 'Not visible table text' }, 'Cited only if listed as a source'],
      [' ', null, ''],
    ],
  }]), 'Product | Benefit\n\nAcme | Cited only if listed as a source');
});

test('SerpAPI detailed-only table preserves visible snippets without promoting citation metadata', () => {
  assert.equal(flattenSerpApiAnswer([{
    type: 'table',
    detailed: [
      [{ snippet: 'Product', link: 'https://metadata.example' }, { snippet: 'AI evidence' }],
      [{ snippet: 'Acme' }, { snippet: 'Cited sources', reference_indexes: [4] }],
      [{ snippet: ' ' }, { link: 'https://not-answer.example' }],
    ],
  }]), 'Product | AI evidence\n\nAcme | Cited sources');
});

test('SerpAPI detailed table is a fallback rather than duplicate of visible table text', () => {
  assert.equal(flattenSerpApiAnswer([{
    type: 'table',
    table: [['Product', 'AI evidence']],
    detailed: [[{ snippet: 'Product' }, { snippet: 'AI evidence' }]],
  }]), 'Product | AI evidence');
});

test('SerpAPI detailed table enforces existing row and rendered size budgets', () => {
  assert.throws(() => flattenSerpApiAnswer([{
    type: 'table', detailed: Array.from({ length: 2049 }, () => []),
  }]), /structured-text nesting limit/);
  assert.throws(() => flattenSerpApiAnswer([{
    type: 'table', detailed: [[{ snippet: 'x'.repeat(250_001) }]],
  }]), /structured-text size limit/);
});

test('SerpAPI table parsing preserves existing text and block-count safety limits', () => {
  assert.throws(() => flattenSerpApiAnswer([{
    type: 'table', table: [['a'.repeat(250_001)]],
  }]), /structured-text size limit/);
  assert.throws(() => flattenSerpApiAnswer([{
    type: 'table', table: [Array.from({ length: 2049 }, () => '')],
  }]), /structured-text nesting limit/);
});

test('SerpAPI answer size limit accounts for rendered block separators', () => {
  const withinLimit = flattenSerpApiAnswer(
    Array.from({ length: 2048 }, () => ({ text: 'x'.repeat(120) })),
  );
  assert.ok(withinLimit.length <= MAX_SERPAPI_ANSWER_TEXT_LENGTH);

  // Individual snippets fit, but the final double-newline separators push this over the cap.
  assert.throws(() => flattenSerpApiAnswer(
    Array.from({ length: 2048 }, () => ({ text: 'x'.repeat(121) })),
  ), /structured-text size limit/);
});

test('SerpAPI table limit counts rows even when they contain no visible cells', () => {
  assert.throws(() => flattenSerpApiAnswer([{
    type: 'table', table: Array.from({ length: 2049 }, () => []),
  }]), /structured-text nesting limit/);
  assert.throws(() => flattenSerpApiAnswer([{
    type: 'table', table: Array.from({ length: 2049 }, () => null),
  }]), /structured-text nesting limit/);
});

test('SerpAPI comparison blocks preserve product labels and visible feature values', () => {
  assert.equal(flattenSerpApiAnswer([{
    type: 'comparison',
    product_labels: ['Acme Analytics', 'Beta Insights'],
    comparison: [
      { feature: 'Audit evidence', values: ['Cited sources', 'Summary only'] },
      { feature: 'Setup', values: ['Self-service', { snippet: 'Metadata is not a value' }] },
    ],
  }]), 'Acme Analytics | Beta Insights\n\nAudit evidence | Cited sources | Summary only\n\nSetup | Self-service');
});

test('SerpAPI comparison blocks enforce existing text and block-count limits', () => {
  assert.throws(() => flattenSerpApiAnswer([{
    type: 'comparison', comparison: [{ feature: 'Size', values: ['x'.repeat(250_001)] }],
  }]), /structured-text size limit/);
  assert.throws(() => flattenSerpApiAnswer([{
    type: 'comparison', product_labels: Array.from({ length: 2049 }, () => ''),
  }]), /structured-text nesting limit/);
});

test('SerpAPI malformed answer entries count toward the traversal budget at every level', () => {
  const malformed = (length: number): SerpApiAnswerBlock[] =>
    Array.from({ length }, (_, i) => [null, false, 42, 'ignored'][i % 4]) as unknown as SerpApiAnswerBlock[];

  assert.equal(flattenSerpApiAnswer([...malformed(2047), { text: 'Visible' }]), 'Visible');
  assert.throws(() => flattenSerpApiAnswer(malformed(2049)), /structured-text nesting limit/);

  for (const field of ['text_blocks', 'list'] as const) {
    assert.equal(flattenSerpApiAnswer([{ text: 'Visible', [field]: malformed(2047) }]), 'Visible');
    assert.throws(() => flattenSerpApiAnswer([{ [field]: malformed(2048) }]), /structured-text nesting limit/);
  }
});
