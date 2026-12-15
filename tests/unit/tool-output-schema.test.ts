import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ZodType } from 'zod';
import { registerTools } from '../../src/core/tools.ts';
import type { Db } from '../../src/db/types.ts';

type ToolConfig = {
  outputSchema?: ZodType;
};

function captureOutputSchemas(): Map<string, ZodType> {
  const schemas = new Map<string, ZodType>();
  const server = {
    registerTool(name: string, config: ToolConfig) {
      if (config.outputSchema) schemas.set(name, config.outputSchema);
    },
  } as unknown as McpServer;

  registerTools(server, {
    db: {} as Db,
    env: {},
    refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });

  return schemas;
}

test('visibility output schema describes winning and losing prompt records', () => {
  const schema = captureOutputSchemas().get('check_visibility');
  assert.ok(schema);

  const valid = schema.safeParse({
    brand: { id: 'acme', name: 'Acme', domain: 'acme.com', category: null },
    refreshed_at: '2026-09-19T00:00:00.000Z',
    overall_score: 50,
    score_uncertainty: {
      minimum: 50,
      maximum: 50,
      partial_engines: [],
      by_engine: [{
        engine: 'claude',
        observed_score: 50,
        minimum: 50,
        maximum: 50,
        usable_prompts: 2,
        expected_prompts: 2,
      }],
      by_measurement_mode: {
        search_requested: null,
        model_only: { minimum: 50, maximum: 50, partial_engines: [] },
      },
      note: 'Deterministic extremes, not a confidence interval.',
    },
    missing_requested_engines: [],
    unmeasured_engines: ['chatgpt'],
    unmeasured_engine_reasons: [{ engine: 'chatgpt', reason: 'no_eligible_stored_run' }],
    unmeasured_engines_note: 'No usable stored observation; this does not establish why.',
    measurement_scope: {
      measurement_mode_filter: null,
      search_requested: { score: null, engines: [] },
      model_only: { score: 50, engines: ['claude'] },
      mixed_modes: false,
      note: 'Model-only results do not establish live search citations.',
    },
    google_search_sampling: null,
    freshness: {
      oldest_refreshed_at: '2026-09-18T00:00:00.000Z',
      newest_refreshed_at: '2026-09-19T00:00:00.000Z',
      age_spread_hours: 24,
      mixed_age_warning: true,
      older_engines: ['claude'],
      cadence_overdue_warning: true,
      cadence_overdue_engines: ['claude'],
      cadence_note: 'Old observation age exceeds the weekly cadence.',
    },
    prompt_set_comparability: {
      active_prompt_count: 2,
      engines_with_retired_prompt_evidence: ['claude'],
      historical_prompt_warning: true,
      note: 'The Claude snapshot uses retired prompts.',
    },
    prompt_set_scope: {
      selection: 'full_window',
      active_prompt_count: 2,
      excluded_successful_responses: 0,
      note: 'Historical snapshot.',
    },
    configuration_comparability: {
      brand_updated_at: '2026-09-19T00:00:00.000Z',
      engines_scanned_before_update: ['claude'],
      historical_settings_warning: true,
      note: 'Brand settings may have changed since the scan.',
    },
    identity_attribution: {
      last_identity_change_at: null,
      stale_engines: [],
      note: 'No known identity change.',
    },
    per_engine: [],
    top_winning_prompts: [
      {
        prompt: 'best project tools',
        engines_cited_in: ['chatgpt'],
        engines_mentioned_in: ['chatgpt'],
        engines_with_brand_link: [],
      },
    ],
    winning_prompt_evidence_note: 'Legacy cited field is mention-only.',
    top_losing_prompts: [
      {
        prompt: 'project tools for agencies',
        competitors_cited: ['beta.com'],
        currently_tracked_competitors: ['beta.com'],
        not_currently_tracked_competitors: [],
      },
    ],
    losing_prompt_evidence_note: 'Historical mentions only.',
  });
  assert.equal(valid.success, true);

  const invalid = schema.safeParse({
    brand: { id: 'acme', name: 'Acme', domain: 'acme.com', category: null },
    refreshed_at: '2026-09-19T00:00:00.000Z',
    overall_score: 50,
    measurement_scope: {
      measurement_mode_filter: null,
      search_requested: { score: null, engines: [] },
      model_only: { score: 50, engines: ['claude'] },
      mixed_modes: false,
      note: 'Model-only results do not establish live search citations.',
    },
    google_search_sampling: null,
    freshness: {
      oldest_refreshed_at: '2026-09-18T00:00:00.000Z',
      newest_refreshed_at: '2026-09-19T00:00:00.000Z',
      age_spread_hours: 24,
      mixed_age_warning: true,
      older_engines: ['claude'],
    },
    per_engine: [],
    top_winning_prompts: [{ prompt: 'missing engines' }],
    top_losing_prompts: [],
  });
  assert.equal(invalid.success, false);
});

