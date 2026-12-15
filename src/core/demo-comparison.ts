import { compareAuditReports } from './audit-comparison.js';
import type { EngineName } from './engines.js';

const prompts = [
  { id: 'synthetic-comparison-prompt-1', text: 'Which fictional planning tools suit small teams?' },
  { id: 'synthetic-comparison-prompt-2', text: 'Which fictional planning tools offer reporting?' },
  { id: 'synthetic-comparison-prompt-3', text: 'Which fictional planning tools support collaboration?' },
];

function observation(engine: EngineName, measurement_mode: 'search_requested' | 'model_only',
  hits: number, usable: number, refreshed_at: string) {
  return {
    engine, measurement_mode, refreshed_at,
    score: Math.round(100 * hits / usable), prompts_appeared_in: hits, total_prompts: usable,
    coverage: { usable_prompts: usable, expected_prompts: prompts.length, partial: usable < prompts.length },
  };
}

function snapshot(per_engine: ReturnType<typeof observation>[]) {
  const brand_id = 'synthetic-comparison-brand';
  return {
    synthetic: true,
    notice: 'Fixed fictional comparison input; not a full audit export or real client evidence.',
    scope: { brand_id, engines: per_engine.map(row => row.engine), active_prompts_only: true },
    prompt_roster: { brand_id, prompts, count: prompts.length },
    visibility: {
      brand: { id: brand_id, domain: 'synthetic-comparison.example' },
      prompt_set_scope: { selection: 'active_only', active_prompt_count: prompts.length },
      configuration_comparability: { brand_updated_at: '2026-01-01T00:00:00.000Z', historical_settings_warning: false },
      identity_attribution: { last_identity_change_at: null },
      per_engine,
    },
  };
}

// Fixed fictional comparison inputs, not full audit exports or simulated provider calls.
// Exercise the real saved-report comparator rather than constructing example output by hand.
export function createDemoComparisonInputs() {
  const baseline = '2026-01-02T00:00:00.000Z';
  const followUp = '2026-01-09T00:00:00.000Z';
  return { baseline: snapshot([
    observation('chatgpt', 'search_requested', 1, 3, baseline),
    observation('claude', 'model_only', 1, 3, baseline),
    observation('perplexity', 'search_requested', 2, 3, baseline),
  ]), followUp: snapshot([
    observation('chatgpt', 'search_requested', 2, 3, followUp),
    observation('claude', 'model_only', 1, 2, followUp),
    observation('perplexity', 'search_requested', 1, 3, followUp),
  ]) };
}

export function createDemoComparison() {
  const { baseline, followUp } = createDemoComparisonInputs();
  const comparison = compareAuditReports(baseline, followUp);
  return {
    ...comparison,
    notes: [
      'Fixed fictional snapshots, not input files. Guidance about saved files and original bundles below applies to real audits. This example includes no source-window evidence.',
      ...comparison.notes,
    ],
  };
}
