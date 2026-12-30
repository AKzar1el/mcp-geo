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

const sourceWindowSchema = z.object({
  scope: z.object({ comparison_and_citation_days: z.number().int().min(1).max(90), citation_current_identity_only: z.literal(true) }),
  citations: z.object({
    brand_id: z.string(), days: z.number().int().min(1).max(90), measurement_mode_filter: mode.nullable(),
    engine_scope: z.object({ selection: z.literal('selected'), requested_engines: z.array(engine) }),
    identity_filter: z.object({ selection: z.literal('current_identity_only'), applied: z.boolean() }),
    prompt_set_scope: z.object({ selection: z.literal('active_only') }),
    source_observation_coverage: z.object({ per_engine: z.array(z.object({
      engine, successful_observation_count: count, observations_with_rankable_sources: count,
      with_rankable_sources_percent: z.number().min(0).max(100).nullable(),
    })) }),
  }),
});

// These rolling windows may overlap. Show their denominators independently,
// never infer gains, losses or citation accuracy from the two aggregates.
function readSourceWindow(input: unknown, report: Snapshot) {
  const parsed = sourceWindowSchema.safeParse(input);
  if (!parsed.success) return null;
  const { scope, citations } = parsed.data;
  const selected = report.scope.engines;
  const rows = citations.source_observation_coverage.per_engine;
  const requested = citations.engine_scope.requested_engines;
  if (citations.brand_id !== report.scope.brand_id || citations.days !== scope.comparison_and_citation_days ||
      citations.measurement_mode_filter !== (report.scope.measurement_mode ?? null) ||
      !unique(requested) || requested.length !== selected.length || !requested.every((item) => selected.includes(item)) ||
      !unique(rows.map((row) => row.engine)) || rows.length !== selected.length || !rows.every((row) => selected.includes(row.engine))) return null;
  for (const row of rows) {
    const total = row.successful_observation_count;
    const withSources = row.observations_with_rankable_sources;
    if (withSources > total || row.with_rankable_sources_percent !== (total ? Math.round(1000 * withSources / total) / 10 : null)) return null;
  }
  return {
    days: citations.days,
    measurement_mode: citations.measurement_mode_filter,
    identity_filter_applied: citations.identity_filter.applied,
    per_engine: rows,
  };
}

type ComparisonObservation =
  | { status: 'unmeasured' | 'outside_scope' }
  | { status: 'measured'; score: number; usable_prompts: number; expected_prompts: number;
      measurement_mode: Observation['measurement_mode']; refreshed_at: string };
type Assessment = 'no_paired_measurements' | 'request_mode_differs' |
  'prompt_roster_changed_or_unavailable' | 'settings_or_identity_changed_or_stale' |
  'incomplete_prompt_coverage' | 'no_newer_observation' | 'comparable_stored_samples';
type ChangeRange = { minimum: number; maximum: number };
type ComparisonRow = {
  engine: Engine;
  baseline: ComparisonObservation;
  follow_up: ComparisonObservation;
  change_pp: number | null;
  assessment: Assessment;
  possible_complete_sample_change_pp: ChangeRange | null;
};
type OverallVisibilityComparison = {
  assessment: 'comparable_stored_samples' | 'engine_scope_differs' | 'noncomparable_engine_samples';
  engines: Engine[];
  baseline_score: number | null;
  follow_up_score: number | null;
  change_pp: number | null;
};
type RosterComparison =
  | { status: 'unavailable'; baseline_count: number | null; follow_up_count: number | null;
      unchanged: null; edited: null; added: null; removed: null }
  | { status: 'matching' | 'changed' | 'empty'; baseline_count: number; follow_up_count: number;
      unchanged: number; edited: number; added: number; removed: number };

type ConfigurationReason = 'baseline_historical_settings_warning' | 'follow_up_historical_settings_warning' |
  'brand_update_marker_differs' | 'identity_boundary_differs';
type ConfigurationComparison = {
  status: 'matching_recorded_markers' | 'blocked';
  reasons: ConfigurationReason[];
};

