import assert from 'node:assert/strict';
import test from 'node:test';
import { compareAuditReports, renderAuditComparison, reviewAuditReportQuestions } from '../../src/core/audit-comparison.js';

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

test('private question review identifies edits, additions and removals without changing the public comparison', () => {
  const prior = bundle();
  prior.prompt_roster.prompts.push({ id: 'unchanged-id', text: 'unchanged private text' });
  prior.prompt_roster.count = prior.visibility.prompt_set_scope.active_prompt_count = 3;
  const next = structuredClone(prior);
  next.prompt_roster.prompts = [
    { id: 'unchanged-id', text: 'unchanged private text' },
    { id: 'secret-prompt-1', text: 'edited private question' },
    { id: 'new-id', text: 'private question two' },
  ];
  const review = reviewAuditReportQuestions(prior, next);
  assert.equal(review.synthetic, false);
  assert.deepEqual(review.prompt_roster_comparison, { status: 'changed', baseline_count: 3, follow_up_count: 3,
    unchanged: 1, edited: 1, added: 1, removed: 1 });
  assert.deepEqual(review.changes, {
    added: [{ id: 'new-id', text: 'private question two' }],
    edited: [{ id: 'secret-prompt-1', baseline_text: 'private question one', follow_up_text: 'edited private question' }],
    removed: [{ id: 'secret-prompt-2', text: 'private question two' }],
  });
  assert.doesNotMatch(JSON.stringify(review), /unchanged private text|unchanged-id/);
  const comparison = compareAuditReports(prior, next);
  assert.deepEqual(comparison.prompt_roster_comparison, review.prompt_roster_comparison);
  assert.doesNotMatch(JSON.stringify(comparison), /secret-prompt|private question|new-id/);
  assert.equal(comparison.rows[0].change_pp, null);
  const reordered = structuredClone(prior);
  reordered.prompt_roster.prompts.reverse();
  assert.deepEqual(reviewAuditReportQuestions(prior, reordered).changes, { added: [], edited: [], removed: [] });
  const { prompt_roster: _, ...legacy } = next;
  assert.equal(reviewAuditReportQuestions(prior, legacy).changes, null);
  assert.equal(reviewAuditReportQuestions(prior, legacy).prompt_roster_comparison.status, 'unavailable');
  assert.throws(() => reviewAuditReportQuestions(prior, { ...next, synthetic: true }));
  const invalid = structuredClone(next);
  invalid.prompt_roster.prompts[1].id = invalid.prompt_roster.prompts[0].id;
  assert.throws(() => reviewAuditReportQuestions(prior, invalid));
});

function withSourceWindow(report = bundle(), days = 30) {
  return {
    ...report,
    scope: { ...report.scope, comparison_and_citation_days: days, citation_current_identity_only: true },
    citations: {
      brand_id: report.scope.brand_id, days, measurement_mode_filter: null,
      engine_scope: { selection: 'selected', requested_engines: [...report.scope.engines] },
      identity_filter: { selection: 'current_identity_only', applied: false },
      prompt_set_scope: { selection: 'active_only' },
      source_observation_coverage: { per_engine: [
        { engine: 'chatgpt', successful_observation_count: 3, observations_with_rankable_sources: 1, with_rankable_sources_percent: 33.3 },
        { engine: 'claude', successful_observation_count: 0, observations_with_rankable_sources: 0, with_rankable_sources_percent: null as number | null },
      ] },
      top_sources: [{ domain: 'private-source.example', url: 'https://private-source.example/secret' }],
    },
  };
}

