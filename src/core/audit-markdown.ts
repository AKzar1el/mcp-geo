import { z } from 'zod';
import type { collectAuditReadiness } from './demo-report.js';
import { ALL_ENGINES } from './engines.js';
import { normalizeDomainInput } from './domain.js';

// Read only the aggregate fields from the validated MCP evidence bundle.
// Keep raw prompts, excerpts, URLs and record IDs in the JSON export.
const bounds = z.object({ minimum: z.number(), maximum: z.number() });
const mode = z.enum(['search_requested', 'model_only']);
const visibilitySchema = z.object({
  brand: z.object({ domain: z.string() }),
  overall_score: z.number(),
  score_uncertainty: bounds.extend({
    by_engine: z.array(bounds.extend({ engine: z.string() })),
  }),
  prompt_set_scope: z.object({ active_prompt_count: z.number() }),
  configuration_comparability: z.object({ historical_settings_warning: z.boolean() }),
  freshness: z.object({ mixed_age_warning: z.boolean(), cadence_overdue_warning: z.boolean() }),
  per_engine: z.array(z.object({
    engine: z.string(), measurement_mode: mode, score: z.number(),
    refreshed_at: z.string(),
    coverage: z.object({ usable_prompts: z.number(), expected_prompts: z.number() }),
  })),
  unmeasured_engine_reasons: z.array(z.object({ engine: z.string(), reason: z.string() })),
});
const comparisonSchema = z.object({
  days: z.number(),
  observation_coverage: z.object({
    status: z.enum(['not_compared', 'no_observations', 'observed']),
    successful_responses: z.number(),
  }),
  your_mentions: z.number(), your_share_of_voice_pct: z.number(),
  competitors: z.array(z.object({ domain: z.string(), mentions: z.number(), share_of_voice_pct: z.number() })),
  per_engine_comparison: z.array(z.object({
    engine: z.string(), successful_responses: z.number(), total_mentions: z.number(),
    your_mentions: z.number(), your_share_of_voice_pct: z.number().nullable(),
    competitors: z.array(z.object({
      domain: z.string(), mentions: z.number(), share_of_voice_pct: z.number().nullable(),
      responses_where_brand_absent: z.number(),
    })),
  })),
});
const citationsSchema = z.object({
  days: z.number(), total_source_domains: z.number(), total_matching_rows: z.number().int().nonnegative(),
  has_more: z.boolean(), top_sources_truncated: z.boolean(),
  next_cursor: z.string().min(1).nullable().optional(),
  // Older exports may lack the recorded scope. Do not infer it from the request.
  identity_filter: z.object({ selection: z.enum(['current_identity_only', 'full_history']), applied: z.boolean() }).optional(),
  prompt_set_scope: z.object({ selection: z.enum(['active_only', 'full_history']) }).optional(),
  // Legacy bundles may predate individual URL provenance. Never infer it.
  citations: z.array(z.object({
    engine: z.string(),
    measurement_mode: mode.optional(),
    response_id: z.string().min(1).optional(),
    citation_type: z.enum(['mention_without_link', 'mention_with_link', 'source_link_only']).optional(),
    cited_url: z.string().min(1).nullable().optional(),
    url_source: z.enum(['provider_source', 'answer_text']).nullable().optional(),
    url_redacted: z.boolean().optional(),
  })).optional(),
  source_observation_coverage: z.object({
    per_engine: z.array(z.object({
      engine: z.string(), successful_observation_count: z.number().int().nonnegative(),
      observations_with_rankable_sources: z.number().int().nonnegative(), with_rankable_sources_percent: z.number().nullable(),
    })),
  }),
  top_sources: z.array(z.object({
    domain: z.string(), citation_count: z.number().int().nonnegative(),
    // Older saved bundles may lack engine attribution. Do not infer it from totals.
    per_engine_citation_count: z.record(z.string(), z.number().int().positive()).optional(),
    per_engine_distinct_prompt_count: z.record(z.string(), z.number().int().positive()).optional(),
    per_engine_last_observed_at: z.record(z.string(), z.iso.datetime()).optional(),
  })),
});
const savedCitationPageSchema = citationsSchema.pick({
  total_matching_rows: true, has_more: true, citations: true,
}).required({ citations: true }).extend({
  days: z.number().int().min(1).max(90),
  limit: z.number().int().min(1).max(100),
  next_cursor: z.string().min(1).nullable(),
  engine_scope: z.object({ selection: z.literal('selected'), requested_engines: z.array(z.enum(ALL_ENGINES)).min(1) }),
  measurement_mode_filter: mode.nullable(),
  identity_filter: z.object({ selection: z.literal('current_identity_only'), applied: z.boolean() }),
  prompt_set_scope: z.object({ selection: z.literal('active_only') }),
});
const savedSourceWindowSchema = citationsSchema.pick({
  total_matching_rows: true, total_source_domains: true, top_sources_truncated: true,
  source_observation_coverage: true, top_sources: true,
}).extend({
  days: z.number().int().min(1).max(90),
  total_source_domains: z.number().int().nonnegative(),
  top_sources_limit: z.number().int().min(1).max(50),
  ranked_source_domain_filter: z.string().nullable(),
  ranked_source_domain_match_found: z.boolean(),
  engine_scope: savedCitationPageSchema.shape.engine_scope,
  measurement_mode_filter: savedCitationPageSchema.shape.measurement_mode_filter,
  identity_filter: savedCitationPageSchema.shape.identity_filter,
  prompt_set_scope: savedCitationPageSchema.shape.prompt_set_scope,
});
const savedAuditCitationEnvelopeSchema = z.object({
  synthetic: z.boolean(),
  scope: z.object({
    brand_id: z.string().min(1), engines: z.array(z.enum(ALL_ENGINES)).min(1),
    active_prompts_only: z.literal(true), citation_current_identity_only: z.literal(true),
    comparison_and_citation_days: z.number().int().min(1).max(90), measurement_mode: mode.optional(),
  }),
  citations: z.looseObject({
    brand_id: z.string().min(1), days: z.number().int().min(1).max(90),
    engine_scope: savedCitationPageSchema.shape.engine_scope,
    measurement_mode_filter: savedCitationPageSchema.shape.measurement_mode_filter,
  }),
});