const CONFIGURATION_REASON_LABELS: Record<ConfigurationReason, string> = {
  baseline_historical_settings_warning: 'Baseline includes scans started before its recorded brand update.',
  follow_up_historical_settings_warning: 'Follow-up includes scans started before its recorded brand update.',
  brand_update_marker_differs: 'Recorded brand update markers differ.',
  identity_boundary_differs: 'Recorded identity boundaries differ.',
};

const ASSESSMENT_LABELS: Record<Assessment, string> = {
  no_paired_measurements: 'no paired measurements',
  request_mode_differs: 'request mode differs',
  prompt_roster_changed_or_unavailable: 'prompt roster changed or unavailable',
  settings_or_identity_changed_or_stale: 'settings or identity changed or stale',
  incomplete_prompt_coverage: 'incomplete prompt coverage',
  no_newer_observation: 'no newer observation',
  comparable_stored_samples: 'comparable stored samples',
};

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

type PromptRoster = NonNullable<Snapshot['prompt_roster']>;
type Prompt = PromptRoster['prompts'][number];

// Match recorded IDs, not positions or similar-looking questions.
function diffRoster(a: PromptRoster, b: PromptRoster) {
  const baseline = new Map(a.prompts.map((prompt) => [prompt.id, prompt]));
  const followUpIds = new Set(b.prompts.map((prompt) => prompt.id));
  const added: Prompt[] = [];
  const edited: { id: string; baseline_text: string; follow_up_text: string }[] = [];
  let unchanged = 0;
  for (const prompt of b.prompts) {
    const previous = baseline.get(prompt.id);
    if (!previous) added.push(prompt);
    else if (previous.text === prompt.text) unchanged++;
    else edited.push({ id: prompt.id, baseline_text: previous.text, follow_up_text: prompt.text });
  }
  return { unchanged, added, edited, removed: a.prompts.filter((prompt) => !followUpIds.has(prompt.id)) };
}

// Retain only aggregate counts in the shareable comparison.
function compareRoster(prior: Snapshot, next: Snapshot): RosterComparison {
  const a = prior.prompt_roster;
  const b = next.prompt_roster;
  if (!a || !b) return {
    status: 'unavailable', baseline_count: a?.count ?? null, follow_up_count: b?.count ?? null,
    unchanged: null, edited: null, added: null, removed: null,
  };
  const changes = diffRoster(a, b);
  const { unchanged } = changes;
  const edited = changes.edited.length;
  const added = changes.added.length;
  const removed = changes.removed.length;
  return {
    status: a.count === 0 && b.count === 0 ? 'empty' : edited || added || removed ? 'changed' : 'matching',
    baseline_count: a.count, follow_up_count: b.count, unchanged, edited, added, removed,
  };
}

function compareConfiguration(prior: Snapshot, next: Snapshot): ConfigurationComparison {
  const a = prior.visibility;
  const b = next.visibility;
  const reasons: ConfigurationReason[] = [];
  if (a.configuration_comparability.historical_settings_warning) reasons.push('baseline_historical_settings_warning');
  if (b.configuration_comparability.historical_settings_warning) reasons.push('follow_up_historical_settings_warning');
  if (a.configuration_comparability.brand_updated_at !== b.configuration_comparability.brand_updated_at) reasons.push('brand_update_marker_differs');
  if (a.identity_attribution.last_identity_change_at !== b.identity_attribution.last_identity_change_at) reasons.push('identity_boundary_differs');
  return { status: reasons.length ? 'blocked' : 'matching_recorded_markers', reasons };
}

function describeObservation(value: Observation | undefined, inScope: boolean): ComparisonObservation {
  if (!value) return { status: inScope ? 'unmeasured' : 'outside_scope' };
  const { usable_prompts, expected_prompts } = value.coverage;
  return { status: 'measured', score: value.score, usable_prompts, expected_prompts,
    measurement_mode: value.measurement_mode, refreshed_at: value.refreshed_at };
}

function describe(value: ComparisonObservation): string {
  if (value.status !== 'measured') return value.status === 'unmeasured' ? 'unmeasured' : 'outside scope';
  return value.score + '/100 (' + value.usable_prompts + '/' + value.expected_prompts + ' prompts; ' +
    value.measurement_mode.replace('_', ' ') + '; ' + value.refreshed_at + ')';
}