test('compares overall visibility only across the same fully comparable engine cohort', () => {
  const prior = bundle(50);
  const next = bundle(100, '2026-12-11T00:00:00.000Z');
  for (const report of [prior, next]) {
    report.scope.engines.push('gemini');
    report.visibility.per_engine.push(
      { ...report.visibility.per_engine[0], engine: 'claude', score: 50, measurement_mode: 'model_only' },
      { ...report.visibility.per_engine[0], engine: 'gemini', score: 0 },
    );
  }
  next.scope.engines.reverse();
  assert.deepEqual(compareAuditReports(prior, next).overall_visibility_comparison, {
    assessment: 'comparable_stored_samples', engines: ['chatgpt', 'claude', 'gemini'],
    baseline_score: 33, follow_up_score: 50, change_pp: 17,
  });
  assert.match(renderAuditComparison(prior, next), /33\/100.*50\/100.*\+17 pp/);
  const noChange = structuredClone(prior);
  for (const row of noChange.visibility.per_engine) row.refreshed_at = '2026-12-11T00:00:00.000Z';
  assert.equal(compareAuditReports(prior, noChange).overall_visibility_comparison.change_pp, 0);

  for (const mutate of [
    (report: typeof next) => { report.visibility.per_engine.pop(); },
    (report: typeof next) => { report.visibility.per_engine[0].refreshed_at = prior.visibility.per_engine[0].refreshed_at; },
    (report: typeof next) => { report.visibility.per_engine[0].measurement_mode = 'model_only'; },
    (report: typeof next) => { report.prompt_roster.prompts[0].text = 'Changed private question'; },
    (report: typeof next) => { report.visibility.configuration_comparability.historical_settings_warning = true; },
    (report: typeof next) => { report.visibility.per_engine[0].coverage = { usable_prompts: 1, expected_prompts: 2, partial: true }; },
  ]) {
    const blocked = structuredClone(next);
    mutate(blocked);
    assert.deepEqual(compareAuditReports(prior, blocked).overall_visibility_comparison, {
      assessment: 'noncomparable_engine_samples', engines: ['chatgpt', 'claude', 'gemini'],
      baseline_score: null, follow_up_score: null, change_pp: null,
    });
  }
  const differentScope = structuredClone(next);
  differentScope.scope.engines = ['chatgpt', 'claude'];
  differentScope.visibility.per_engine.pop();
  assert.deepEqual(compareAuditReports(prior, differentScope).overall_visibility_comparison, {
    assessment: 'engine_scope_differs', engines: ['chatgpt', 'claude', 'gemini'],
    baseline_score: null, follow_up_score: null, change_pp: null,
  });
  assert.match(renderAuditComparison(prior, differentScope), /Overall visibility comparison: unavailable.*engine scopes differ/);
});

test('compares recorded request-mode cohorts separately without relaxing the overall gate', () => {
  const prior = bundle(50);
  const next = bundle(100, '2026-12-11T00:00:00.000Z');
  for (const report of [prior, next]) {
    report.visibility.per_engine.push({ ...report.visibility.per_engine[0],
      engine: 'claude', measurement_mode: 'model_only', score: 50 });
  }
  next.visibility.per_engine[1].coverage = { usable_prompts: 1, expected_prompts: 2, partial: true };
  const result = compareAuditReports(prior, next);
  assert.equal(result.overall_visibility_comparison.change_pp, null);
  assert.deepEqual(result.measurement_mode_comparisons, {
    unclassified_engines: [],
    search_requested: { assessment: 'comparable_stored_samples', engines: ['chatgpt'],
      baseline_score: 50, follow_up_score: 100, change_pp: 50 },
    model_only: { assessment: 'noncomparable_engine_samples', engines: ['claude'],
      baseline_score: null, follow_up_score: null, change_pp: null },
  });
  assert.match(renderAuditComparison(prior, next), /\| search_requested \| chatgpt \| 50\/100 \| 100\/100 \| \+50 pp \|/);
  assert.match(renderAuditComparison(prior, next), /\| model_only \| claude \| n\/a \| n\/a \| n\/a \|/);

  const switched = structuredClone(next);
  switched.visibility.per_engine[1].measurement_mode = 'search_requested';
  const switchedResult = compareAuditReports(prior, switched).measurement_mode_comparisons;
  assert.equal(switchedResult.search_requested.change_pp, null);
  assert.equal(switchedResult.model_only.change_pp, null);
  assert.deepEqual(switchedResult.search_requested.engines, ['chatgpt', 'claude']);
  assert.deepEqual(switchedResult.model_only.engines, ['claude']);

  const missing = structuredClone(next);
  missing.visibility.per_engine.pop();
  const unknown = compareAuditReports(prior, missing).measurement_mode_comparisons;
  assert.deepEqual(unknown.unclassified_engines, ['claude']);
  assert.equal(unknown.search_requested.assessment, 'unclassified_engine_modes');
  assert.equal(unknown.search_requested.change_pp, null);
  assert.equal(unknown.model_only.change_pp, null);
  assert.match(renderAuditComparison(prior, missing), /Unclassified selected engines: claude/);

  const selectedPrior = { ...bundle(50), scope: { brand_id: 'private-brand-id', engines: ['chatgpt', 'claude'], active_prompts_only: true, measurement_mode: 'search_requested' } };
  const selectedNext = { ...selectedPrior, visibility: { ...selectedPrior.visibility, per_engine: [{ ...selectedPrior.visibility.per_engine[0], refreshed_at: '2026-12-11T00:00:00.000Z' }] } };
  const filtered = compareAuditReports(selectedPrior, selectedNext).measurement_mode_comparisons;
  assert.deepEqual(filtered.unclassified_engines, []);
  assert.equal(filtered.search_requested.assessment, 'noncomparable_engine_samples');
  assert.equal(filtered.model_only.assessment, 'no_engines_in_mode');
  assert.equal(filtered.model_only.change_pp, null);
});

