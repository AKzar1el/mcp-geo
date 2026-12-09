import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyExactPromptSet, normalizeExactPrompts } from '../../src/core/prompt-set.ts';
import type { Db, NewPromptInput, Prompt } from '../../src/db/types.ts';

function activePrompt(text: string, index: number): Prompt {
  return {
    id: `prompt-${index}`,
    brand_id: 'acme',
    text,
    intent_stage: null,
    shape: null,
    active: 1,
    created_at: index,
  };
}

test('normalizeExactPrompts normalizes whitespace and rejects case-insensitive duplicates', () => {
  assert.deepEqual(normalizeExactPrompts(['  Best   tool? ', 'Acme vs Asana?']), [
    'Best tool?',
    'Acme vs Asana?',
  ]);
  assert.throws(
    () => normalizeExactPrompts(['Best tool?', '  BEST   TOOL?  ']),
    /must be unique/,
  );
});

test('normalizeExactPrompts treats canonically equivalent Unicode questions as duplicates', () => {
  assert.throws(
    () => normalizeExactPrompts([
      'Best caf\u00e9 services?',
      ' Best cafe\u0301 services? ',
    ]),
    /must be unique/,
  );
  assert.deepEqual(normalizeExactPrompts([' Best cafe\u0301 services? ']), [
    'Best caf\u00e9 services?',
  ]);
});

test('normalizeExactPrompts enforces the length limit after NFC expansion', () => {
  for (const character of ['\u0958', '\u0344']) {
    const boundary = character.repeat(250);
    assert.equal(boundary.normalize('NFC').length, 500);
    const normalized = normalizeExactPrompts([boundary]);
    assert.deepEqual(normalizeExactPrompts(normalized), normalized);
    const oversized = character.repeat(251);
    assert.equal(oversized.normalize('NFC').length, 502);
    assert.throws(() => normalizeExactPrompts([oversized]), /at most 500 characters/);
  }
  assert.deepEqual(normalizeExactPrompts(['a'.repeat(500)]), ['a'.repeat(500)]);
  assert.throws(() => normalizeExactPrompts([' '.repeat(501) + 'a']), /at most 500 characters/);
});

test('applyExactPromptSet rejects NFC expansion before accessing storage', async () => {
  let reads = 0;
  let writes = 0;
  const db = {
    getActivePrompts: async () => { reads++; return []; },
    replacePrompts: async () => { writes++; return 0; },
  } satisfies Pick<Db, 'getActivePrompts' | 'replacePrompts'>;
  await assert.rejects(applyExactPromptSet(db, 'acme', ['Valid?', '\u0958'.repeat(251)], null), /at most 500 characters/);
  assert.equal(reads, 0);
  assert.equal(writes, 0);
});

test('applyExactPromptSet is a no-op when the active set already matches', async () => {
  let replaceCalls = 0;
  const db = {
    getActivePrompts: async () => [
      activePrompt('Best tool?', 1),
      activePrompt('Acme vs Asana?', 2),
    ],
    replacePrompts: async () => {
      replaceCalls += 1;
      return 0;
    },
  } as Pick<Db, 'getActivePrompts' | 'replacePrompts'>;

  const result = await applyExactPromptSet(db, 'acme', [
    'Best tool?',
    'Acme vs Asana?',
  ], null);
  assert.equal(result.changed, false);
  assert.equal(result.prompts_inserted, 0);
  assert.equal(replaceCalls, 0);
});

test('applyExactPromptSet preserves existing prompts with canonically equivalent Unicode', async () => {
  let replaceCalls = 0;
  const db = {
    getActivePrompts: async () => [activePrompt('Best cafe\u0301 services?', 1)],
    replacePrompts: async () => {
      replaceCalls++;
      return 0;
    },
  } as Pick<Db, 'getActivePrompts' | 'replacePrompts'>;
  const result = await applyExactPromptSet(db, 'acme', ['Best caf\u00e9 services?'], null);
  assert.equal(result.changed, false);
  assert.equal(replaceCalls, 0);
});

test('applyExactPromptSet replaces the active set with normalized exact prompts', async () => {
  let saved: NewPromptInput[] | null = null;
  const db = {
    getActivePrompts: async () => [activePrompt('Old prompt', 1)],
    replacePrompts: async (_brandId: string, prompts: NewPromptInput[]) => {
      saved = prompts;
      return prompts.length;
    },
  } as Pick<Db, 'getActivePrompts' | 'replacePrompts'>;

  const result = await applyExactPromptSet(db, 'acme', [
    ' Best   tool? ',
    'Acme vs Asana?',
  ], null);
  assert.equal(result.changed, true);
  assert.equal(result.prompts_inserted, 2);
  assert.deepEqual(saved, [
    { text: 'Best tool?', intent_stage: null, shape: null },
    { text: 'Acme vs Asana?', intent_stage: null, shape: null },
  ]);
});
