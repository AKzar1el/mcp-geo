import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderSavedCitationPage, renderSavedSourceWindow } from '../../src/core/audit-markdown.js';

function page() {
  return {
    brand_id: 'private-brand', days: 7, limit: 1,
    engine_scope: { selection: 'selected', requested_engines: ['chatgpt'] },
    measurement_mode_filter: 'search_requested',
    identity_filter: { selection: 'current_identity_only', applied: false },
    prompt_set_scope: { selection: 'active_only' },
    total_matching_rows: 3, has_more: false, next_cursor: null as string | null,
    citations: [{ engine: 'chatgpt', measurement_mode: 'search_requested',
      response_id: 'private-response', prompt: 'private-prompt', response_excerpt: 'private-excerpt',
      citation_type: 'mention_with_link', cited_url: 'https://private-url.example/',
      url_source: 'provider_source', url_redacted: true }],
  };
}

test('renders final and intermediate pages without exposing private evidence or implying full coverage', () => {
  const last = page();
  const output = renderSavedCitationPage(last);
  assert.match(output, /1 of 3 matching rows/);
  assert.match(output, /\| chatgpt \| search requested \| 0 \| 1 \| 0 \| 1 \| 0 \| 0 \| 1 \|/);
  assert.match(output, /More pages recorded: no/);
  assert.match(output, /not all matching rows/);
  assert.match(output, /identity filter was not applied/i);
  assert.doesNotMatch(output, /private-/);
  const intermediate = { ...last, has_more: true, next_cursor: 'private-cursor' };
  assert.match(renderSavedCitationPage(intermediate), /More pages recorded: yes/);
  assert.doesNotMatch(renderSavedCitationPage(intermediate), /private-/);
});

test('rejects inconsistent pagination and out-of-scope evidence', () => {
  for (const invalid of [
    { ...page(), has_more: true },
    { ...page(), next_cursor: 'private-cursor' },
    { ...page(), total_matching_rows: 0 },
    { ...page(), citations: [{ ...page().citations[0], engine: 'claude' }] },
    { ...page(), citations: [{ ...page().citations[0], measurement_mode: 'model_only' }] },
    { ...page(), engine_scope: { selection: 'selected', requested_engines: ['chatgpt', 'chatgpt'] } },
    { ...page(), citations: [page().citations[0], page().citations[0]] },
  ]) assert.throws(() => renderSavedCitationPage(invalid));
});

test('an empty page or legacy provenance does not become zero visibility', () => {
  const empty = { ...page(), total_matching_rows: 0, citations: [] };
  assert.match(renderSavedCitationPage(empty), /does not establish zero visibility/);
  const legacy = { ...page(), citations: [{ ...page().citations[0], url_source: undefined }] };
  assert.match(renderSavedCitationPage(legacy), /Individual citation provenance unavailable/);
});

function sourceWindow() {
  return {
    ...page(),
    engine_scope: { selection: 'selected', requested_engines: ['chatgpt', 'claude'] },
    total_source_domains: 12, top_sources_limit: 1, top_sources_truncated: true,
    ranked_source_domain_filter: null as string | null, ranked_source_domain_match_found: false,
    source_observation_coverage: { per_engine: [
      { engine: 'chatgpt', successful_observation_count: 3, observations_with_rankable_sources: 2, with_rankable_sources_percent: 66.7 },
      { engine: 'claude', successful_observation_count: 0, observations_with_rankable_sources: 0, with_rankable_sources_percent: null as number | null },
    ] },
    top_sources: [{ domain: 'source.example', citation_count: 2,
      per_engine_citation_count: { chatgpt: 2 }, per_engine_distinct_prompt_count: { chatgpt: 1 },
      per_engine_last_observed_at: { chatgpt: '2026-12-01T00:00:00.000Z' },
      per_engine_examples: { chatgpt: { url: 'https://private-url.example/secret', response_id: 'private-response' } },
    }],
  };
}

test('reviews full-window rankings separately from page rows, with denominators and privacy limits', () => {
  const input = sourceWindow();
  const output = renderSavedSourceWindow(input);
  assert.match(output, /1 of 12 distinct stored source domains/);
  assert.match(output, /\| chatgpt \| 2\/3 \| 66\.7% \|/);
  assert.match(output, /\| claude \| 0\/0 \| unmeasured \|/);
  assert.match(output, /\| source\.example \| chatgpt \| 2\/3 \| 1 \|/);
  assert.match(output, /not independently verified/);
  assert.doesNotMatch(output, /private-/);
  assert.doesNotMatch(renderSavedCitationPage(input), /source\.example/);
  assert.equal(renderSavedSourceWindow({ ...input, citations: [] }), output);
});