test('shows source availability side by side without interpreting rolling windows as deltas', () => {
  const prior = withSourceWindow();
  const next = withSourceWindow(bundle(100, '2026-12-11T00:00:00.000Z'), 14);
  next.citations.identity_filter.applied = true;
  next.citations.source_observation_coverage.per_engine[0] = {
    engine: 'chatgpt', successful_observation_count: 4, observations_with_rankable_sources: 0, with_rankable_sources_percent: 0,
  };
  const comparison = compareAuditReports(prior, next);
  assert.equal(comparison.rows[0].change_pp, 50);
  assert.equal(comparison.source_window_context.baseline?.days, 30);
  assert.equal(comparison.source_window_context.follow_up?.days, 14);
  assert.deepEqual(comparison.source_window_context.follow_up?.per_engine[0], next.citations.source_observation_coverage.per_engine[0]);
  const markdown = renderAuditComparison(prior, next);
  assert.match(markdown, /Baseline: 30-day window; all request modes; identity boundary filter not applied/);
  assert.match(markdown, /Follow-up: 14-day window; all request modes; identity boundary filter applied/);
  assert.match(markdown, /\| chatgpt \| 1\/3 \(33\.3%\) \| 0\/4 \(0%\) \|/);
  assert.match(markdown, /\| claude \| unmeasured \| unmeasured \|/);
  assert.match(markdown, /no change or citation rate is inferred/);
  assert.doesNotMatch(markdown + JSON.stringify(comparison), /private-source|private-brand-id|secret-prompt|private question/);
});

test('preserves visibility comparisons when legacy or inconsistent source windows are unavailable', () => {
  const prior = withSourceWindow();
  const legacy = bundle(100, '2026-12-11T00:00:00.000Z');
  assert.equal(compareAuditReports(prior, legacy).source_window_context.follow_up, null);
  assert.match(renderAuditComparison(prior, legacy), /\| chatgpt \| 1\/3 \(33\.3%\) \| unavailable \|/);
  for (const mutate of [
    (report: ReturnType<typeof withSourceWindow>) => { report.citations.brand_id = 'foreign'; },
    (report: ReturnType<typeof withSourceWindow>) => { report.citations.days = 7; },
    (report: ReturnType<typeof withSourceWindow>) => { report.citations.engine_scope.requested_engines = ['chatgpt', 'chatgpt']; },
    (report: ReturnType<typeof withSourceWindow>) => { report.citations.source_observation_coverage.per_engine.pop(); },
    (report: ReturnType<typeof withSourceWindow>) => { report.citations.source_observation_coverage.per_engine[0].observations_with_rankable_sources = 4; },
    (report: ReturnType<typeof withSourceWindow>) => { report.citations.source_observation_coverage.per_engine[0].with_rankable_sources_percent = 50; },
    (report: ReturnType<typeof withSourceWindow>) => { report.citations.source_observation_coverage.per_engine[1].with_rankable_sources_percent = 0; },
  ]) {
    const invalid = withSourceWindow(legacy);
    mutate(invalid);
    const result = compareAuditReports(prior, invalid);
    assert.equal(result.source_window_context.follow_up, null);
    assert.equal(result.rows[0].change_pp, 50);
  }
});