// Review the original embedded evidence instead of exporting a new snapshot.
// Require the audit's scope and synthetic marker to agree with its citation data.
function savedCitationInput(input: unknown): { evidence: unknown; fromAudit: boolean; synthetic: boolean } {
  if (typeof input !== 'object' || input === null || !('scope' in input || 'synthetic' in input)) {
    return { evidence: input, fromAudit: false, synthetic: false };
  }
  const { synthetic, scope, citations } = savedAuditCitationEnvelopeSchema.parse(input);
  const requested = citations.engine_scope.requested_engines;
  if (scope.brand_id !== citations.brand_id || scope.comparison_and_citation_days !== citations.days ||
      (scope.measurement_mode ?? null) !== citations.measurement_mode_filter ||
      new Set(scope.engines).size !== scope.engines.length || requested.length !== scope.engines.length ||
      new Set(requested).size !== requested.length || requested.some((engine) => !scope.engines.includes(engine))) {
    throw new Error('Inconsistent saved audit citation scope');
  }
  return { evidence: citations, fromAudit: true, synthetic };
}
const syntheticCitationNotice = '**Synthetic demonstration only: not real AI visibility measurements. Do not use in a client audit.**';
const gapsSchema = z.object({
  observation_coverage: z.object({
    per_engine: z.array(z.object({
      engine: z.string(), run_id: z.string(), usable_prompt_count: z.number().int().nonnegative(),
    })),
  }),
  // Older saved bundles predate the aggregate loss counts; never infer them
  // from the bounded list of example observations.
  loss_summary: z.object({
    configured_competitor_count: z.number().int().nonnegative(),
    total_losing_prompt_count: z.number().int().nonnegative(),
    total_losing_observation_count: z.number().int().nonnegative(),
    shortlisted_prompt_count: z.number().int().nonnegative(),
    omitted_prompt_count: z.number().int().nonnegative(),
    per_engine: z.array(z.object({
      engine: z.string(), usable_prompt_count: z.number().int().positive(),
      losing_prompt_count: z.number().int().nonnegative(),
    })),
  }).optional(),
  losing_prompt_evidence: z.object({ prompts: z.array(z.object({
    prompt_id: z.string().min(1),
    observations: z.array(z.object({
      engine: z.string(), run_id: z.string(), response_id: z.string().min(1), measurement_mode: mode,
      competitors_mentioned: z.array(z.string().min(1)).min(1),
    })).min(1),
  })) }),
});
const historyMode = z.object({ brand_mentions: z.number(), usable_prompts: z.number(), score: z.number() });
const historySchema = z.object({
  days: z.number(), granularity: z.literal('weekly'),
  measurement_scope: z.object({
    mixed_mode_engines: z.array(z.string()),
    by_bucket: z.record(z.string(), z.record(z.string(), z.object({
      search_requested: historyMode.nullable(), model_only: historyMode.nullable(),
    }))),
  }),
  prompt_set_comparability: z.object({
    changed_engines: z.array(z.string()), insufficient_evidence_engines: z.array(z.string()),
  }),
});
const summarySchema = z.object({
  synthetic: z.boolean(), scope: z.object({ engines: z.array(z.string()), measurement_mode: mode.optional() }),
  readiness_gate: z.object({
    status: z.literal('passed'), checked_at: z.iso.datetime(),
    max_capture_age_hours: z.number().int().min(1).max(2160).nullable(),
  }).optional(),
  visibility: visibilitySchema, comparison: comparisonSchema,
  citations: citationsSchema, content_gaps: gapsSchema, history: historySchema,
});