function signedChange(change: number): string {
  return (change > 0 ? '+' : '') + change;
}

// Match the existing per-engine uncertainty calculation: every missing
// answer could either mention the brand or not. Do not infer hits from a
// rounded observed score in legacy snapshots that omit the exact counts.
function completeSampleRange(value: Observation): ChangeRange | undefined {
  const hits = value.prompts_appeared_in;
  if (hits === undefined || value.total_prompts === undefined) return;
  const { usable_prompts: usable, expected_prompts: expected } = value.coverage;
  return {
    minimum: Math.round(100 * hits / expected),
    maximum: Math.round(100 * (hits + expected - usable) / expected),
  };
}

function rowFor(prior: Snapshot, next: Snapshot, engine: Engine, rosterMatches: boolean, settingsMatch: boolean): ComparisonRow {
  const a = prior.visibility.per_engine.find((item) => item.engine === engine);
  const b = next.visibility.per_engine.find((item) => item.engine === engine);
  let assessment: Assessment;
  let change_pp: number | null = null;
  let possible_complete_sample_change_pp: ChangeRange | null = null;
  if (!a || !b) assessment = 'no_paired_measurements';
  else if (a.measurement_mode !== b.measurement_mode) assessment = 'request_mode_differs';
  else if (!rosterMatches) assessment = 'prompt_roster_changed_or_unavailable';
  else if (!settingsMatch) assessment = 'settings_or_identity_changed_or_stale';
  else if (a.coverage.expected_prompts !== prior.prompt_roster!.count ||
      b.coverage.expected_prompts !== next.prompt_roster!.count) assessment = 'incomplete_prompt_coverage';
  else if (Date.parse(b.refreshed_at) <= Date.parse(a.refreshed_at)) assessment = 'no_newer_observation';
  else if (a.coverage.partial || b.coverage.partial) {
    assessment = 'incomplete_prompt_coverage';
    const first = completeSampleRange(a);
    const second = completeSampleRange(b);
    if (first && second) {
      possible_complete_sample_change_pp = {
        minimum: second.minimum - first.maximum,
        maximum: second.maximum - first.minimum,
      };
    }
  }
  else {
    change_pp = b.score - a.score;
    assessment = 'comparable_stored_samples';
  }
  return { engine, baseline: describeObservation(a, prior.scope.engines.includes(engine)),
    follow_up: describeObservation(b, next.scope.engines.includes(engine)),
    change_pp, assessment, possible_complete_sample_change_pp };
}

function compareOverallVisibility(rows: ComparisonRow[]): OverallVisibilityComparison {
  const engines = rows.map((row) => row.engine);
  const unavailable = { engines, baseline_score: null, follow_up_score: null, change_pp: null };
  if (rows.some((row) => row.baseline.status === 'outside_scope' || row.follow_up.status === 'outside_scope')) {
    return { ...unavailable, assessment: 'engine_scope_differs' };
  }
  let baseline = 0;
  let followUp = 0;
  for (const row of rows) {
    if (row.assessment !== 'comparable_stored_samples' || row.baseline.status !== 'measured' || row.follow_up.status !== 'measured') {
      return { ...unavailable, assessment: 'noncomparable_engine_samples' };
    }
    baseline += row.baseline.score;
    followUp += row.follow_up.score;
  }
  // Match the visibility score's rounded, equally weighted engine mean.
  const baseline_score = Math.round(baseline / engines.length);
  const follow_up_score = Math.round(followUp / engines.length);
  return { assessment: 'comparable_stored_samples', engines, baseline_score, follow_up_score, change_pp: follow_up_score - baseline_score };
}

type ModeVisibilityComparison = Omit<OverallVisibilityComparison, 'assessment'> & {
  assessment: OverallVisibilityComparison['assessment'] | 'unclassified_engine_modes' | 'no_engines_in_mode';
};