test('compares newer full, same-roster observations without leaking private evidence', () => {
  const prior = bundle();
  const next = bundle(100, '2026-12-11T00:00:00.000Z');
  next.prompt_roster.prompts.reverse();
  const result = renderAuditComparison(prior, next);
  assert.match(result, /\| chatgpt \| 50\/100 .*\| 100\/100 .*\| \+50 pp \| comparable stored samples \|/);
  assert.match(result, /\| claude \| unmeasured \| unmeasured \| n\/a \| no paired measurements \|/);
  assert.doesNotMatch(result, /private-brand-id|secret-prompt|private question/);
  const measured = compareAuditReports(prior, next).rows.find((row) => row.engine === 'chatgpt');
  assert.equal(measured?.change_pp, 50);
  assert.equal(measured?.assessment, 'comparable_stored_samples');
  assert.deepEqual(compareAuditReports(prior, next).prompt_roster_comparison, {
    status: 'matching', baseline_count: 2, follow_up_count: 2,
    unchanged: 2, edited: 0, added: 0, removed: 0,
  });
});

test('diagnoses roster drift without exposing private prompt IDs or text or enabling a delta', () => {
  const prior = partialBundle(2, 5, '2026-12-10T00:00:00.000Z');
  const next = partialBundle(3, 5, '2026-12-11T00:00:00.000Z');
  next.prompt_roster.prompts[1].text = 'private edited question';
  next.prompt_roster.prompts[2] = { id: 'private-new-id', text: 'private new question' };
  const result = compareAuditReports(prior, next);
  assert.deepEqual(result.prompt_roster_comparison, {
    status: 'changed', baseline_count: 5, follow_up_count: 5,
    unchanged: 3, edited: 1, added: 1, removed: 1,
  });
  assert.equal(result.rows[0].change_pp, null);
  assert.equal(result.rows[0].possible_complete_sample_change_pp, null);
  assert.equal(result.rows[0].assessment, 'prompt_roster_changed_or_unavailable');
  const markdown = renderAuditComparison(prior, next);
  assert.match(markdown, /Active question roster: changed/);
  assert.match(markdown, /3 unchanged, 1 edited, 1 added, 1 removed/);
  assert.doesNotMatch(markdown + JSON.stringify(result), /private edited question|private new question|private-new-id|Question 0|private-brand-id/);
});

test('distinguishes empty, added, removed and unavailable roster evidence', () => {
  const prior = bundle();
  const empty = bundle();
  empty.prompt_roster.prompts = [];
  empty.prompt_roster.count = 0;
  empty.visibility.prompt_set_scope.active_prompt_count = 0;
  empty.visibility.per_engine = [];
  assert.deepEqual(compareAuditReports(empty, empty).prompt_roster_comparison, {
    status: 'empty', baseline_count: 0, follow_up_count: 0,
    unchanged: 0, edited: 0, added: 0, removed: 0,
  });
  assert.deepEqual(compareAuditReports(empty, prior).prompt_roster_comparison, {
    status: 'changed', baseline_count: 0, follow_up_count: 2,
    unchanged: 0, edited: 0, added: 2, removed: 0,
  });
  assert.deepEqual(compareAuditReports(prior, empty).prompt_roster_comparison, {
    status: 'changed', baseline_count: 2, follow_up_count: 0,
    unchanged: 0, edited: 0, added: 0, removed: 2,
  });
  const legacy = { ...prior, prompt_roster: undefined };
  assert.deepEqual(compareAuditReports(legacy, prior).prompt_roster_comparison, {
    status: 'unavailable', baseline_count: null, follow_up_count: 2,
    unchanged: null, edited: null, added: null, removed: null,
  });
  assert.match(renderAuditComparison(legacy, prior), /Active question roster: unavailable/);
  assert.match(renderAuditComparison(empty, empty), /Active question roster: empty/);
  assert.doesNotMatch(renderAuditComparison(legacy, prior), /0 unchanged, 0 edited/);
});