// Treat text from stored evidence as literal table cells, not Markdown or HTML.
function literal(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/[&<>\\|[\]()*_!#~\x60]/g, (char) => '&#' + char.charCodeAt(0) + ';');
}

function percent(value: number | null): string {
  return value === null ? 'not applicable' : value + '%';
}

function row(...cells: (string | number)[]): string {
  return '| ' + cells.join(' | ') + ' |';
}

function describeCitationScope(citations: Pick<z.infer<typeof citationsSchema>, 'identity_filter' | 'prompt_set_scope'>): string {
  const identity = citations.identity_filter;
  const prompts = citations.prompt_set_scope;
  if (identity?.selection === 'full_history' && identity.applied) {
    throw new Error('Inconsistent saved citation identity scope');
  }
  const identityNotice = identity === undefined
    ? 'Identity filter provenance unavailable; historical evidence may be present.'
    : identity.selection === 'full_history'
      ? 'Full historical identity scope was selected.'
      : identity.applied
        ? 'Recorded current-identity filter was applied.'
        : 'Requested current-identity filter was not applied; historical evidence may be present.';
  const promptNotice = prompts === undefined
    ? 'Prompt scope provenance unavailable.'
    : prompts.selection === 'active_only' ? 'Active questions only.' : 'Full historical question scope was selected.';
  return promptNotice + ' ' + identityNotice;
}

const promptReviewSchema = z.object({
  count: z.number().int().nonnegative(),
  prompts: z.array(z.object({ text: z.string(), intent_stage: z.string().nullable(), shape: z.string().nullable() })),
  prompt_review: z.object({
    category_missing: z.boolean(), category_change_pending: z.boolean(),
    prompts_naming_brand: z.number().int().nonnegative(), review_recommended: z.boolean(), note: z.string(),
  }),
});

export function renderAuditPromptReview(input: unknown): string {
  const { count, prompts, prompt_review: review } = promptReviewSchema.parse(input);
  const lines = [
    '# Private active buyer-question review', '',
    '**Contains private question text. No provider calls or database changes.**', '',
    'Active buyer questions: ' + count,
    'Missing category: ' + (review.category_missing ? 'yes' : 'no'),
    'Category prompt review pending: ' + (review.category_change_pending ? 'yes' : 'no'),
    'Questions naming the tracked brand: ' + review.prompts_naming_brand,
    'Review advisory: ' + (review.review_recommended ? 'review recommended' : 'no recorded warning'), '',
    literal(review.note), '',
  ];
  if (prompts.length === 0) {
    lines.push('No active buyer questions; not ready to scan.');
  } else {
    lines.push('| # | Buyer question | Recorded intent stage | Recorded shape |', '| ---: | --- | --- | --- |',
      ...prompts.map((prompt, index) => row(index + 1, literal(prompt.text),
        prompt.intent_stage ? literal(prompt.intent_stage) : 'not classified',
        prompt.shape ? literal(prompt.shape) : 'not classified')));
  }
  lines.push('', 'Review representativeness and confirm or replace questions using `set_prompts` in your MCP client before authorizing a scan.',
    'Row numbers are for review only; use JSON for stored question IDs. No advisory result establishes scan readiness.', '');
  return lines.join('\n');
}

function renderCitationPageReview(
  citations: Pick<z.infer<typeof citationsSchema>, 'citations' | 'total_matching_rows' | 'has_more'>,
  scope: z.infer<typeof summarySchema>['scope'],
  firstPage = true,
): string[] {
  const rows = citations.citations;
  const heading = ['', '### Citation review: exported page only', ''];
  if (!rows || rows.some((item) => item.measurement_mode === undefined || item.response_id === undefined ||
      item.citation_type === undefined || item.cited_url === undefined || item.url_source === undefined ||
      item.url_redacted === undefined)) {
    return [...heading, 'Individual citation provenance unavailable in this saved bundle. No page counts inferred.'];
  }
  if (rows.length > citations.total_matching_rows ||
      (firstPage && citations.has_more !== (rows.length < citations.total_matching_rows)) ||
      new Set(rows.map((item) => item.response_id)).size !== rows.length ||
      rows.some((item) => !scope.engines.includes(item.engine) ||
        (scope.measurement_mode !== undefined && scope.measurement_mode !== item.measurement_mode) ||
        ((item.url_source === null) !== (item.cited_url === null)) ||
        (item.url_source === null && item.url_redacted))) {
    throw new Error('Inconsistent saved citation page evidence');
  }
  const lines = [...heading, 'Exported rows: ' + rows.length + ' of ' + citations.total_matching_rows +
    ' matching rows in the selected window. Counts describe only this page, not all successful responses or a citation rate.',
    'Citation type and displayed brand URL provenance are separate: a recorded link flag does not guarantee a displayed URL. Provider-source and answer-text URLs are stored observations, not independently verified links. Redacted URLs may not be navigable.'];
  if (rows.length === 0) return [...lines, 'No matching rows on the exported page; this does not establish zero visibility.'];
  const groups = new Map<string, { engine: string; mode: string; mentionOnly: number; mentionLink: number;
    linkOnly: number; provider: number; answer: number; noUrl: number; redacted: number }>();
  for (const item of rows) {
    const requestMode = item.measurement_mode!;
    const key = JSON.stringify([item.engine, requestMode]);
    const group = groups.get(key) ?? { engine: item.engine, mode: requestMode, mentionOnly: 0, mentionLink: 0,
      linkOnly: 0, provider: 0, answer: 0, noUrl: 0, redacted: 0 };
    if (item.citation_type === 'mention_without_link') group.mentionOnly++;
    else if (item.citation_type === 'mention_with_link') group.mentionLink++;
    else group.linkOnly++;
    if (item.url_source === 'provider_source') group.provider++;
    else if (item.url_source === 'answer_text') group.answer++;
    else group.noUrl++;
    if (item.url_redacted) group.redacted++;
    groups.set(key, group);
  }
  lines.push('', '| Engine | Request mode | Mention only | Mention + link flag | Link flag only | Provider-source URL | Answer-text URL | No displayed URL | Redacted URL |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const group of [...groups.values()].sort((a, b) => a.engine.localeCompare(b.engine) || a.mode.localeCompare(b.mode))) {
    lines.push(row(literal(group.engine), literal(group.mode.replace('_', ' ')), group.mentionOnly, group.mentionLink,
      group.linkOnly, group.provider, group.answer, group.noUrl, group.redacted));
  }
  return lines;
}

// A standalone page may be a continuation or the final page. Its row count
// alone cannot establish that earlier pages were captured or reviewed.
export function renderSavedCitationPage(input: unknown): string {
  const { evidence, fromAudit, synthetic } = savedCitationInput(input);
  const page = savedCitationPageSchema.parse(evidence);
  const engines = page.engine_scope.requested_engines;
  const count = page.citations.length;
  if (new Set(engines).size !== engines.length || count > page.limit || count > page.total_matching_rows ||
      page.has_more !== (page.next_cursor !== null) ||
      (page.has_more && (count === 0 || count >= page.total_matching_rows)) ||
      (fromAudit && page.has_more !== (count < page.total_matching_rows))) {
    throw new Error('Inconsistent saved citation page evidence');
  }
  return [
    '# Saved citation page review',
    '',
    ...(synthetic ? [syntheticCitationNotice, ''] : []),
    'Stored evidence only; not a fresh scan or independent verification. Verify the input provenance before sharing.',
    'Selected window: ' + page.days + ' days; engines: ' + engines.join(', ') +
      '; request mode: ' + (page.measurement_mode_filter?.replace('_', ' ') ?? 'all') + '.',
    describeCitationScope(page),
    'More pages recorded: ' + (page.has_more ? 'yes' : 'no') + '. This review covers this page, not all matching rows; use the private JSON output for individual evidence' + (synthetic ? '.' : ' and any continuation cursor.'),
    ...(fromAudit ? ['Reviewing the embedded first page from the saved audit, not a new database read.'] : []),
    ...(synthetic ? ['Synthetic evidence cannot be continued using a real brand database.'] : []),
    ...renderCitationPageReview(page, { engines, measurement_mode: page.measurement_mode_filter ?? undefined }, fromAudit),
    '',
  ].join('\n');
}

type SourceWindow = Pick<z.infer<typeof citationsSchema>, 'source_observation_coverage' | 'top_sources'>;

function renderRankedSourceAttribution(citations: SourceWindow, engines: readonly string[]): string[] {
  const lines: string[] = [];
  const attributionRows: string[] = [];
  let unavailable = 0;
  for (const source of citations.top_sources) {
    const { per_engine_citation_count: counts, per_engine_distinct_prompt_count: prompts,
      per_engine_last_observed_at: dates } = source;
    if (!counts || !prompts || !dates) {
      unavailable++;
      continue;
    }
    const entries = Object.entries(counts);
    if (entries.length === 0 || entries.length !== Object.keys(prompts).length ||
        entries.length !== Object.keys(dates).length ||
        entries.reduce((sum, [, count]) => sum + count, 0) !== source.citation_count) {
      throw new Error('Inconsistent saved source attribution');
    }
    for (const [engine, count] of entries.sort(([a], [b]) => a.localeCompare(b))) {
      const coverage = citations.source_observation_coverage.per_engine.filter((item) => item.engine === engine);
      const [observed] = coverage;
      if (!engines.includes(engine) || coverage.length !== 1 ||
          !Object.hasOwn(prompts, engine) || !Object.hasOwn(dates, engine) ||
          prompts[engine] > count || count > observed.observations_with_rankable_sources ||
          observed.observations_with_rankable_sources > observed.successful_observation_count) {
        throw new Error('Inconsistent saved source attribution');
      }
      attributionRows.push(row(literal(source.domain), literal(engine),
        count + '/' + observed.successful_observation_count, prompts[engine], literal(dates[engine])));
    }
  }
  if (attributionRows.length > 0) {
    lines.push('', '### Ranked source attribution by engine', '',
      'Each row counts successful stored responses listing the domain once, over all successful responses on that engine in the selected window. Prompt counts use distinct stored IDs, not unique wording. Only observed domain-engine pairs are listed; omitted pairs are not proof of absence. Capture times and counts are not independently verified citations.',
      '', '| Source domain | Engine | Responses listing domain / successful responses | Distinct prompt IDs | Last stored observation (UTC) |',
      '| --- | --- | ---: | ---: | --- |', ...attributionRows);
  }
  if (unavailable > 0) lines.push('', 'Engine-level source attribution unavailable for ' + unavailable + ' ranked domain(s) in this saved bundle. No engine counts inferred.');
  return lines;
}

// Review the full-window ranking carried in any saved citation page, without
// treating its paginated brand rows as the source observation denominator.
export function renderSavedSourceWindow(input: unknown): string {
  const { evidence, fromAudit, synthetic } = savedCitationInput(input);
  const window = savedSourceWindowSchema.parse(evidence);
  const engines = window.engine_scope.requested_engines;
  const coverage = window.source_observation_coverage.per_engine;
  const sources = window.top_sources;
  const target = window.ranked_source_domain_filter;
  const match = window.ranked_source_domain_match_found;
  const domainValid = (domain: string) => normalizeDomainInput(domain) === domain;
  const withSourcesTotal = coverage.reduce((sum, item) => sum + item.observations_with_rankable_sources, 0);
  if (new Set(engines).size !== engines.length || coverage.length !== engines.length ||
      new Set(coverage.map(({ engine }) => engine)).size !== engines.length ||
      coverage.some(({ engine, successful_observation_count: total, observations_with_rankable_sources: withSources,
        with_rankable_sources_percent: share }) => !engines.includes(engine as typeof engines[number]) || withSources > total ||
        share !== (total ? Math.round(1000 * withSources / total) / 10 : null)) ||
      (window.total_source_domains === 0) !== (withSourcesTotal === 0) ||
      new Set(sources.map(({ domain }) => domain)).size !== sources.length ||
      sources.some(({ domain, citation_count }) => !domainValid(domain) || citation_count < 1 ||
        citation_count > withSourcesTotal)) {
    throw new Error('Inconsistent saved source window');
  }
  if (target === null) {
    if (match || sources.length !== Math.min(window.top_sources_limit, window.total_source_domains) ||
        window.top_sources_truncated !== (window.total_source_domains > window.top_sources_limit)) {
      throw new Error('Inconsistent saved source ranking');
    }
  } else if (!domainValid(target) || window.top_sources_truncated || sources.length !== (match ? 1 : 0) ||
      (match && (window.total_source_domains < 1 || sources[0].domain !== target))) {
    throw new Error('Inconsistent saved source lookup');
  }
  const lines = [
    '# Saved source-window review', '',
    ...(synthetic ? [syntheticCitationNotice, ''] : []),
    ...(fromAudit ? ['Reviewing the source window embedded in the saved audit, not a new database read.'] : []),
    'Stored evidence only, not a fresh scan. Verify input provenance. Source domains and aggregate counts may be private; review before sharing. Provider-listed sources are not independently verified citations.',
    'Selected window: ' + window.days + ' days; engines: ' + engines.join(', ') +
      '; request mode: ' + (window.measurement_mode_filter?.replace('_', ' ') ?? 'all') + '.',
    describeCitationScope(window),
    'These aggregates describe the full selected stored window, not the individual citation page. Missing sources are not proof of absence or zero visibility.', '',
    '| Engine | Responses with sources / successful responses | Source availability |', '| --- | ---: | ---: |',
    ...coverage.map((item) => row(item.engine, item.observations_with_rankable_sources + '/' + item.successful_observation_count,
      item.with_rankable_sources_percent === null ? 'unmeasured' : percent(item.with_rankable_sources_percent))), '',
    target === null ? 'Ranked shortlist: ' + sources.length + ' of ' + window.total_source_domains + ' distinct stored source domains.' :
      'Exact domain lookup: ' + literal(target) + ' - ' + (match ? 'observed in the selected window.' : 'no stored match in the selected window.'),
    ...(target === null ? [] : ['All distinct stored source domains in the selected window: ' + window.total_source_domains + '. The lookup does not filter coverage or citation rows.']),
    ...(window.top_sources_truncated ? ['The ranked source list is bounded; additional domains were omitted.'] : []),
  ];
  if (sources.length) {
    lines.push('', '| Source domain | Response-domain observations |', '| --- | ---: |',
      ...sources.map((source) => row(literal(source.domain), source.citation_count)),
      ...renderRankedSourceAttribution(window, engines));
  }
  return [...lines, ''].join('\n');
}

// Use the same stored coverage assessment as JSON readiness. Do not infer
// credentials, scores, freshness or successful export from coverage alone.
export function renderAuditReadiness(readiness: Awaited<ReturnType<typeof collectAuditReadiness>>, synthetic = false): string {
  const { active_prompt_count: active, evidence_status: evidence, per_engine: engines,
    category_prompt_review_pending: pending, measurement_mode: mode } = readiness;
  const labels: Record<string, string> = {
    complete: 'Complete',
    partial: 'Partial',
    no_eligible_run: 'No eligible run',
    no_usable_active_prompts: 'No usable active responses',
    stale_identity: 'Stale identity',
    incompatible_mode: 'Incompatible mode',
  };
  const evidenceLabels: Record<string, string> = {
    no_active_prompts: 'No active questions',
    no_usable_observations: 'No usable observations',
    partial: 'Partial coverage',
    complete: 'Complete coverage',
  };
  const lines = [
    synthetic ? '# Synthetic audit readiness' : '# Stored audit readiness', '',
    synthetic ? '**Synthetic demonstration only. Not real brand coverage or client evidence. No provider calls or existing database access.**'
      : '**Stored coverage only. No provider calls or database changes.**', '',
    'Request mode: ' + (mode?.replace('_', ' ') ?? 'all'),
    'Active buyer questions: ' + active,
    'Category prompt review: ' + (pending ? 'pending' : 'not pending'),
    'Evidence status: ' + evidenceLabels[evidence], '',
    '| Engine | Coverage status | Usable / active questions | Missing | Latest eligible capture (UTC) | Settings warning |',
    '| --- | --- | ---: | ---: | --- | --- |',
    ...engines.map((engine) => row(
      literal(engine.engine), labels[engine.status],
      engine.status === 'incompatible_mode' ? 'unmeasured' : engine.usable_prompts + '/' + active,
      engine.missing_prompts ?? 'n/a',
      engine.refreshed_at ? literal(engine.refreshed_at) : 'n/a',
      engine.settings_warning ? 'yes' : 'no',
    )),
    '',
  ];
  if (readiness.capture_age_check) {
    const age = readiness.capture_age_check;
    const ageLabels: Record<string, string> = {
      within_limit: 'Within limit', too_old: 'Too old', unavailable: 'Unavailable', future_timestamp: 'Future timestamp',
    };
    lines.push('## Latest stored capture age', '',
      'Latest stored capture age limit: ' + age.max_age_hours + (age.max_age_hours === 1 ? ' hour' : ' hours') + '.',
      'Checked at (UTC): ' + age.checked_at,
      'Age check: ' + (age.all_within_limit ? 'passed' : 'blocked'), '',
      '| Engine | Latest timestamp age | Status |', '| --- | ---: | --- |',
      ...age.per_engine.map((engine) => row(literal(engine.engine),
        engine.latest_capture_age_ms === null ? 'n/a' : (engine.latest_capture_age_ms / 3_600_000).toFixed(2) + ' h',
        ageLabels[engine.status])), '', age.note, '');
  }
  lines.push('## Next steps', '');
  if (pending) lines.push('- Review the category questions before a new scan.');
  if (evidence === 'no_active_prompts') {
    lines.push('- Add or approve buyer questions before scanning.');
  } else if (evidence === 'no_usable_observations') {
    lines.push(synthetic ? '- The selected demo engines or mode have no usable fictional observations. Try chatgpt or claude.'
      : '- Use --check-config to review configured engines; it does not verify credentials.');
  } else if (evidence === 'partial') {
    lines.push('- Check the incomplete engines before interpreting or comparing scores.');
  } else if (evidence === 'complete' && readiness.capture_age_check?.all_within_limit !== false) {
    lines.push(synthetic ? '- Rehearse a synthetic export with --demo-report. A real audit requires its own stored observations and readiness check.'
      : '- Export stored evidence with --audit-report using the same scope after reviewing the warnings below.');
  }
  if (engines.some((engine) => engine.status === 'incompatible_mode')) {
    lines.push('- Select compatible engines or intentionally change the requested measurement mode. Do not compare unlike modes as equivalent.');
  }
  if (engines.some((engine) => engine.status === 'stale_identity' || engine.settings_warning)) {
    lines.push('- Review identity and settings changes before using older stored evidence.');
  }
  if (readiness.capture_age_check?.all_within_limit === false) {
    lines.push('- Review the old, missing or future-dated stored timestamps before exporting; check clock accuracy and authorize any needed new scan separately.');
  }
  lines.push('', 'Missing questions and incompatible modes are unmeasured, not zero visibility. Complete coverage does not guarantee fresh results, a completed prompt review or a successful export.',
    'Any new scan requires separate authorization and may incur provider charges.', '');
  return lines.join('\n');
}

function renderGapPriorities(gaps: z.infer<typeof gapsSchema>, scope: z.infer<typeof summarySchema>['scope']): string[] {
  const counts = new Map<string, { competitor: string; engine: string; mode: string; count: number; usable: number }>();
  const promptIds = new Set<string>();
  const responseIds = new Set<string>();
  const engineCounts = new Map<string, number>();
  const engineModes = new Map<string, string>();
  const inconsistent = () => new Error('Inconsistent saved content-gap evidence');
  for (const prompt of gaps.losing_prompt_evidence.prompts) {
    if (promptIds.has(prompt.prompt_id)) throw inconsistent();
    promptIds.add(prompt.prompt_id);
    const promptEngines = new Set<string>();
    for (const observation of prompt.observations) {
      const { engine, run_id, response_id, measurement_mode, competitors_mentioned } = observation;
      const coverage = gaps.observation_coverage.per_engine.filter((item) => item.engine === engine);
      const [observed] = coverage;
      const receipt = JSON.stringify([run_id, response_id]);
      const engineCount = (engineCounts.get(engine) ?? 0) + 1;
      if (!scope.engines.includes(engine) || coverage.length !== 1 || observed.run_id !== run_id ||
          engineCount > observed.usable_prompt_count || promptEngines.has(engine) || responseIds.has(receipt) ||
          (scope.measurement_mode !== undefined && scope.measurement_mode !== measurement_mode) ||
          (engineModes.has(engine) && engineModes.get(engine) !== measurement_mode) ||
          new Set(competitors_mentioned).size !== competitors_mentioned.length) throw inconsistent();
      promptEngines.add(engine);
      responseIds.add(receipt);
      engineCounts.set(engine, engineCount);
      engineModes.set(engine, measurement_mode);
      for (const competitor of competitors_mentioned) {
        const key = JSON.stringify([competitor, engine, measurement_mode]);
        const existing = counts.get(key);
        if (existing) existing.count++;
        else counts.set(key, { competitor, engine, mode: measurement_mode, count: 1, usable: observed.usable_prompt_count });
      }
    }
  }
  const summary = gaps.loss_summary;
  const fullReview = ['', '## Full observed content-gap scope', ''];
  if (summary === undefined) {
    fullReview.push('Full observed loss counts unavailable in this saved bundle. The shortlist is not a full loss count.');
  } else {
    const measured = gaps.observation_coverage.per_engine.filter(({ usable_prompt_count }) => usable_prompt_count > 0);
    const summarizedEngines = new Set(summary.per_engine.map(({ engine }) => engine));
    const distinctCompetitors = new Set([...counts.values()].map(({ competitor }) => competitor));
    if (summary.shortlisted_prompt_count !== promptIds.size ||
        summary.total_losing_prompt_count !== summary.shortlisted_prompt_count + summary.omitted_prompt_count ||
        summary.total_losing_prompt_count > summary.total_losing_observation_count ||
        summary.total_losing_observation_count !== summary.per_engine.reduce((total, item) => total + item.losing_prompt_count, 0) ||
        summary.configured_competitor_count < distinctCompetitors.size ||
        (summary.configured_competitor_count === 0 && summary.total_losing_prompt_count > 0) ||
        summarizedEngines.size !== summary.per_engine.length || summary.per_engine.length !== measured.length) throw inconsistent();
    for (const item of summary.per_engine) {
      const matching = measured.filter(({ engine }) => engine === item.engine);
      const shortlisted = engineCounts.get(item.engine) ?? 0;
      if (!scope.engines.includes(item.engine) || matching.length !== 1 ||
          matching[0].usable_prompt_count !== item.usable_prompt_count ||
          item.losing_prompt_count > Math.min(item.usable_prompt_count, summary.total_losing_prompt_count) ||
          item.losing_prompt_count < shortlisted || item.losing_prompt_count > shortlisted + summary.omitted_prompt_count) throw inconsistent();
    }
    if (summary.configured_competitor_count === 0) {
      fullReview.push('No tracked competitors are configured; competitive losses cannot be assessed.');
    } else if (summary.per_engine.length === 0) {
      fullReview.push('No usable selected-engine observations; competitive losses are unmeasured.');
    } else {
      fullReview.push('Full observed competitor-only losses: ' + summary.total_losing_prompt_count + ' distinct buyer question' + (summary.total_losing_prompt_count === 1 ? '' : 's') + '; ' + summary.total_losing_observation_count + ' prompt-engine observation' + (summary.total_losing_observation_count === 1 ? '' : 's') + '.',
        'Shortlisted questions: ' + summary.shortlisted_prompt_count + '. Omitted questions: ' + summary.omitted_prompt_count + '. These are recorded eligible observations, not proof of market-wide losses or verified citations. Unmeasured engines are omitted.',
        '', '| Engine | Full observed losses | Latest usable questions |', '| --- | ---: | ---: |',
        ...summary.per_engine.map((item) => row(literal(item.engine), item.losing_prompt_count, item.usable_prompt_count)));
    }
  }
  if (counts.size === 0) return fullReview;
  const ranked = [...counts.values()].sort((a, b) => b.count - a.count ||
    a.competitor.localeCompare(b.competitor) || a.engine.localeCompare(b.engine) || a.mode.localeCompare(b.mode));
  return [...fullReview, '', '## Competitor-only question review', '',
    'Prioritize the rows with more observed competitor-only questions. Counts use the bounded shortlist only; not a full loss count or loss rate. Latest usable questions counts all usable active questions in the latest eligible run for that engine, not the shortlist size. One question may list several competitors and engines; do not sum rows as unique questions. Missing rows do not establish absence, and mentions are not verified citations.',
    '', '| Competitor | Engine | Request mode | Shortlisted questions | Latest usable questions |',
    '| --- | --- | --- | ---: | ---: |',
    ...ranked.map((item) => row(literal(item.competitor), literal(item.engine), item.mode.replace('_', ' '), item.count, item.usable))];
}

export function renderAuditMarkdown(bundle: unknown): string {
  const { synthetic, scope, readiness_gate: readinessGate, visibility, comparison, citations, content_gaps: gaps, history } = summarySchema.parse(bundle);
  const domain = literal(visibility.brand.domain);
  const uncertainty = visibility.score_uncertainty;
  const lines = [
    synthetic ? '# Synthetic AI visibility summary' : '# Stored AI visibility summary',
    '',
    synthetic
      ? '**Synthetic demonstration only: not real AI visibility measurements. Do not use in a client audit.**'
      : '**Stored observations only, not a fresh scan. Review before sharing.**',
    '',
    'Provider-listed sources and brand mentions are not independently verified citations or rankings.',
    'This summary omits raw prompts, answer excerpts, source URLs and record IDs. Use the JSON report for traceable evidence.',
    'Selected engines: ' + scope.engines.map(literal).join(', ') + '.',
    ...(scope.measurement_mode === undefined ? [] : ['Selected request mode: ' + scope.measurement_mode + '. Other modes are outside the audit scope, not zero visibility.']),
    'Latest visibility and content gaps use the latest eligible runs, even outside the selected historical evidence window.',
    ...(readinessGate === undefined ? [] : [
      '', '## Recorded export readiness', '',
      'Recorded export readiness gate: passed (reported by the evidence file; not independently verified or rechecked).',
      'Checked at (UTC): ' + readinessGate.checked_at + '.',
      'Required complete active-question coverage, no pending category prompt review and no selected engine settings warning.',
      'Capture age limit: ' + (readinessGate.max_capture_age_hours === null ? 'not required' : readinessGate.max_capture_age_hours + (readinessGate.max_capture_age_hours === 1 ? ' hour' : ' hours')) + '.',
      'This does not establish current readiness, the age of every answer, provider freshness or citation accuracy.',
    ]),
    '',
    '## Latest visibility: ' + domain,
    '',
    'Observed score: **' + visibility.overall_score + '/100** across measured engines only.',
    'Possible complete-sample range: ' + uncertainty.minimum + '-' + uncertainty.maximum + '/100 within measured engines; not a confidence interval or forecast.',
    'Active buyer questions: ' + visibility.prompt_set_scope.active_prompt_count + '.',
    '',
    '| Engine | Request mode | Observed score / 100 | Usable / expected prompts | Possible range | Last observation (UTC) |',
    '| --- | --- | ---: | ---: | ---: | --- |',
  ];
  for (const engine of visibility.per_engine) {
    const range = uncertainty.by_engine.find((item) => item.engine === engine.engine);
    if (!range) throw new Error('Missing uncertainty bounds for measured engine');
    lines.push(row(literal(engine.engine), engine.measurement_mode.replace('_', ' '), engine.score,
      engine.coverage.usable_prompts + '/' + engine.coverage.expected_prompts,
      range.minimum + '-' + range.maximum, literal(engine.refreshed_at)));
  }
  if (visibility.unmeasured_engine_reasons.length > 0) {
    lines.push('', 'Unmeasured engines (not zero visibility): ' +
      visibility.unmeasured_engine_reasons.map(({ engine, reason }) => literal(engine) + ' (' + literal(reason.replace(/_/g, ' ')) + ')').join('; ') + '.');
  }
  if (visibility.freshness.mixed_age_warning) lines.push('', 'Caution: engine observations have different ages.');
  if (visibility.freshness.cadence_overdue_warning) lines.push('', 'Caution: stored observations exceed the configured refresh cadence.');
  if (visibility.configuration_comparability.historical_settings_warning) lines.push('', 'Caution: some scans predate brand settings updates.');
  lines.push('', 'Search-requested and model-only results describe request modes, not proof of a search or a citation.',
    'Google AI surfaces, where represented, sample US location and English interface.',
    '', '## Weekly visibility history (' + history.days + ' UTC calendar days)', '',
    'Current identity and active buyer questions only. Weeks start on Monday (UTC), and the first and last weeks may be partial. Scores use stored successful responses within each week and request mode.',
    'Missing weeks, engines and modes are unmeasured, not zero. Different sample sizes, prompt rosters and request modes limit comparisons.',
    '', '| Week starting (UTC) | Engine | Request mode | Mentions / usable responses | Score / 100 |',
    '| --- | --- | --- | ---: | ---: |');
  let historyRows = 0;
  for (const [week, engines] of Object.entries(history.measurement_scope.by_bucket)) {
    for (const [engine, modes] of Object.entries(engines)) {
      for (const requestMode of ['search_requested', 'model_only'] as const) {
        const counts = modes[requestMode];
        if (counts === null) continue;
        lines.push(row(literal(week), literal(engine), requestMode.replace('_', ' '),
          counts.brand_mentions + '/' + counts.usable_prompts, counts.score));
        historyRows++;
      }
    }
  }
  if (historyRows === 0) lines.push('', 'No eligible historical measurements in this window.');
  if (history.measurement_scope.mixed_mode_engines.length > 0) lines.push('', 'Request modes differ for: ' + history.measurement_scope.mixed_mode_engines.map(literal).join(', ') + '. Do not treat different modes as a like-for-like trend.');
  if (history.prompt_set_comparability.changed_engines.length > 0) lines.push('', 'Recorded prompt rosters changed for: ' + history.prompt_set_comparability.changed_engines.map(literal).join(', ') + '.');
  if (history.prompt_set_comparability.insufficient_evidence_engines.length > 0) lines.push('', 'Prompt roster comparability unverified for: ' + history.prompt_set_comparability.insufficient_evidence_engines.map(literal).join(', ') + '.');
  lines.push('', '## Competitor comparison (' + comparison.days + '-day stored window)', '');
  if (comparison.observation_coverage.status === 'not_compared') {
    lines.push('Not compared: no competitors configured.');
  } else if (comparison.observation_coverage.status === 'no_observations') {
    lines.push('Not measured: no eligible successful observations in this window.');
  } else {
    const total = comparison.your_mentions + comparison.competitors.reduce((sum, item) => sum + item.mentions, 0);
    lines.push('Successful observations: ' + comparison.observation_coverage.successful_responses + '. Total compared mentions: ' + total + '.',
      'Share is a fraction of compared mentions, not of responses. Co-mentions count for each target; no mentions means share is not applicable.',
      'Historical competitor tracking may differ from the current roster; a zero may mean the competitor was not tracked.',
      '', '| Target | Mentions | Mention share |', '| --- | ---: | ---: |',
      row(domain + ' (tracked brand)', comparison.your_mentions, percent(total === 0 ? null : comparison.your_share_of_voice_pct)));
    for (const competitor of comparison.competitors) {
      lines.push(row(literal(competitor.domain), competitor.mentions, percent(total === 0 ? null : competitor.share_of_voice_pct)));
    }
    lines.push('', '| Engine | Target | Successful responses | Total compared mentions | Target mentions | Mention share | Responses with competitor, without brand |',
      '| --- | --- | ---: | ---: | ---: | ---: | ---: |');
    for (const engine of comparison.per_engine_comparison) {
      lines.push(row(literal(engine.engine), domain + ' (tracked brand)', engine.successful_responses, engine.total_mentions,
        engine.your_mentions, percent(engine.your_share_of_voice_pct), 'n/a'));
      for (const competitor of engine.competitors) {
        lines.push(row(literal(engine.engine), literal(competitor.domain), engine.successful_responses, engine.total_mentions,
          competitor.mentions, percent(competitor.share_of_voice_pct), competitor.responses_where_brand_absent));
      }
    }
  }
  lines.push('', '## Source evidence (' + citations.days + '-day stored window)', '',
    describeCitationScope(citations),
    'Coverage measures successful responses containing at least one rankable stored source, not a brand visibility score.',
    '', '| Engine | Responses with sources / successful responses | Source availability |', '| --- | ---: | ---: |');
  for (const engine of citations.source_observation_coverage.per_engine) {
    lines.push(row(literal(engine.engine), engine.observations_with_rankable_sources + '/' + engine.successful_observation_count,
      engine.with_rankable_sources_percent === null ? 'unmeasured' : percent(engine.with_rankable_sources_percent)));
  }
  lines.push('', 'Distinct stored source domains: ' + citations.total_source_domains + '. Matching citation rows: ' + citations.total_matching_rows + '.');
  if (citations.top_sources.length > 0) {
    lines.push('', '| Ranked source domain | Response-domain observations |', '| --- | ---: |');
    for (const source of citations.top_sources) lines.push(row(literal(source.domain), source.citation_count));
    lines.push(...renderRankedSourceAttribution(citations, scope.engines));
  }
  if (citations.top_sources_truncated) lines.push('', 'The ranked source list is bounded; additional domains were omitted.');
  lines.push(...renderCitationPageReview(citations, scope));
  if (citations.has_more) {
    const compatibleScope = citations.identity_filter?.selection === 'current_identity_only' &&
      citations.prompt_set_scope?.selection === 'active_only' && Boolean(citations.next_cursor);
    lines.push('', synthetic
      ? 'The JSON citation page is incomplete. Synthetic evidence cannot be continued using a real brand database.'
      : compatibleScope
        ? 'The JSON citation page is incomplete; use `--citation-page BRAND_ID --cursor CURSOR` with the original audit engines, days and request mode to retrieve further rows.'
        : 'The JSON citation page is incomplete. The saved scope or cursor cannot establish a compatible continuation; inspect the original JSON before attempting to retrieve more rows.');
  }
  const gapCount = gaps.losing_prompt_evidence.prompts.length;
  lines.push(...renderGapPriorities(gaps, scope));
  lines.push('', '## Review priorities', '',
    '- Review measurement scope, dates and missing prompt slots before comparing engines. A rescan requires explicit authorization and may incur provider charges.',
    '- Competitor-only loss shortlist: ' + gapCount + ' buyer question' + (gapCount === 1 ? '' : 's') + ' in the latest eligible observations (bounded, not a full loss count). Inspect their exact stored evidence in the JSON report before planning content.',
    '- Verify any source claim independently before quoting it; provider-listed domains alone do not prove a live link or citation.',
    '');
  return lines.join('\n');
}
