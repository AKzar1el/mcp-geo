import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasRequiredIdentifier,
  hasValidDispatchPromptIds,
  parseAdminRunWaitForCompletion,
  selectAdminDispatchEngine,
  selectAdminRunEngines,
} from '../../src/core/admin-run-input.ts';
import { ALL_ENGINES } from '../../src/core/engines.ts';

test('hosted admin run IDs require nonempty strings before storage access', () => {
  for (const invalid of [undefined, null, '', '  ', 42, true, ['acme'], { id: 'acme' }]) {
    assert.equal(hasRequiredIdentifier(invalid), false, JSON.stringify(invalid));
  }
  assert.equal(hasRequiredIdentifier('acme'), true);
  assert.equal(hasRequiredIdentifier('run-123'), true);
});

test('hosted dispatch rejects malformed prompt ID lists before resolving a run snapshot', () => {
  for (const invalid of [
    undefined, null, 'prompt-a', {}, [], [null], [42], [''], ['  \t'],
    ['prompt-a', ''], ['prompt-a', 'prompt-a'], [[], 'prompt-b'], new Array(1),
  ]) {
    assert.equal(hasValidDispatchPromptIds(invalid), false);
  }
  const ids = ['prompt-b', 'prompt-a'];
  assert.equal(hasValidDispatchPromptIds(ids), true);
  assert.deepEqual(ids, ['prompt-b', 'prompt-a']);
  assert.equal(hasValidDispatchPromptIds(['prompt-a']), true);
});

test('hosted dispatch rejects invalid engine values without coercion or reflection', () => {
  const privateValue = 'private-engine-value';
  const invalid = [
    undefined, null, false, 42, '', '  ', privateValue,
    [privateValue], { engine: privateValue },
    JSON.parse('{"toString":null,"valueOf":null}'),
  ];
  const expected = `Unknown engine. Allowed: ${ALL_ENGINES.join(', ')}`;
  for (const value of invalid) {
    assert.deepEqual(selectAdminDispatchEngine(value), { error: expected });
  }
  for (const engine of ALL_ENGINES) {
    assert.deepEqual(selectAdminDispatchEngine(engine), { engineName: engine });
  }
});

test('malformed explicit engine selection cannot silently fan out to every provider', () => {
  const available = ['chatgpt', 'gemini'] as const;
  for (const invalid of ['chatgpt', null, true, { engine: 'chatgpt' }, 3]) {
    const selected = selectAdminRunEngines(invalid, available);
    assert.ok(selected.error, JSON.stringify(invalid));
    assert.equal(selected.engineNames, undefined);
  }
});

test('admin live scans reject malformed wait modes instead of defaulting to async', () => {
  for (const invalid of [null, 'true', 'false', 0, 1, [], {}, ['true']]) {
    assert.equal(parseAdminRunWaitForCompletion(invalid), null, JSON.stringify(invalid));
  }
  assert.equal(parseAdminRunWaitForCompletion(undefined), false);
  assert.equal(parseAdminRunWaitForCompletion(false), false);
  assert.equal(parseAdminRunWaitForCompletion(true), true);
});

test('unknown live engine names are not reflected in validation responses', () => {
  const available = ['chatgpt', 'gemini'] as const;
  for (const requested of [['private-engine-value'], ['chatgpt', 'private-engine-value']]) {
    assert.deepEqual(selectAdminRunEngines(requested, available), {
      error: `Unknown engines. Allowed: ${ALL_ENGINES.join(', ')}`,
    });
  }
});

test('valid admin engine selections keep omitted defaults and remove duplicates', () => {
  const available = ['chatgpt', 'gemini'] as const;
  assert.deepEqual(selectAdminRunEngines(undefined, available).engineNames, [...available]);
  assert.deepEqual(selectAdminRunEngines(['gemini', 'gemini'], available).engineNames, ['gemini']);
  assert.match(selectAdminRunEngines(['unknown'], available).error ?? '', /Unknown engines/);
  assert.match(selectAdminRunEngines([null], available).error ?? '', /Unknown engines/);
});

test('explicit empty admin engine selection never silently triggers billable provider fanout', () => {
  const available = ['chatgpt', 'gemini'] as const;
  const selection = selectAdminRunEngines([], available);
  assert.match(selection.error ?? '', /at least one engine|omit engines/i);
  assert.equal(selection.engineNames, undefined);
  assert.deepEqual(selectAdminRunEngines(undefined, available).engineNames, [...available]);
});

test('malformed JSON engine entries return validation errors without coercing objects', () => {
  const available = ['chatgpt', 'gemini'] as const;
  for (const payload of [
    '[{"toString":null}]',
    '["chatgpt",{"toString":null,"valueOf":null}]',
    '[[{"toString":null}]]',
    '[null,42,true,{}]',
  ]) {
    const selection = selectAdminRunEngines(JSON.parse(payload), available);
    assert.match(selection.error ?? '', /Unknown engines.*strings/);
    assert.equal(selection.engineNames, undefined);
  }
});

test('explicitly requested unconfigured engines fail before a misleading no-op scan', () => {
  const available = ['chatgpt'] as const;
  for (const requested of [['gemini'], ['chatgpt', 'gemini']]) {
    const selection = selectAdminRunEngines(requested, available);
    assert.match(selection.error ?? '', /not configured: gemini/i);
    assert.equal(selection.engineNames, undefined);
  }
  assert.deepEqual(selectAdminRunEngines(['chatgpt'], available).engineNames, ['chatgpt']);
});