function compareMeasurementModes(prior: Snapshot, next: Snapshot, rows: ComparisonRow[]) {
  const cohorts: Record<Observation['measurement_mode'], ComparisonRow[]> = { search_requested: [], model_only: [] };
  const unclassified_engines: Engine[] = [];
  for (const row of rows) {
    const modes = new Set<Observation['measurement_mode']>();
    let unknown = false;
    for (const [report, evidence] of [[prior, row.baseline], [next, row.follow_up]] as const) {
      if (evidence.status === 'outside_scope') continue;
      const recorded = evidence.status === 'measured' ? evidence.measurement_mode : report.scope.measurement_mode;
      if (recorded) modes.add(recorded);
      else unknown = true;
    }
    if (unknown) unclassified_engines.push(row.engine);
    for (const item of modes) cohorts[item].push(row);
  }
  // An unmeasured, unfiltered engine could belong to either mode. Do not
  // silently omit it or infer a mode from its provider name.
  const compare = (cohort: ComparisonRow[]): ModeVisibilityComparison => {
    if (unclassified_engines.length || !cohort.length) return {
      assessment: unclassified_engines.length ? 'unclassified_engine_modes' : 'no_engines_in_mode',
      engines: cohort.map(row => row.engine), baseline_score: null, follow_up_score: null, change_pp: null,
    };
    return compareOverallVisibility(cohort);
  };
  return { unclassified_engines, search_requested: compare(cohorts.search_requested), model_only: compare(cohorts.model_only) };
}

const COMPARISON_NOTES = [
  'Baseline is the first file; follow-up is the second. Scores are rounded mention percentages for each engine; pp means percentage points.',
  'Deltas require a newer observation, the same recorded active question roster and settings/identity boundary, the same request mode and complete coverage in both reports.',
  'For otherwise comparable partial samples with exact stored counts, the possible complete-sample change spans all missing-answer outcomes using rounded scores. This is not an observed delta or a confidence interval; a range including zero cannot rule out no change.',
  'Outside scope and unmeasured are not zero. Missing or older observations are not evidence of improvement or decline.',
  'Even comparable stored samples are point-in-time observations, not proof of causal impact or a statistically significant trend. Unrecorded identity or provider configuration changes may remain unknown.',
  'Historical visibility, competitor shares and citation counts are not compared here. Source availability is shown separately as rolling-window context only. Review the original JSON for evidence and independently verify citation claims.',
];

function readComparablePair(priorInput: unknown, nextInput: unknown) {
  const prior = readSnapshot(priorInput);
  const next = readSnapshot(nextInput);
  if (prior.synthetic !== next.synthetic || prior.scope.brand_id !== next.scope.brand_id ||
      prior.visibility.brand.domain !== next.visibility.brand.domain) {
    throw new Error('Audit reports must describe the same brand and evidence type');
  }
  return { prior, next };
}

export function reviewAuditReportQuestions(priorInput: unknown, nextInput: unknown) {
  const { prior, next } = readComparablePair(priorInput, nextInput);
  const roster = compareRoster(prior, next);
  const changes = prior.prompt_roster && next.prompt_roster
    ? diffRoster(prior.prompt_roster, next.prompt_roster) : null;
  return {
    schema_version: 1,
    synthetic: prior.synthetic,
    notice: 'Private recorded question changes only; contains question IDs and text. Review before sharing. Not a visibility comparison or scan-readiness assessment.',
    prompt_roster_comparison: roster,
    changes: changes === null ? null : { added: changes.added, edited: changes.edited, removed: changes.removed },
  };
}

export function compareAuditReports(priorInput: unknown, nextInput: unknown) {
  const { prior, next } = readComparablePair(priorInput, nextInput);
  const roster = compareRoster(prior, next);
  const rosterMatches = roster.status === 'matching';
  const configuration = compareConfiguration(prior, next);
  const settingsMatch = configuration.status === 'matching_recorded_markers';
  const rows = ALL_ENGINES.filter((engine) => prior.scope.engines.includes(engine) || next.scope.engines.includes(engine))
    .map((engine) => rowFor(prior, next, engine, rosterMatches, settingsMatch));
  return {
    schema_version: 1,
    synthetic: prior.synthetic,
    scope: 'latest_eligible_visibility',
    prompt_roster_comparison: roster,
    configuration_comparison: configuration,
    source_window_context: {
      baseline: readSourceWindow(priorInput, prior),
      follow_up: readSourceWindow(nextInput, next),
    },
    overall_visibility_comparison: compareOverallVisibility(rows),
    measurement_mode_comparisons: compareMeasurementModes(prior, next, rows),
    rows,
    notes: [...COMPARISON_NOTES],
  };
}

