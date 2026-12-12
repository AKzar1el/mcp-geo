import assert from 'node:assert/strict';
import test from 'node:test';
import { renderAuditComparison } from '../../src/core/audit-comparison.js';

function bundle(score = 50, refreshed_at = '2026-12-10T00:00:00.000Z') {
  return {
    synthetic: false,
    scope: { brand_id: 'private-brand-id', engines: ['chatgpt', 'claude'], active_prompts_only: true },
    prompt_roster: { brand_id: 'private-brand-id', prompts: [
      { id: 'secret-prompt-1', text: 'private question one' },
      { id: 'secret-prompt-2', text: 'private question two' },
    ], count: 2 },
    visibility: {
      brand: { id: 'private-brand-id', domain: 'brand.example' },
      prompt_set_scope: { selection: 'active_only', active_prompt_count: 2 },
      configuration_comparability: { brand_updated_at: '2026-12-01T00:00:00.000Z', historical_settings_warning: false },
      identity_attribution: { last_identity_change_at: null },
      per_engine: [{ engine: 'chatgpt', measurement_mode: 'search_requested', score, refreshed_at,
        coverage: { usable_prompts: 2, expected_prompts: 2, partial: false } }],
    },
  };
}

test('compares newer full, same-roster observations without leaking private evidence', () => {
  const prior = bundle();
  const next = bundle(100, '2026-12-11T00:00:00.000Z');
  next.prompt_roster.prompts.reverse();
  const result = renderAuditComparison(prior, next);
  assert.match(result, /\| chatgpt \| 50\/100 .*\| 100\/100 .*\| \+50 pp \| comparable stored samples \|/);
  assert.match(result, /\| claude \| unmeasured \| unmeasured \| n\/a \| no paired measurements \|/);
  assert.doesNotMatch(result, /private-brand-id|secret-prompt|private question/);
});

test('withholds deltas when scope, roster, settings, mode, coverage, or time cannot support comparison', () => {
  const prior = bundle();
  const later = () => bundle(100, '2026-12-11T00:00:00.000Z');
  const variants = [
    [ (next: ReturnType<typeof bundle>) => { next.prompt_roster.prompts[0].text = 'changed'; }, 'prompt roster changed or unavailable' ],
    [ (next: ReturnType<typeof bundle>) => { next.visibility.configuration_comparability.brand_updated_at = '2026-12-10T00:00:00.000Z'; }, 'settings or identity changed or stale' ],
    [ (next: ReturnType<typeof bundle>) => { next.visibility.identity_attribution.last_identity_change_at = '2026-12-10T00:00:00.000Z' as never; }, 'settings or identity changed or stale' ],
    [ (next: ReturnType<typeof bundle>) => { next.visibility.per_engine[0].measurement_mode = 'model_only'; }, 'request mode differs' ],
    [ (next: ReturnType<typeof bundle>) => { next.visibility.per_engine[0].coverage.usable_prompts = 1; next.visibility.per_engine[0].coverage.partial = true; }, 'incomplete prompt coverage' ],
    [ (next: ReturnType<typeof bundle>) => { next.visibility.per_engine[0].refreshed_at = '2026-12-10T00:00:00.000Z'; }, 'no newer observation' ],
    [ (next: ReturnType<typeof bundle>) => { next.scope.engines = ['claude']; next.visibility.per_engine = []; }, 'no paired measurements' ],
  ] as const;
  for (const [mutate, reason] of variants) {
    const next = later();
    mutate(next);
    const result = renderAuditComparison(prior, next);
    assert.ok(result.includes(reason), reason);
    assert.doesNotMatch(result, /\+50 pp/);
  }
  assert.match(renderAuditComparison(prior, { ...later(), prompt_roster: undefined }), /prompt roster changed or unavailable/);
});

test('rejects different brands, synthetic-real mixes, and malformed duplicate engine rows', () => {
  const prior = bundle();
  assert.throws(() => renderAuditComparison(prior, { ...bundle(), synthetic: true }));
  const other = bundle();
  other.visibility.brand.domain = 'other.example';
  assert.throws(() => renderAuditComparison(prior, other));
  const duplicate = bundle();
  duplicate.visibility.per_engine.push(duplicate.visibility.per_engine[0]);
  assert.throws(() => renderAuditComparison(prior, duplicate));
  const bad = bundle();
  bad.visibility.per_engine[0].score = 101;
  assert.throws(() => renderAuditComparison(prior, bad));
});

test('synthetic bundles stay explicitly synthetic; missing roster never implies comparability', () => {
  const prior = { ...bundle(), synthetic: true, prompt_roster: undefined };
  const next = { ...bundle(100, '2026-12-11T00:00:00.000Z'), synthetic: true, prompt_roster: undefined };
  const result = renderAuditComparison(prior, next);
  assert.match(result, /Synthetic demonstration only/);
  assert.match(result, /prompt roster changed or unavailable/);
  assert.doesNotMatch(result, /\+50 pp/);
});
