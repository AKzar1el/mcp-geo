import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const report = fs.readFileSync(new URL('../../docs/ai-visibility-audit-report-prompt.md', import.meta.url), 'utf8');
const prompt = report.replace(/\r\n/g, '\n').split('```text\n')[1]?.split('\n```')[0] ?? '';

test('copy-paste audit workflow resolves exact evidence references before quoting', () => {
  assert.ok(/get_observation_evidence\(brand_id=.*run_id=.*response_id=/.test(prompt), 'Missing exact observation lookup call in copy-paste workflow');
  assert.match(prompt, /visibility\.observation_evidence/);
  for (const reference of ['mention_evidence_samples', 'losing_prompt_evidence', 'per_engine_examples']) {
    assert.ok(prompt.includes(reference), `Missing receipt origin: ${reference}`);
  }
  for (const field of ['active_prompt', 'identity_scope', 'measurement_mode', 'captured_at', 'response_excerpt']) {
    assert.ok(prompt.includes('`' + field + '`'), `Missing evidence review field: ${field}`);
  }
  assert.match(prompt, /without provider calls/i);
  assert.match(prompt, /not independently verified (?:source )?citations/i);
  assert.match(prompt, /not a full answer/i);
  assert.match(prompt, /unknown_boundary/);
  assert.match(prompt, /historical_identity/);
});

test('audit guidance distinguishes bounded source evidence and optional exact focus from verification', () => {
  for (const field of ['focus_competitor', 'focus_source_url', 'provider_source_count', 'provider_source_urls_truncated', 'provider_source_urls_filtered_count', 'provider_source_urls_deduplicated_count', 'url_redacted']) {
    assert.ok(prompt.includes('`' + field + '`'), `Missing evidence limit or focus: ${field}`);
  }
  assert.match(prompt, /up to five/);
  assert.match(prompt, /do not guess/i);
  assert.match(prompt, /display order/);
  assert.match(prompt, /absence from the excerpt does not disprove/i);
  assert.match(report, /- `get_observation_evidence`/);
  assert.match(report, /- `visibility\.observation_evidence`/);
});