function renderOverallVisibility(overall: OverallVisibilityComparison): string[] {
  const scope = overall.engines.join(', ');
  if (overall.assessment !== 'comparable_stored_samples' || overall.change_pp === null) {
    const reason = overall.assessment === 'engine_scope_differs' ? 'engine scopes differ' : 'not every selected engine has comparable stored samples';
    return [`Overall visibility comparison: unavailable (${reason}). Review the per-engine assessments below.`,
      `Selected engine union: ${scope}. No aggregate change is inferred from a subset.`];
  }
  return [`Overall visibility comparison: ${overall.baseline_score}/100 to ${overall.follow_up_score}/100 (${signedChange(overall.change_pp)} pp).`,
    `Same fully comparable engine cohort (${scope}); rounded arithmetic mean of per-engine scores, not a pooled mention rate. Review individual engine changes below.`];
}

function renderMeasurementModes(comparison: ReturnType<typeof compareMeasurementModes>): string[] {
  const labels: Record<ModeVisibilityComparison['assessment'], string> = {
    comparable_stored_samples: 'comparable stored samples',
    engine_scope_differs: 'engine scopes differ',
    noncomparable_engine_samples: 'noncomparable engine samples',
    unclassified_engine_modes: 'unknown selected engine modes',
    no_engines_in_mode: 'no engines in mode',
  };
  const score = (value: number | null) => value === null ? 'n/a' : `${value}/100`;
  return [
    '## Visibility comparison by recorded request mode', '',
    'Each mode uses its own recorded engine cohort and the same comparison gates. These are rounded engine means, not pooled mention or citation rates. A mode change blocks both affected cohorts; unknown selected modes prevent either aggregate. The all-engine gate is unchanged.', '',
    ...(comparison.unclassified_engines.length ? [`Unclassified selected engines: ${comparison.unclassified_engines.join(', ')}.`, ''] : []),
    '| Request mode | Recorded engines | Baseline | Follow-up | Change | Assessment |',
    '| --- | --- | ---: | ---: | ---: | --- |',
    ...(['search_requested', 'model_only'] as const).map(item => {
      const result = comparison[item];
      return `| ${item} | ${result.engines.join(', ') || 'none'} | ${score(result.baseline_score)} | ${score(result.follow_up_score)} | ${result.change_pp === null ? 'n/a' : signedChange(result.change_pp) + ' pp'} | ${labels[result.assessment]} |`;
    }),
  ];
}

function renderRosterComparison(roster: RosterComparison): string[] {
  const lines = [
    'Active question roster: ' + roster.status,
    'Recorded question counts (baseline / follow-up): ' +
      (roster.baseline_count ?? 'unavailable') + ' / ' + (roster.follow_up_count ?? 'unavailable'),
  ];
  if (roster.status === 'unavailable') {
    return [...lines, 'At least one saved bundle lacks a question roster. No overlap or change counts inferred.'];
  }
  lines.push(roster.unchanged + ' unchanged, ' + roster.edited + ' edited, ' +
    roster.added + ' added, ' + roster.removed + ' removed (by recorded question ID and exact text).');
  if (roster.status === 'changed') {
    lines.push('Review the original private rosters or establish a new baseline before interpreting score changes.');
  } else if (roster.status === 'empty') {
    lines.push('Empty rosters do not establish comparable visibility measurements.');
  }
  return lines;
}

