import { z } from 'zod';
import { ALL_ENGINES } from './engines.js';

const engine = z.enum(ALL_ENGINES);
const mode = z.enum(['search_requested', 'model_only']);
const timestamp = z.iso.datetime();
const count = z.number().int().nonnegative();
const observation = z.object({
  engine,
  measurement_mode: mode,
  score: z.number().int().min(0).max(100),
  prompts_appeared_in: count.optional(),
  total_prompts: count.optional(),
  refreshed_at: timestamp,
  coverage: z.object({ usable_prompts: count, expected_prompts: count, partial: z.boolean() }),
});
const snapshot = z.object({
  synthetic: z.boolean(),
  scope: z.object({
    brand_id: z.string().min(1),
    engines: z.array(engine).min(1),
    active_prompts_only: z.literal(true),
    measurement_mode: mode.optional(),
  }),
  prompt_roster: z.object({
    brand_id: z.string(),
    prompts: z.array(z.object({ id: z.string(), text: z.string() })),
    count,
  }).optional(),
  visibility: z.object({
    brand: z.object({ id: z.string(), domain: z.string().min(1) }),
    prompt_set_scope: z.object({ selection: z.literal('active_only'), active_prompt_count: count }),
    configuration_comparability: z.object({ brand_updated_at: timestamp, historical_settings_warning: z.boolean() }),
    identity_attribution: z.object({ last_identity_change_at: timestamp.nullable() }),
    per_engine: z.array(observation),
  }),
});
type Snapshot = z.infer<typeof snapshot>;
type Observation = z.infer<typeof observation>;
type Engine = z.infer<typeof engine>;

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function readSnapshot(input: unknown): Snapshot {
  const value = snapshot.parse(input);
  const { scope, visibility, prompt_roster: roster } = value;
  if (scope.brand_id !== visibility.brand.id || !unique(scope.engines) ||
      !unique(visibility.per_engine.map((row) => row.engine))) {
    throw new Error('Invalid audit scope');
  }
  for (const row of visibility.per_engine) {
    const { usable_prompts: usable, expected_prompts: expected, partial } = row.coverage;
    if (!scope.engines.includes(row.engine) || (scope.measurement_mode && row.measurement_mode !== scope.measurement_mode) ||
        usable === 0 || usable > expected || partial !== (usable < expected)) {
      throw new Error('Invalid audit observation');
    }
    const hits = row.prompts_appeared_in;
    const total = row.total_prompts;
    if ((hits !== undefined || total !== undefined) &&
        (hits === undefined || total !== usable || hits > usable || Math.round(100 * hits / usable) !== row.score)) {
      throw new Error('Invalid audit observation counts');
    }
  }
  if (roster && (roster.brand_id !== scope.brand_id || roster.count !== roster.prompts.length ||
      roster.count !== visibility.prompt_set_scope.active_prompt_count ||
      !unique(roster.prompts.map((prompt) => prompt.id)))) {
    throw new Error('Invalid audit prompt roster');
  }
  return value;
}

// Prompt order does not affect the measured question set; both IDs and text do.
function sameRoster(prior: Snapshot, next: Snapshot): boolean {
  const a = prior.prompt_roster;
  const b = next.prompt_roster;
  if (!a || !b || a.count === 0 || a.count !== b.count) return false;
  const texts = new Map(a.prompts.map(({ id, text }) => [id, text]));
  return b.prompts.every(({ id, text }) => texts.get(id) === text);
}

function sameSettings(prior: Snapshot, next: Snapshot): boolean {
  const a = prior.visibility;
  const b = next.visibility;
  return !a.configuration_comparability.historical_settings_warning &&
    !b.configuration_comparability.historical_settings_warning &&
    a.configuration_comparability.brand_updated_at === b.configuration_comparability.brand_updated_at &&
    a.identity_attribution.last_identity_change_at === b.identity_attribution.last_identity_change_at;
}

function describe(value: Observation | undefined, inScope: boolean): string {
  if (!value) return inScope ? 'unmeasured' : 'outside scope';
  const { usable_prompts, expected_prompts } = value.coverage;
  return value.score + '/100 (' + usable_prompts + '/' + expected_prompts + ' prompts; ' +
    value.measurement_mode.replace('_', ' ') + '; ' + value.refreshed_at + ')';
}

function signedChange(change: number): string {
  return (change > 0 ? '+' : '') + change;
}