test('content-gap output schema describes recommendation records', () => {
  const schema = captureOutputSchemas().get('get_content_gaps');
  assert.ok(schema);

  assert.equal(
    schema.safeParse({
      brand_id: 'acme',
      google_search_sampling: null,
      engine_scope: {
        selection: 'all_stored', requested_engines: [],
        not_observed_engines: [], unmeasured_scoped_engines: [],
        note: 'All stored engines are included.',
      },
      observation_coverage: {
        active_prompt_count: 2,
        per_engine: [{
          engine: 'chatgpt', run_id: 'run-1', usable_prompt_count: 1, missing_prompt_count: 1,
          refreshed_at: '2026-11-12T00:00:00.000Z',
        }],
        incomplete_engines: ['chatgpt'],
        unmeasured_engines: ['claude'],
        note: 'One of two active prompts has usable evidence.',
      },
      loss_summary: {
        configured_competitor_count: 1,
        total_losing_prompt_count: 1, total_losing_observation_count: 1,
        shortlisted_prompt_count: 1, omitted_prompt_count: 0,
        per_engine: [{ engine: 'chatgpt', usable_prompt_count: 1, losing_prompt_count: 1 }],
        note: 'Full observed losses, before evidence shortlisting.',
      },
      losing_prompt_evidence: {
        note: 'Stored observation references do not prove a source citation.',
        prompts: [{
          prompt_id: 'prompt-1',
          prompt_text: 'Project tools for agencies',
          observations: [{
            engine: 'chatgpt', run_id: 'run-1', response_id: 'response-1',
            measurement_mode: 'search_requested',
            captured_at_ms: 1000, competitors_mentioned: ['beta.com'],
          }],
        }],
      },
      configuration_comparability: {
        brand_updated_at: '2026-11-11T00:00:00.000Z',
        engines_scanned_before_update: [],
        historical_settings_warning: false,
        note: 'No settings-age divergence observed.',
      },
      identity_attribution: {
        last_identity_change_at: null,
        stale_engines: [],
        note: 'Current-identity evidence only.',
      },
      measurement_scope: {
        measurement_mode_filter: null,
        search_requested_engines: ['chatgpt'],
        model_only_engines: [],
        mixed_modes: false,
        note: 'Search requested does not certify citation evidence.',
      },
      recommendations: [
        {
          priority: 1,
          topic: 'Acme vs Beta',
          rationale: 'Beta wins an observed buyer-intent prompt.',
          suggested_format: 'comparison_page',
        },
      ],
      prompt_source: 'fallback',
    }).success,
    true,
  );

  assert.equal(
    schema.safeParse({
      brand_id: 'acme',
      google_search_sampling: null,
      engine_scope: {
        selection: 'all_stored', requested_engines: [],
        not_observed_engines: [], unmeasured_scoped_engines: [],
        note: 'All stored engines are included.',
      },
      observation_coverage: {
        active_prompt_count: 1,
        per_engine: [],
        incomplete_engines: [],
        unmeasured_engines: ['chatgpt', 'claude'],
        note: 'No completed runs.',
      },
      loss_summary: {
        configured_competitor_count: 1,
        total_losing_prompt_count: 0, total_losing_observation_count: 0,
        shortlisted_prompt_count: 0, omitted_prompt_count: 0,
        per_engine: [],
        note: 'No eligible observations.',
      },
      losing_prompt_evidence: {
        note: 'Stored observation references do not prove a source citation.',
        prompts: [],
      },
      configuration_comparability: {
        brand_updated_at: '2026-11-11T00:00:00.000Z',
        engines_scanned_before_update: [],
        historical_settings_warning: false,
        note: 'No settings-age divergence observed.',
      },
      identity_attribution: {
        last_identity_change_at: null,
        stale_engines: [],
        note: 'Current-identity evidence only.',
      },
      measurement_scope: {
        measurement_mode_filter: null,
        search_requested_engines: [],
        model_only_engines: ['claude'],
        mixed_modes: false,
        note: 'Model-only observations are not live search evidence.',
      },
      recommendations: [
        {
          priority: 6,
          topic: 'Invalid priority',
          rationale: 'Outside the supported recommendation contract.',
          suggested_format: 'comparison_page',
        },
      ],
      prompt_source: 'generated',
    }).success,
    false,
  );
});
