import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assessCaptureAge } from '../../src/core/demo-report.js';

test('capture age gate is inclusive, fails closed for missing and future timestamps and checks every engine', () => {
  const now = Date.parse('2026-01-02T00:00:00.000Z');
  const timestamp = (age: number) => new Date(now - age).toISOString();
  const result = assessCaptureAge([
    { engine: 'chatgpt', usable_prompts: 3, refreshed_at: timestamp(3_600_000) },
    { engine: 'claude', usable_prompts: 3, refreshed_at: timestamp(3_600_001) },
    { engine: 'gemini', usable_prompts: 3, refreshed_at: timestamp(-1) },
    { engine: 'grok', usable_prompts: 0, refreshed_at: timestamp(0) },
    { engine: 'perplexity', usable_prompts: 1, refreshed_at: null },
    { engine: 'ai_overviews', usable_prompts: 1, refreshed_at: 'invalid' },
  ], 1, now);
  assert.equal(result.checked_at, timestamp(0));
  assert.equal(result.max_age_hours, 1);
  assert.equal(result.all_within_limit, false);
  assert.deepEqual(result.per_engine.map(row => [row.status, row.latest_capture_age_ms]), [
    ['within_limit', 3_600_000], ['too_old', 3_600_001], ['future_timestamp', null],
    ['unavailable', null], ['unavailable', null], ['unavailable', null],
  ]);
  assert.equal(assessCaptureAge([{ engine: 'chatgpt', usable_prompts: 1, refreshed_at: timestamp(0) }], 1, now).all_within_limit, true);
  assert.equal(assessCaptureAge([], 1, now).all_within_limit, false);
});