// Match the existing per-engine uncertainty calculation: every missing
// answer could either mention the brand or not. Do not infer hits from a
// rounded observed score in legacy snapshots that omit the exact counts.
function completeSampleRange(value: Observation): { minimum: number; maximum: number } | undefined {
  const hits = value.prompts_appeared_in;
  if (hits === undefined || value.total_prompts === undefined) return;
  const { usable_prompts: usable, expected_prompts: expected } = value.coverage;
  return {
    minimum: Math.round(100 * hits / expected),
    maximum: Math.round(100 * (hits + expected - usable) / expected),
  };
}

function rowFor(prior: Snapshot, next: Snapshot, engine: Engine, rosterMatches: boolean, settingsMatch: boolean): string {
  const a = prior.visibility.per_engine.find((item) => item.engine === engine);
  const b = next.visibility.per_engine.find((item) => item.engine === engine);
  let reason: string;
  let delta = 'n/a';
  if (!a || !b) reason = 'no paired measurements';
  else if (a.measurement_mode !== b.measurement_mode) reason = 'request mode differs';
  else if (!rosterMatches) reason = 'prompt roster changed or unavailable';
  else if (!settingsMatch) reason = 'settings or identity changed or stale';
  else if (a.coverage.expected_prompts !== prior.prompt_roster!.count ||
      b.coverage.expected_prompts !== next.prompt_roster!.count) reason = 'incomplete prompt coverage';
  else if (Date.parse(b.refreshed_at) <= Date.parse(a.refreshed_at)) reason = 'no newer observation';
  else if (a.coverage.partial || b.coverage.partial) {
    reason = 'incomplete prompt coverage';
    const first = completeSampleRange(a);
    const second = completeSampleRange(b);
    if (first && second) {
      reason += '; possible complete-sample change: ' + signedChange(second.minimum - first.maximum) +
        ' to ' + signedChange(second.maximum - first.minimum) + ' pp';
    }
  }
  else {
    const change = b.score - a.score;
    delta = signedChange(change) + ' pp';
    reason = 'comparable stored samples';
  }
  return '| ' + [engine, describe(a, prior.scope.engines.includes(engine)),
    describe(b, next.scope.engines.includes(engine)), delta, reason].join(' | ') + ' |';
}

export function renderAuditComparison(priorInput: unknown, nextInput: unknown): string {
  const prior = readSnapshot(priorInput);
  const next = readSnapshot(nextInput);
  if (prior.synthetic !== next.synthetic || prior.scope.brand_id !== next.scope.brand_id ||
      prior.visibility.brand.domain !== next.visibility.brand.domain) {
    throw new Error('Audit reports must describe the same brand and evidence type');
  }
  const rosterMatches = sameRoster(prior, next);
  const settingsMatch = sameSettings(prior, next);
  return [
    prior.synthetic ? '# Synthetic audit comparison' : '# Stored audit comparison',
    '',
    prior.synthetic
      ? '**Synthetic demonstration only: not real AI visibility measurements.**'
      : '**Stored observations only, not a fresh scan. Review before sharing.**',
    '',
    'Baseline is the first file; follow-up is the second. Scores are rounded mention percentages for each engine; pp means percentage points.',
    'Deltas require a newer observation, the same recorded active question roster and settings/identity boundary, the same request mode and complete coverage in both reports.',
    'For otherwise comparable partial samples with exact stored counts, the possible complete-sample change spans all missing-answer outcomes using rounded scores. This is not an observed delta or a confidence interval; a range including zero cannot rule out no change.',
    'Outside scope and unmeasured are not zero. Missing or older observations are not evidence of improvement or decline.',
    'Even comparable stored samples are point-in-time observations, not proof of causal impact or a statistically significant trend. Unrecorded identity or provider configuration changes may remain unknown.',
    'Historical windows, competitor shares and citation counts are not compared here. Review the original JSON for evidence and independently verify citation claims.',
    '',
    '| Engine | Baseline score, coverage, mode and capture (UTC) | Follow-up score, coverage, mode and capture (UTC) | Change | Assessment |',
    '| --- | --- | --- | ---: | --- |',
    ...ALL_ENGINES.filter((engine) => prior.scope.engines.includes(engine) || next.scope.engines.includes(engine))
      .map((engine) => rowFor(prior, next, engine, rosterMatches, settingsMatch)),
    '',
    'Review priorities: resolve incomplete coverage or changed settings before interpreting deltas; compare the exact stored evidence in the original bundles before planning changes. No provider requests were made.',
    '',
  ].join('\n');
}