function renderRow(row: ComparisonRow): string {
  let reason = ASSESSMENT_LABELS[row.assessment];
  const range = row.possible_complete_sample_change_pp;
  if (range) {
    reason += '; possible complete-sample change: ' + signedChange(range.minimum) +
      ' to ' + signedChange(range.maximum) + ' pp';
  }
  const delta = row.change_pp === null ? 'n/a' : signedChange(row.change_pp) + ' pp';
  return '| ' + [row.engine, describe(row.baseline), describe(row.follow_up), delta, reason].join(' | ') + ' |';
}

function renderConfigurationComparison(configuration: ConfigurationComparison): string[] {
  if (configuration.status === 'matching_recorded_markers') {
    return ['Recorded settings and identity: matching markers, no historical settings warning. This does not establish that unrecorded settings stayed the same.'];
  }
  return [
    'Recorded settings and identity: comparison blocked.',
    '',
    ...configuration.reasons.map((reason) => '- ' + CONFIGURATION_REASON_LABELS[reason]),
    '',
    'Review the private original evidence and establish a comparable baseline before interpreting score changes. A brand update marker alone does not establish which settings changed.',
  ];
}

function renderSourceWindowContext(context: ReturnType<typeof compareAuditReports>['source_window_context']): string[] {
  const describeWindow = (window: typeof context.baseline) => window === null ? 'unavailable or inconsistent evidence' :
    `${window.days}-day window; ${window.measurement_mode ?? 'all request modes'}; identity boundary filter ${window.identity_filter_applied ? 'applied' : 'not applied'}`;
  const describeEngine = (window: typeof context.baseline, engine: Engine) => {
    if (!window) return 'unavailable';
    const row = window.per_engine.find((item) => item.engine === engine);
    if (!row) return 'outside scope';
    return row.successful_observation_count === 0 ? 'unmeasured' :
      `${row.observations_with_rankable_sources}/${row.successful_observation_count} (${row.with_rankable_sources_percent}%)`;
  };
  const engines = ALL_ENGINES.filter((item) => context.baseline?.per_engine.some((row) => row.engine === item) ||
    context.follow_up?.per_engine.some((row) => row.engine === item));
  return [
    '## Stored source availability (context only)', '',
    'Baseline: ' + describeWindow(context.baseline) + '.',
    'Follow-up: ' + describeWindow(context.follow_up) + '.', '',
    'Successful responses with at least one rankable provider-listed source / successful responses. Windows may overlap or differ in scope; no change or citation rate is inferred. Zero with a nonzero denominator is distinct from unmeasured. Sources are not independently verified.',
    ...(engines.length ? ['', '| Engine | Baseline source availability | Follow-up source availability |', '| --- | ---: | ---: |',
      ...engines.map((engine) => `| ${engine} | ${describeEngine(context.baseline, engine)} | ${describeEngine(context.follow_up, engine)} |`)] : []),
  ];
}

export function renderAuditComparison(priorInput: unknown, nextInput: unknown): string {
  return renderAuditComparisonResult(compareAuditReports(priorInput, nextInput));
}

export function renderAuditComparisonResult(comparison: ReturnType<typeof compareAuditReports>): string {
  return [
    comparison.synthetic ? '# Synthetic audit comparison' : '# Stored audit comparison',
    '',
    comparison.synthetic
      ? '**Synthetic demonstration only: not real AI visibility measurements.**'
      : '**Stored observations only, not a fresh scan. Review before sharing.**',
    '',
    ...comparison.notes,
    '',
    ...renderRosterComparison(comparison.prompt_roster_comparison),
    '',
    ...renderConfigurationComparison(comparison.configuration_comparison),
    '',
    ...renderOverallVisibility(comparison.overall_visibility_comparison),
    '',
    '| Engine | Baseline score, coverage, mode and capture (UTC) | Follow-up score, coverage, mode and capture (UTC) | Change | Assessment |',
    '| --- | --- | --- | ---: | --- |',
    ...comparison.rows.map(renderRow),
    '',
    ...renderMeasurementModes(comparison.measurement_mode_comparisons),
    '',
    ...renderSourceWindowContext(comparison.source_window_context),
    '',
    'Review priorities: resolve incomplete coverage or changed settings before interpreting deltas; compare the exact stored evidence in the original bundles before planning changes. No provider requests were made.',
    '',
  ].join('\n');
}