test('structured comparison distinguishes measured zero change, unavailable change and outside scope', () => {
  const prior = bundle(0);
  const next = bundle(0, '2026-12-11T00:00:00.000Z');
  next.scope.engines = ['chatgpt', 'gemini'];
  const result = compareAuditReports(prior, next);
  assert.equal(result.schema_version, 1);
  assert.equal(result.synthetic, false);
  assert.equal(result.scope, 'latest_eligible_visibility');
  assert.deepEqual(result.rows.find((row) => row.engine === 'chatgpt'), {
    engine: 'chatgpt',
    baseline: { status: 'measured', score: 0, usable_prompts: 2, expected_prompts: 2,
      measurement_mode: 'search_requested', refreshed_at: '2026-12-10T00:00:00.000Z' },
    follow_up: { status: 'measured', score: 0, usable_prompts: 2, expected_prompts: 2,
      measurement_mode: 'search_requested', refreshed_at: '2026-12-11T00:00:00.000Z' },
    change_pp: 0, assessment: 'comparable_stored_samples', possible_complete_sample_change_pp: null,
  });
  assert.deepEqual(result.rows.find((row) => row.engine === 'claude'), {
    engine: 'claude', baseline: { status: 'unmeasured' }, follow_up: { status: 'outside_scope' },
    change_pp: null, assessment: 'no_paired_measurements', possible_complete_sample_change_pp: null,
  });
  assert.deepEqual(result.rows.find((row) => row.engine === 'gemini')?.baseline, { status: 'outside_scope' });
  assert.doesNotMatch(JSON.stringify(result), /private-brand-id|secret-prompt|private question|brand\.example/);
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
    const row = compareAuditReports(prior, next).rows.find((item) => item.engine === 'chatgpt');
    assert.equal(row?.assessment, reason.replaceAll(' ', '_'));
    assert.equal(row?.change_pp, null);
    assert.equal(row?.possible_complete_sample_change_pp, null);
  }
  assert.match(renderAuditComparison(prior, { ...later(), prompt_roster: undefined }), /prompt roster changed or unavailable/);
});

test('diagnoses each recorded settings or identity blocker without changing delta eligibility', () => {
  const baseline = () => bundle();
  const followUp = () => bundle(100, '2026-12-11T00:00:00.000Z');
  const matching = compareAuditReports(baseline(), followUp());
  assert.deepEqual(matching.configuration_comparison, { status: 'matching_recorded_markers', reasons: [] });
  assert.equal(matching.rows[0].change_pp, 50);
  const cases = [
    ['baseline_historical_settings_warning', (a: ReturnType<typeof bundle>) => { a.visibility.configuration_comparability.historical_settings_warning = true; }, 'Baseline includes scans started before its recorded brand update'],
    ['follow_up_historical_settings_warning', (_a: ReturnType<typeof bundle>, b: ReturnType<typeof bundle>) => { b.visibility.configuration_comparability.historical_settings_warning = true; }, 'Follow-up includes scans started before its recorded brand update'],
    ['brand_update_marker_differs', (_a: ReturnType<typeof bundle>, b: ReturnType<typeof bundle>) => { b.visibility.configuration_comparability.brand_updated_at = '2026-12-02T00:00:00.000Z'; }, 'Recorded brand update markers differ'],
    ['identity_boundary_differs', (_a: ReturnType<typeof bundle>, b: ReturnType<typeof bundle>) => { b.visibility.identity_attribution.last_identity_change_at = '2026-12-03T00:00:00.000Z' as never; }, 'Recorded identity boundaries differ'],
  ] as const;
  for (const [reason, mutate, label] of cases) {
    const a = baseline();
    const b = followUp();
    mutate(a, b);
    const result = compareAuditReports(a, b);
    assert.deepEqual(result.configuration_comparison, { status: 'blocked', reasons: [reason] });
    assert.equal(result.rows[0].change_pp, null);
    assert.equal(result.rows[0].possible_complete_sample_change_pp, null);
    assert.equal(result.rows[0].assessment, 'settings_or_identity_changed_or_stale');
    assert.ok(renderAuditComparison(a, b).includes(label));
  }
  const a = baseline();
  const b = followUp();
  for (const [, mutate] of cases) mutate(a, b);
  // All independent reasons remain visible even if another row-level gate takes precedence.
  b.prompt_roster.prompts[0].text = 'changed private question';
  const result = compareAuditReports(a, b);
  assert.deepEqual(result.configuration_comparison, { status: 'blocked', reasons: cases.map(([reason]) => reason) });
  assert.equal(result.rows[0].assessment, 'prompt_roster_changed_or_unavailable');
  assert.equal(result.rows[0].change_pp, null);
  assert.doesNotMatch(JSON.stringify(result) + renderAuditComparison(a, b), /private-brand-id|changed private question|2026-12-02T|2026-12-03T/);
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
  assert.equal(compareAuditReports(prior, next).synthetic, true);
});