test('distinguishes an exact observed domain lookup from a shortlist and a missing match', () => {
  const input = { ...sourceWindow(), ranked_source_domain_filter: 'source.example', ranked_source_domain_match_found: true, top_sources_truncated: false };
  assert.match(renderSavedSourceWindow(input), /Exact domain lookup: source\.example.*observed/i);
  assert.doesNotMatch(renderSavedSourceWindow(input), /1 of 12 distinct stored source domains/);
  const missing = { ...input, ranked_source_domain_filter: 'absent.example', ranked_source_domain_match_found: false, top_sources: [] };
  assert.match(renderSavedSourceWindow(missing), /Exact domain lookup: absent\.example.*no stored match/i);
  assert.match(renderSavedSourceWindow(missing), /not proof of absence/i);
});

test('rejects inconsistent source-window scope, counts and lookup metadata without inventing evidence', () => {
  const input = sourceWindow();
  for (const invalid of [
    { ...input, top_sources_truncated: false },
    { ...input, total_source_domains: 0 },
    { ...input, ranked_source_domain_filter: 'other.example', ranked_source_domain_match_found: true, top_sources_truncated: false },
    { ...input, ranked_source_domain_match_found: true },
    { ...input, top_sources: [{ ...input.top_sources[0], domain: 'https://secret.example/path' }] },
    { ...input, source_observation_coverage: { per_engine: input.source_observation_coverage.per_engine.slice(0, 1) } },
    { ...input, source_observation_coverage: { per_engine: [{ ...input.source_observation_coverage.per_engine[0], with_rankable_sources_percent: 0 }, input.source_observation_coverage.per_engine[1]] } },
    { ...input, top_sources: [{ ...input.top_sources[0], citation_count: 3 }] },
  ]) assert.throws(() => renderSavedSourceWindow(invalid));
});

test('reviews the embedded first page and source window of a saved audit without dropping its synthetic label', () => {
  const citations = { ...sourceWindow(), has_more: true, next_cursor: 'private-cursor' };
  const audit = {
    synthetic: true,
    scope: { brand_id: 'private-brand', engines: ['claude', 'chatgpt'],
      active_prompts_only: true, citation_current_identity_only: true,
      comparison_and_citation_days: 7, measurement_mode: 'search_requested' },
    citations,
  };
  const pageReview = renderSavedCitationPage(audit);
  const sourceReview = renderSavedSourceWindow(audit);
  for (const review of [pageReview, sourceReview]) {
    assert.match(review, /synthetic demonstration only/i);
    assert.doesNotMatch(review, /private-/);
  }
  assert.match(pageReview, /1 of 3 matching rows/);
  assert.match(pageReview, /Synthetic evidence cannot be continued using a real brand database/);
  assert.doesNotMatch(pageReview, /any continuation cursor/);
  assert.match(sourceReview, /1 of 12 distinct stored source domains/);
  assert.doesNotMatch(renderSavedSourceWindow({ ...audit, synthetic: false }), /synthetic demonstration only/i);
  for (const invalid of [
    { ...audit, synthetic: undefined },
    { ...audit, scope: { ...audit.scope, brand_id: 'private-foreign-brand' } },
    { ...audit, scope: { ...audit.scope, comparison_and_citation_days: 8 } },
    { ...audit, scope: { ...audit.scope, engines: ['chatgpt'] } },
    { ...audit, scope: { ...audit.scope, engines: ['chatgpt', 'chatgpt'] } },
    { ...audit, scope: { ...audit.scope, measurement_mode: 'model_only' } },
    { ...audit, scope: { ...audit.scope, active_prompts_only: false } },
    { ...audit, scope: { ...audit.scope, citation_current_identity_only: false } },
    { ...audit, citations: { ...citations, identity_filter: undefined } },
    { ...audit, citations: { ...citations, prompt_set_scope: undefined } },
    { ...audit, citations: { ...citations, identity_filter: { selection: 'full_history', applied: true } } },
    { ...audit, citations: { ...citations, prompt_set_scope: { selection: 'full_history' } } },
  ]) {
    assert.throws(() => renderSavedCitationPage(invalid));
    assert.throws(() => renderSavedSourceWindow(invalid));
  }
  assert.throws(() => renderSavedCitationPage({ ...audit, citations: { ...citations, has_more: false, next_cursor: null } }));
});
