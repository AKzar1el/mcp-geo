import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderSavedCitationPage } from '../../src/core/audit-markdown.js';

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