function partialBundle(hits: number, usable: number, observedAt: string) {
  const report = bundle(Math.round(100 * hits / usable), observedAt);
  const prompts = Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, text: `Question ${i}` }));
  report.prompt_roster = { ...report.prompt_roster, prompts, count: prompts.length };
  report.visibility.prompt_set_scope.active_prompt_count = prompts.length;
  report.visibility.per_engine[0].coverage = {
    usable_prompts: usable, expected_prompts: prompts.length, partial: usable < prompts.length,
  };
  return {
    ...report,
    visibility: {
      ...report.visibility,
      per_engine: [{ ...report.visibility.per_engine[0], prompts_appeared_in: hits, total_prompts: usable }],
    },
  };
}

test('reports bounded possible changes for matched partial samples, not observed deltas', () => {
  const prior = partialBundle(2, 2, '2026-12-10T00:00:00.000Z');
  const next = partialBundle(0, 4, '2026-12-11T00:00:00.000Z');
  const result = renderAuditComparison(prior, next);
  assert.match(result, /\| n\/a \| incomplete prompt coverage; possible complete-sample change: -100 to -20 pp \|/);
  assert.match(result, /not an observed delta or a confidence interval/);
  const row = compareAuditReports(prior, next).rows.find((item) => item.engine === 'chatgpt');
  assert.equal(row?.change_pp, null);
  assert.deepEqual(row?.possible_complete_sample_change_pp, { minimum: -100, maximum: -20 });
  assert.match(renderAuditComparison(prior, partialBundle(2, 4, '2026-12-11T00:00:00.000Z')),
    /possible complete-sample change: -60 to \+20 pp/);
  assert.match(renderAuditComparison(partialBundle(0, 4, '2026-12-10T00:00:00.000Z'),
    partialBundle(2, 2, '2026-12-11T00:00:00.000Z')),
    /possible complete-sample change: \+20 to \+100 pp/);
});

test('withholds partial-sample bounds without exact compatible count evidence', () => {
  const prior = partialBundle(2, 2, '2026-12-10T00:00:00.000Z');
  const next = () => partialBundle(0, 4, '2026-12-11T00:00:00.000Z');
  const changed = next();
  changed.prompt_roster.prompts[0].text = 'Changed question';
  const older = next();
  older.visibility.per_engine[0].refreshed_at = '2026-12-09T00:00:00.000Z';
  const mode = next();
  mode.visibility.per_engine[0].measurement_mode = 'model_only';
  const settings = next();
  settings.visibility.configuration_comparability.historical_settings_warning = true;
  const rosterMismatch = next();
  rosterMismatch.visibility.per_engine[0].coverage.expected_prompts = 6;
  const legacy = next();
  const { prompts_appeared_in: _hits, total_prompts: _total, ...legacyRow } = legacy.visibility.per_engine[0];
  for (const candidate of [changed, older, mode, settings, rosterMismatch,
    { ...legacy, visibility: { ...legacy.visibility, per_engine: [legacyRow] } }]) {
    assert.doesNotMatch(renderAuditComparison(prior, candidate), /possible complete-sample change:/);
    assert.equal(compareAuditReports(prior, candidate).rows.find((item) => item.engine === 'chatgpt')
      ?.possible_complete_sample_change_pp, null);
  }
  const invalid = next();
  invalid.visibility.per_engine[0].prompts_appeared_in = 5;
  assert.throws(() => renderAuditComparison(prior, invalid));
  const mismatched = next();
  mismatched.visibility.per_engine[0].prompts_appeared_in = 1;
  assert.throws(() => renderAuditComparison(prior, mismatched));
});
