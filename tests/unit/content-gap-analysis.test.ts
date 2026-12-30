import assert from 'node:assert/strict';
import test from 'node:test';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  analyzeContentGaps,
  buildFallbackRecommendations,
} from '../../src/core/content-gap-analysis.ts';
import { registerTools } from '../../src/core/tools.ts';
import { ALL_ENGINES } from '../../src/core/engines.ts';
import type { Brand, Db, PromptResponse } from '../../src/db/types.ts';

test('fallback recommendations stay grounded in observed losing prompts', () => {
  const recommendations = buildFallbackRecommendations(
    [
      {
        prompt_text: 'Acme vs Asana for agencies',
        engines_lost_on: ['claude', 'chatgpt'],
        competitors_winning: ['asana.com', 'monday.com'],
      },
      {
        prompt_text: 'Acme pricing for small teams',
        engines_lost_on: ['perplexity'],
        competitors_winning: ['asana.com'],
      },
    ],
    2,
  );

  assert.equal(recommendations.length, 2);
  assert.equal(recommendations[0].priority, 1);
  assert.equal(recommendations[0].suggested_format, 'comparison_page');
  assert.match(recommendations[0].topic, /Acme vs Asana for agencies/);
  assert.match(recommendations[0].rationale, /chatgpt, claude/);
  assert.match(recommendations[0].rationale, /asana\.com, monday\.com/);

  assert.equal(recommendations[1].priority, 2);
  assert.equal(recommendations[1].suggested_format, 'pricing_page');
  assert.match(recommendations[1].rationale, /Acme pricing for small teams/);
  assert.match(recommendations[1].rationale, /perplexity/);
});

test('fallback recommendations rank stronger observed losses first and respect the limit', () => {
  const recommendations = buildFallbackRecommendations(
    [
      {
        prompt_text: 'How to configure Acme',
        engines_lost_on: ['chatgpt'],
        competitors_winning: ['alpha.com'],
      },
      {
        prompt_text: 'Best workflow tools',
        engines_lost_on: ['chatgpt', 'claude'],
        competitors_winning: ['alpha.com', 'beta.com', 'gamma.com'],
      },
      {
        prompt_text: 'Does Acme support SSO?',
        engines_lost_on: ['gemini'],
        competitors_winning: ['beta.com'],
      },
    ],
    2,
  );

  assert.equal(recommendations.length, 2);
  assert.match(recommendations[0].topic, /Best workflow tools/);
  assert.equal(recommendations[0].suggested_format, 'listicle');
  assert.match(recommendations[1].topic, /Does Acme support SSO/);
  assert.equal(recommendations[1].suggested_format, 'faq_page');
});

test('content gaps distinguishes missing scan evidence from observed absence of competitor wins', async () => {
  const trackedBrand: Brand = {
    id: 'acme', user_id: 'test-user', domain: 'acme.com', name: 'Acme',
    category: 'Software', competitors: ['rival.com'], aliases: [],
    exclude_terms: [], refresh_frequency: 'weekly', created_at: 0, updated_at: 0,
  };
  let haveRun = false;
  let responseStatus: 'ok' | 'error' = 'ok';
  let handler: ((args: { brand_id: string; max_recommendations: number }) => Promise<{
    structuredContent: { recommendations: unknown[]; reason?: string };
  }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => trackedBrand,
      getActivePrompts: async () => [{ id: 'prompt-1' }],
      getLatestCompletedRun: async (_id, engine) =>
        haveRun && engine === 'chatgpt' ? { id: 'run-1' } : null,
      getResponsesForRun: async () => [{
        id: 'response-1', run_id: 'run-1', prompt_id: 'prompt-1',
        prompt_text: 'Best software for agencies', engine: 'chatgpt',
        raw_response: '', brand_mentioned: responseStatus === 'ok' ? 1 : 0,
        brand_cited_with_link: 0, cited_urls: [],
        competitors_mentioned: responseStatus === 'ok' ? [] : ['rival.com'],
        engine_citations: [], status: responseStatus,
        error_message: responseStatus === 'ok' ? null : 'provider failed', captured_at: 1000,
      } satisfies PromptResponse],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);
  const absent = (await handler({ brand_id: 'acme', max_recommendations: 3 })).structuredContent;
  assert.equal(absent.recommendations.length, 0);
  assert.match(absent.reason ?? '', /no usable scan responses/i);

  haveRun = true;
  const observed = (await handler({ brand_id: 'acme', max_recommendations: 3 })).structuredContent;
  assert.equal(observed.recommendations.length, 0);
  assert.match(observed.reason ?? '', /no competitor-only wins observed/i);
  assert.doesNotMatch(observed.reason ?? '', /collect more data first/i);

  responseStatus = 'error';
  const failed = (await handler({ brand_id: 'acme', max_recommendations: 3 })).structuredContent;
  assert.equal(failed.recommendations.length, 0);
  assert.match(failed.reason ?? '', /no usable scan responses/i);
});

test('content gaps limit recommendations and coverage to selected audit engines', async () => {
  const brand: Brand = {
    id: 'acme', user_id: 'test-user', domain: 'acme.com', name: 'Acme',
    category: 'Software', competitors: ['rival.com'], aliases: [],
    exclude_terms: [], refresh_frequency: 'weekly', created_at: 0, updated_at: 0,
  };
  const makeResponse = (engine: string, promptId: string): PromptResponse => ({
    id: `${engine}-response`, run_id: `${engine}-run`, prompt_id: promptId,
    prompt_text: `${engine} buyer question`, engine, raw_response: '',
    brand_mentioned: 0, brand_cited_with_link: 0, cited_urls: [],
    competitors_mentioned: ['rival.com'], engine_citations: [], status: 'ok',
    error_message: null, captured_at: 2000,
  });
  const runs: Record<string, PromptResponse[]> = {
    'chatgpt-run': [makeResponse('chatgpt', 'prompt-chatgpt')],
    'claude-run': [makeResponse('claude', 'prompt-claude')],
  };
  type GapPayload = {
    recommendations: Array<{ topic: string }>;
    observation_coverage: { per_engine: Array<{ engine: string }>; unmeasured_engines: string[] };
    losing_prompt_evidence: { prompts: Array<{ observations: Array<{ engine: string }> }> };
    engine_scope: { selection: string; requested_engines: string[];
      not_observed_engines: string[]; unmeasured_scoped_engines: string[] };
  };
  let handler: ((args: { brand_id: string; max_recommendations: number;
    engines?: string[] }) => Promise<{ structuredContent: GapPayload }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => [{ id: 'prompt-chatgpt' }, { id: 'prompt-claude' }],
      getLatestCompletedRun: async (_id, engine) => runs[`${engine}-run`]
        ? { id: `${engine}-run`, started_at: 1000, completed_at: 2000 } : null,
      getResponsesForRun: async (runId) => runs[runId] ?? [],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);

  const selected = (await handler({ brand_id: 'acme', max_recommendations: 5,
    engines: ['chatgpt', 'chatgpt'] })).structuredContent;
  assert.deepEqual(selected.recommendations.map((r) => r.topic),
    ['Address losing prompt: "chatgpt buyer question"']);
  assert.deepEqual(selected.observation_coverage.per_engine.map((r) => r.engine), ['chatgpt']);
  assert.deepEqual(selected.observation_coverage.unmeasured_engines, []);
  assert.equal(selected.engine_scope.selection, 'selected');
  assert.deepEqual(selected.engine_scope.requested_engines, ['chatgpt']);
  assert.deepEqual(selected.engine_scope.not_observed_engines, []);
  assert.deepEqual(selected.engine_scope.unmeasured_scoped_engines, []);
  assert.deepEqual(selected.losing_prompt_evidence.prompts
    .flatMap((p) => p.observations.map((r) => r.engine)), ['chatgpt']);

  const missing = (await handler({ brand_id: 'acme', max_recommendations: 5,
    engines: ['gemini'] })).structuredContent;
  assert.deepEqual(missing.recommendations, []);
  assert.deepEqual(missing.observation_coverage.unmeasured_engines, ['gemini']);
  assert.deepEqual(missing.engine_scope.not_observed_engines, ['gemini']);
  assert.deepEqual(missing.engine_scope.unmeasured_scoped_engines, []);

  const all = (await handler({ brand_id: 'acme', max_recommendations: 5,
    engines: [] })).structuredContent;
  assert.equal(all.engine_scope.selection, 'all_stored');
  assert.equal(all.recommendations.length, 2);
  const omitted = (await handler({ brand_id: 'acme', max_recommendations: 5 }))
    .structuredContent;
  assert.deepEqual(all.recommendations, omitted.recommendations);

  brand.identity_changed_at = 1500;
  const stale = (await handler({ brand_id: 'acme', max_recommendations: 5,
    engines: ['claude'] })).structuredContent;
  assert.deepEqual(stale.recommendations, []);
  assert.deepEqual(stale.engine_scope.not_observed_engines, []);
  assert.deepEqual(stale.engine_scope.unmeasured_scoped_engines, ['claude']);
  assert.deepEqual(stale.observation_coverage.unmeasured_engines, ['claude']);
});

test('content-gap recommendations disclose model-only and search-requested loss evidence', async () => {
  const brand = {
    id: 'acme', domain: 'acme.com', name: 'Acme', competitors: ['rival.com'],
    aliases: [], exclude_terms: [],
  } as Brand;
  const runByEngine = {
    chatgpt: { id: 'batch-chatgpt', mode: 'batch' },
    claude: { id: 'live-claude', mode: 'live' },
    perplexity: { id: 'live-perplexity', mode: 'live' },
  } as const;
  let handler: ((input: { brand_id: string; max_recommendations: number }) => Promise<{
    structuredContent: {
      recommendations: unknown[];
      measurement_scope: {
        model_only_engines: string[];
        search_requested_engines: string[];
        mixed_modes: boolean;
        note: string;
      };
    };
  }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => [{ id: 'prompt-1' }],
      getLatestCompletedRun: async (_id, engine) =>
        runByEngine[engine as keyof typeof runByEngine] ?? null,
      getResponsesForRun: async (runId) => [{
        id: `response-${runId}`, run_id: runId, prompt_id: 'prompt-1',
        prompt_text: 'Best project management tools',
        engine: runId.split('-')[1], raw_response: '', brand_mentioned: 0,
        brand_cited_with_link: 0, cited_urls: [], competitors_mentioned: ['rival.com'],
        engine_citations: [], status: 'ok', error_message: null, captured_at: 1000,
      } satisfies PromptResponse],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);
  const result = (await handler({ brand_id: brand.id, max_recommendations: 3 })).structuredContent;
  assert.ok(result.recommendations.length > 0);
  assert.deepEqual(result.measurement_scope.model_only_engines, ['chatgpt', 'claude']);
  assert.deepEqual(result.measurement_scope.search_requested_engines, ['perplexity']);
  assert.equal(result.measurement_scope.mixed_modes, true);
  assert.match(result.measurement_scope.note, /not.*(citation|proof)|do not.*citation/i);
});

test('content-gap candidate limit does not depend on database response order for tied losses', async () => {
  const brand: Brand = {
    id: 'acme',
    user_id: 'test-user',
    domain: 'acme.com',
    name: 'Acme',
    category: 'Project management',
    competitors: ['rival.com'],
    aliases: [],
    exclude_terms: [],
    refresh_frequency: 'weekly',
    created_at: 0,
    updated_at: 0,
  };
  const responses: PromptResponse[] = Array.from({ length: 16 }, (_, index) => {
    const id = String(index).padStart(2, '0');
    return {
      id: `response-${id}`,
      run_id: 'run-1',
      prompt_id: `prompt-${id}`,
      prompt_text: `Buyer question ${id}`,
      engine: 'chatgpt',
      raw_response: '',
      brand_mentioned: 0,
      brand_cited_with_link: 0,
      cited_urls: [],
      competitors_mentioned: ['rival.com'],
      engine_citations: [],
      status: 'ok',
      error_message: null,
      captured_at: 1000,
    };
  });
  let reversed = false;
  let handler: ((input: {
    brand_id: string;
    max_recommendations: number;
    ai_analysis?: boolean;
  }) => Promise<{ structuredContent: {
    recommendations: Array<{ topic: string }>;
  } }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => responses.map((r) => ({ id: r.prompt_id })),
      getLatestCompletedRun: async (_id, engine) =>
        engine === 'chatgpt' ? { id: 'run-1' } : null,
      getResponsesForRun: async () => reversed ? [...responses].reverse() : responses,
    } as Db,
    env: {},
    refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);

  const request = { brand_id: 'acme', max_recommendations: 5 };
  const forward = (await handler(request)).structuredContent.recommendations.map((r) => r.topic);
  reversed = true;
  const backward = (await handler(request)).structuredContent.recommendations.map((r) => r.topic);
  assert.deepEqual(backward, forward);
  assert.deepEqual(
    forward,
    Array.from({ length: 5 }, (_, i) => `Address losing prompt: "Buyer question ${String(i).padStart(2, '0')}"`),
  );
});

test('content gaps use only the latest successful observation per engine and prompt', async () => {
  const brand = {
    id: 'acme', name: 'Acme', domain: 'acme.com',
    competitors: ['rival.com'], aliases: [], exclude_terms: [],
  } as Brand;
  const row = (overrides: Partial<PromptResponse>): PromptResponse => ({
    id: 'observation-a', run_id: 'run-1', prompt_id: 'outdated-loss',
    prompt_text: 'Best software for agencies', engine: 'chatgpt',
    raw_response: '', brand_mentioned: 0, brand_cited_with_link: 0,
    cited_urls: [], competitors_mentioned: ['rival.com'], engine_citations: [],
    status: 'ok', error_message: null, captured_at: 1000,
    ...overrides,
  });
  const responses: PromptResponse[] = [
    row({ id: 'outdated-a', prompt_id: 'outdated-loss', captured_at: 1000 }),
    row({ id: 'current-z', prompt_id: 'outdated-loss', captured_at: 2000,
      brand_mentioned: 1, competitors_mentioned: [] }),
    row({ id: 'old-win', prompt_id: 'current-loss', prompt_text: 'Best tools for designers',
      captured_at: 1000, brand_mentioned: 1, competitors_mentioned: [] }),
    row({ id: 'new-loss', prompt_id: 'current-loss', prompt_text: 'Best tools for designers',
      captured_at: 2000 }),
    row({ id: 'tie-a', prompt_id: 'tied', prompt_text: 'Best tools for founders',
      captured_at: 3000 }),
    row({ id: 'tie-z', prompt_id: 'tied', prompt_text: 'Best tools for founders',
      captured_at: 3000, brand_mentioned: 1, competitors_mentioned: [] }),
    row({ id: 'failed', prompt_id: 'failed', prompt_text: 'Best tools for teams',
      status: 'failed', captured_at: 4000 }),
  ];
  let handler: ((input: {
    brand_id: string; max_recommendations: number; ai_analysis: boolean;
  }) => Promise<{ structuredContent: { recommendations: Array<{ topic: string }> } }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => responses.map((r) => ({ id: r.prompt_id })),
      getLatestCompletedRun: async (_id, engine) => engine === 'chatgpt' ? { id: 'run-1' } : null,
      getResponsesForRun: async () => responses,
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);
  const result = await handler({ brand_id: 'acme', max_recommendations: 5, ai_analysis: false });
  assert.deepEqual(
    result.structuredContent.recommendations.map((recommendation) => recommendation.topic),
    ['Address losing prompt: "Best tools for designers"'],
    'resolved, tied and failed observations must not manufacture current losses',
  );
});


test('content gaps exclude competitors removed from current brand tracking', async () => {
  const brand: Brand = {
    id: 'acme', user_id: 'test-user', domain: 'acme.com', name: 'Acme',
    category: 'Project management', competitors: ['current.com'],
    aliases: [], exclude_terms: [], refresh_frequency: 'weekly',
    created_at: 0, updated_at: 0,
  };
  const response = (id: string, competitors: string[]): PromptResponse => ({
    id, run_id: 'run-1', prompt_id: id, prompt_text: `Question ${id}`,
    engine: 'chatgpt', raw_response: '', brand_mentioned: 0,
    brand_cited_with_link: 0, cited_urls: [], competitors_mentioned: competitors,
    engine_citations: [], status: 'ok', error_message: null, captured_at: 1000,
  });
  let responses = [
    response('retired-only', ['removed.com']),
    response('mixed', ['removed.com', 'current.com']),
  ];
  let handler: ((input: { brand_id: string; max_recommendations: number }) => Promise<{
    structuredContent: { recommendations: Array<{ topic: string; rationale: string }> };
  }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => responses.map((r) => ({ id: r.prompt_id })),
      getLatestCompletedRun: async (_id, engine) => engine === 'chatgpt' ? { id: 'run-1' } : null,
      getResponsesForRun: async () => responses,
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);

  const result = (await handler({ brand_id: brand.id, max_recommendations: 5 })).structuredContent;
  assert.equal(result.recommendations.length, 1);
  assert.match(result.recommendations[0].topic, /Question mixed/);
  assert.match(result.recommendations[0].rationale, /current\.com/);
  assert.doesNotMatch(result.recommendations[0].rationale, /removed\.com/);

  responses = [response('retired-only', ['removed.com'])];
  assert.deepEqual((await handler({ brand_id: brand.id, max_recommendations: 5 }))
    .structuredContent.recommendations, []);
});

test('content gaps require an explicit opt-in before any paid Anthropic call', async () => {
  const brand: Brand = {
    id: 'acme',
    user_id: 'test-user',
    domain: 'acme.com',
    name: 'Acme',
    category: 'Project management',
    competitors: ['asana.com'],
    aliases: [],
    exclude_terms: [],
    refresh_frequency: 'weekly',
    created_at: 0,
    updated_at: 0,
  };
  const response: PromptResponse = {
    id: 'response-1',
    run_id: 'run-1',
    prompt_id: 'prompt-1',
    prompt_text: 'Best project management for agencies',
    engine: 'chatgpt',
    raw_response: '',
    brand_mentioned: 0,
    brand_cited_with_link: 0,
    cited_urls: [],
    competitors_mentioned: ['asana.com'],
    engine_citations: [],
    status: 'ok',
    error_message: null,
    captured_at: Date.now(),
  };
  let includeResponses = true;
  const env = { ANTHROPIC_API_KEY: 'fake-test-key' };
  type GapResult = {
    structuredContent: {
      prompt_source: 'generated' | 'fallback';
      recommendations: Array<{ topic: string }>;
      reason?: string;
    };
  };
  let handler: ((input: {
    brand_id: string;
    max_recommendations: number;
    ai_analysis?: boolean;
  }) => Promise<GapResult>) | undefined;
  let schema: {
    ai_analysis: { parse: (value: unknown) => boolean };
    max_recommendations: { parse: (value: unknown) => number };
  } | undefined;
  const server = {
    registerTool(
      name: string,
      config: { inputSchema?: typeof schema },
      callback: unknown,
    ) {
      if (name === 'get_content_gaps') {
        handler = callback as typeof handler;
        schema = config.inputSchema;
      }
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => [{ id: response.prompt_id }],
      getLatestCompletedRun: async (_id, engine) =>
        engine === 'chatgpt' ? { id: 'run-1' } : null,
      getResponsesForRun: async () => includeResponses ? [response] : [],
    } as Db,
    env,
    refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);
  assert.ok(schema);
  assert.equal(schema.ai_analysis.parse(undefined), false);
  assert.equal(schema.ai_analysis.parse(true), true);
  assert.equal(schema.max_recommendations.parse(undefined), 5);
  assert.equal(schema.max_recommendations.parse(3), 3);
  assert.throws(
    () => schema.max_recommendations.parse(2.5),
    'fractional limits must be rejected before a token-billed analysis',
  );

  const originalFetch = globalThis.fetch;
  let calls = 0;
  let rejectWithNull = false;
  globalThis.fetch = async (input) => {
    calls += 1;
    assert.match(String(input), /api\.anthropic\.com/);
    if (rejectWithNull) throw null;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([{
        priority: 1,
        topic: 'Comparison page: Acme vs Asana',
        rationale: 'Answer the observed agencies question',
        suggested_format: 'comparison_page',
      }]) }],
    });
  };
  try {
    const defaultResult = await handler({ brand_id: 'acme', max_recommendations: 3 });
    assert.equal(defaultResult.structuredContent.prompt_source, 'fallback');
    assert.equal(defaultResult.structuredContent.recommendations.length, 1);
    assert.equal(defaultResult.structuredContent.reason, undefined,
      'provider-free default is expected behavior, not an analyzer failure');
    assert.equal(calls, 0, 'configured API key must not trigger a paid call without opt-in');

    const explicitResult = await handler({
      brand_id: 'acme',
      max_recommendations: 3,
      ai_analysis: true,
    });
    assert.equal(explicitResult.structuredContent.prompt_source, 'generated');
    assert.equal(explicitResult.structuredContent.reason, undefined);
    assert.equal(calls, 1, 'explicit paid analysis should make one successful call');

    rejectWithNull = true;
    const failedResult = await handler({
      brand_id: 'acme', max_recommendations: 3, ai_analysis: true,
    });
    assert.equal(failedResult.structuredContent.prompt_source, 'fallback');
    assert.equal(failedResult.structuredContent.recommendations.length, 1);
    assert.match(failedResult.structuredContent.reason ?? '', /requested.*failed.*provider-free/i);
    assert.match(failedResult.structuredContent.reason ?? '', /bill/i,
      'failed paid requests can still incur provider usage');
    assert.equal(calls, 2, 'failed provider requests must not be retried for formatting');

    env.ANTHROPIC_API_KEY = '  \t  ';
    const blankKeyResult = await handler({
      brand_id: 'acme', max_recommendations: 3, ai_analysis: true,
    });
    assert.equal(blankKeyResult.structuredContent.prompt_source, 'fallback');
    assert.match(blankKeyResult.structuredContent.reason ?? '', /requested.*ANTHROPIC_API_KEY.*not configured/i);
    assert.equal(calls, 2, 'whitespace-only credentials must never reach a provider');

    includeResponses = false;
    env.ANTHROPIC_API_KEY = 'fake-test-key';
    const noEvidence = await handler({
      brand_id: 'acme', max_recommendations: 3, ai_analysis: true,
    });
    assert.equal(noEvidence.structuredContent.prompt_source, 'fallback',
      'no evidence must not be represented as generated recommendations');
    assert.equal(noEvidence.structuredContent.recommendations.length, 0);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer does not repeat a failed paid provider request', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ error: { message: 'rate limited' } }, { status: 429 });
  };
  try {
    await assert.rejects(
      analyzeContentGaps(
        { ANTHROPIC_API_KEY: 'fake-test-key' },
        { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
        [{
          prompt_text: 'Acme vs Asana for agencies',
          engines_lost_on: ['chatgpt'],
          competitors_winning: ['asana.com'],
        }],
        1,
      ),
      /Anthropic completion failed: 429/,
    );
    assert.equal(calls, 1, 'provider HTTP failures should not trigger a paid strict-format retry');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer still retries malformed model output once', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  const requests: Array<{ system: string; messages: Array<{ content: string }> }> = [];
  globalThis.fetch = async (_input, init) => {
    calls += 1;
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({
      stop_reason: 'end_turn',
      content: [{
        type: 'text',
        text: calls === 1
          ? 'not valid JSON'
          : JSON.stringify([{
            priority: 1,
            topic: 'Compare Acme with Asana',
            rationale: 'The observed buyer question mentions Asana',
            suggested_format: 'comparison_page',
          }]),
      }],
    });
  };
  try {
    const result = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'fake-test-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{
        prompt_text: 'Acme vs Asana for agencies',
        engines_lost_on: ['chatgpt'],
        competitors_winning: ['asana.com'],
      }],
      1,
    );
    assert.equal(calls, 2);
    assert.equal(result[0]?.topic, 'Compare Acme with Asana');
    for (const request of requests) {
      assert.match(request.system, /brand is not mentioned.*competitors are mentioned/i);
      assert.match(request.system, /mentions do not establish.*citations/i);
      assert.doesNotMatch(request.system, /brand is NOT cited/i);
      assert.match(request.messages[0].content, /competitors mentioned: asana\.com/);
      assert.doesNotMatch(request.messages[0].content, /competitors cited:/);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('malformed content-gap JSON keeps private generated text out of retry logs and error causes', async (t) => {
  const warning = t.mock.method(console, 'warn', () => {});
  const privateMarker = 'synthetic-private-content-gap-detail';
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: `[${privateMarker}]` }],
    });
  });

  await assert.rejects(
    analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'fake-test-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{ prompt_text: 'Acme vs Asana', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
      1,
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'Content-gap response contains invalid JSON');
      assert.ok(error.cause instanceof Error);
      assert.equal(error.cause.message, error.message);
      assert.equal(error.cause.cause, undefined);
      return true;
    },
  );
  assert.equal(calls, 2);
  assert.equal(warning.mock.calls.length, 1);
  assert.deepEqual(warning.mock.calls[0]?.arguments, [
    'analyzeContentGaps: first attempt failed, retrying strict',
    { brand_id: 'acme', message: 'Content-gap response contains invalid JSON' },
  ]);
  assert.doesNotMatch(JSON.stringify(warning.mock.calls.map((call) => call.arguments)), new RegExp(privateMarker));
});

test('content-gap analyzer rejects advice without an observed competitor anchor without a paid retry', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([{
        priority: 1,
        topic: 'Compare Acme to Zephyr',
        rationale: 'zephyr.example wins all observed buyer questions',
        suggested_format: 'comparison_page',
      }]) }],
    });
  };
  try {
    await assert.rejects(
      analyzeContentGaps(
        { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
        { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
        [{ prompt_text: 'Best software for agencies', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
        1,
      ),
      /no recommendation passes observed competitor and domain provenance checks/i,
    );
    assert.equal(calls, 1, 'grounding failures must not cause a second billed request');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer keeps only recommendations anchored to observed competitors', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([
        { priority: 1, topic: 'Compare Acme to Zephyr', rationale: 'Zephyr leads the market', suggested_format: 'comparison_page' },
        { priority: 2, topic: 'Acme versus Asana', rationale: 'Answer observed agency buyer questions', suggested_format: 'comparison_page' },
      ]) }],
    });
  };
  try {
    const recommendations = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{ prompt_text: 'Best software for agencies', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
      2,
    );
    assert.deepEqual(recommendations.map((rec) => rec.topic), ['Acme versus Asana']);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer does not attribute a competitor win to a different quoted buyer prompt', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([
        {
          priority: 1,
          topic: 'Acme versus monday.com for "Best analytics tools for stores"',
          rationale: 'monday.com supposedly won this exact analytics buyer prompt',
          suggested_format: 'comparison_page',
        },
        {
          priority: 2,
          topic: 'Acme versus asana.com for "Best analytics tools for stores"',
          rationale: 'asana.com won the observed analytics buyer prompt',
          suggested_format: 'comparison_page',
        },
      ]) }],
    });
  };
  try {
    const recommendations = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [
        { prompt_text: 'Best analytics tools for stores', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] },
        { prompt_text: 'Best collaboration platforms', engines_lost_on: ['claude'], competitors_winning: ['monday.com'] },
      ],
      2,
    );
    assert.deepEqual(recommendations.map((rec) => rec.priority), [2],
      'a real competitor win on another prompt must not substantiate an exact quoted prompt claim');
    assert.equal(calls, 1, 'evidence rejection must not trigger an additional paid call');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer treats typographic quotes as recorded buyer questions, not winner evidence', async (t) => {
  const cases = [
    ['curly quote only', '\u201cIs monday.com useful for agencies?\u201d', false],
    ['wrong winner', 'asana.com won \u2018Is monday.com useful for agencies?\u2019', false],
    ['correct winner', 'monday.com won \u201cIs monday.com useful for agencies?\u201d', true],
    ['correct single quote', 'monday.com won \u2018Is monday.com useful for agencies?\u2019', true],
    ['recorded external domain', 'asana.com won \u00abCan shopify.com connect to Salesforce?\u00bb', true],
    ['invented external evidence', 'asana.com won \u00abCan shopify.com connect to Salesforce?\u00bb; shopify.com proves it', false],
    ['wrong localized winner', 'asana.com won \u201eIs monday.com useful for agencies?\u201c', false],
    ['correct localized winner', 'asana.com won \u201eCan shopify.com connect to Salesforce?\u201c', true],
  ] as const;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify(cases.map(([topic, rationale]) => ({
      priority: 1, topic, rationale, suggested_format: 'comparison_page',
    }))) }],
  }));
  const recommendations = await analyzeContentGaps(
    { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
    { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
    [
      { prompt_text: 'Is monday.com useful for agencies?', engines_lost_on: ['chatgpt'], competitors_winning: ['monday.com'] },
      { prompt_text: 'Can shopify.com connect to Salesforce?', engines_lost_on: ['claude'], competitors_winning: ['asana.com'] },
    ],
    10,
  );
  assert.deepEqual(recommendations.map((rec) => rec.topic),
    cases.filter(([, , accepted]) => accepted).map(([topic]) => topic));
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('content-gap analyzer requires exact domains for ambiguous competitor labels', async (t) => {
  const cases = [
    ['wrong domain', 'rival.com', 'Best analytics tools', false],
    ['ambiguous name', 'Rival', 'Best analytics tools', false],
    ['correct domain', 'rival.io', 'Best analytics tools', true],
    ['other correct domain', 'rival.com', 'Best workflow tools', true],
    ['unique name', 'Asana', 'Best analytics tools', true],
    ['tracked brand domain', 'acme.com', 'Best pricing tools', false],
    ['brand-shared label', 'Acme', 'Best pricing tools', false],
    ['brand-shared exact competitor', 'acme.net', 'Best pricing tools', true],
  ] as const;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify(cases.map(([topic, competitor, prompt]) => ({
      priority: 1,
      topic,
      rationale: `${competitor} was mentioned for "${prompt}".`,
      suggested_format: 'comparison_page',
    }))) }],
  }));
  const recommendations = await analyzeContentGaps(
    { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
    { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
    [
      { prompt_text: 'Best analytics tools', engines_lost_on: ['chatgpt'], competitors_winning: ['rival.io', 'asana.com'] },
      { prompt_text: 'Best workflow tools', engines_lost_on: ['claude'], competitors_winning: ['rival.com'] },
      { prompt_text: 'Best pricing tools', engines_lost_on: ['chatgpt'], competitors_winning: ['acme.net'] },
    ],
    10,
  );
  assert.deepEqual(recommendations.map((rec) => rec.topic),
    cases.filter(([, , , accepted]) => accepted).map(([topic]) => topic));
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('content-gap analyzer disambiguates tracked competitors without observed wins', async (t) => {
  const cases = [
    ['ambiguous name', 'Rival', false],
    ['observed full domain', 'rival.io', true],
    ['unobserved tracked domain', 'rival.com', false],
    ['unobserved tracked domain beside winner', 'rival.com and rival.io', false],
    ['unique name', 'Asana', true],
  ] as const;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify(cases.map(([topic, competitor]) => ({
      priority: 1, topic,
      rationale: `${competitor} was mentioned for "Best analytics tools".`,
      suggested_format: 'comparison_page',
    }))) }],
  }));
  const recommendations = await analyzeContentGaps(
    { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
    { id: 'acme', name: 'Acme', domain: 'acme.com',
      competitors: ['rival.com', 'rival.io', 'asana.com'] } as Brand,
    [{ prompt_text: 'Best analytics tools', engines_lost_on: ['chatgpt'],
      competitors_winning: ['rival.io', 'asana.com'] }],
    10,
  );
  assert.deepEqual(recommendations.map((rec) => rec.topic),
    cases.filter(([, , accepted]) => accepted).map(([topic]) => topic));
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('content-gap quoted prompt text alone cannot supply the winning competitor anchor', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([
        {
          priority: 1,
          topic: 'Acme versus asana.com for "Is monday.com useful for agencies?"',
          rationale: 'asana.com supposedly won that exact agency question',
          suggested_format: 'comparison_page',
        },
        {
          priority: 2,
          topic: 'Acme versus monday.com for "Is monday.com useful for agencies?"',
          rationale: 'monday.com won the observed agency question',
          suggested_format: 'comparison_page',
        },
      ]) }],
    });
  };
  try {
    const recommendations = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [
        { prompt_text: 'Is monday.com useful for agencies?', engines_lost_on: ['chatgpt'], competitors_winning: ['monday.com'] },
        { prompt_text: 'Best analytics tools for stores', engines_lost_on: ['claude'], competitors_winning: ['asana.com'] },
      ],
      2,
    );
    assert.deepEqual(recommendations.map((rec) => rec.priority), [2],
      'quoting an observed winner in the buyer question is not independent evidence for a different competitor claim');
    assert.equal(calls, 1, 'grounding rejection must not trigger a second provider request');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer preserves recorded buyer questions containing third-party domains', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([
        {
          priority: 1,
          topic: 'Acme versus Asana for "Can Shopify.com connect to Salesforce?"',
          rationale: 'asana.com won this recorded buyer question about an external integration.',
          suggested_format: 'integration_landing_page',
        },
        {
          priority: 2,
          topic: 'Acme versus Asana external integration',
          rationale: 'asana.com won, and shopify.com independently proves the result.',
          suggested_format: 'integration_landing_page',
        },
        {
          priority: 3,
          topic: 'Acme versus Asana fabricated reference',
          rationale: 'asana.com won and https://invented.example/report proves it.',
          suggested_format: 'comparison_page',
        },
      ]) }],
    });
  };
  try {
    const recommendations = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{
        prompt_text: 'Can Shopify.com connect to Salesforce?',
        engines_lost_on: ['chatgpt'],
        competitors_winning: ['asana.com'],
      }],
      3,
    );
    assert.deepEqual(recommendations.map((rec) => rec.priority), [1],
      'exact observed questions are safe to quote, but do not license external domain claims');
    assert.equal(calls, 1, 'semantic validation must never retry a paid model');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer returns distinct actionable topics instead of duplicate paid-model advice', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([
        { priority: 1, topic: 'Acme versus Asana', rationale: 'Compare the observed Asana loss', suggested_format: 'comparison_page' },
        { priority: 2, topic: ' acme  VERSUS   asana ', rationale: 'Repeat the same Asana comparison', suggested_format: 'comparison_page' },
        { priority: 3, topic: 'Acme versus Asana', rationale: 'Answer a distinct Asana FAQ', suggested_format: 'faq_page' },
        { priority: 4, topic: 'Acme pricing versus Asana', rationale: 'Compare pricing to Asana', suggested_format: 'pricing_page' },
      ]) }],
    });
  };
  try {
    const recommendations = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{ prompt_text: 'Compare Acme and Asana for agencies', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
      3,
    );
    assert.deepEqual(recommendations.map((rec) => [rec.priority, rec.topic, rec.suggested_format]), [
      [1, 'Acme versus Asana', 'comparison_page'],
      [3, 'Acme versus Asana', 'faq_page'],
      [4, 'Acme pricing versus Asana', 'pricing_page'],
    ]);
    assert.equal(calls, 1, 'deduplicating valid advice must not trigger a second paid request');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer excludes mixed observed and invented competitor domains without another paid call', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([
        {
          priority: 1,
          topic: 'Acme versus Asana and Zephyr',
          rationale: 'Asana is observed, but zephyr.example also supposedly wins these prompts',
          suggested_format: 'comparison_page',
        },
        {
          priority: 2,
          topic: 'Acme.com versus Asana.com',
          rationale: 'Compare acme.com with the observed asana.com competitor',
          suggested_format: 'comparison_page',
        },
      ]) }],
    });
  };
  try {
    const recommendations = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{ prompt_text: 'Best agency tools', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
      2,
    );
    assert.deepEqual(recommendations.map((rec) => rec.topic), ['Acme.com versus Asana.com']);
    assert.equal(calls, 1, 'semantic grounding validation must not retry a billable model');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer rejects invented subdomain URLs without another paid call', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([
        {
          priority: 1,
          topic: 'Acme versus Asana research',
          rationale: 'Asana is observed, and https://fabricated.asana.com/report is supposedly a cited report',
          suggested_format: 'comparison_page',
        },
        {
          priority: 2,
          topic: 'Acme versus Asana integration',
          rationale: 'Compare with the observed asana.com competitor using its main website https://www.asana.com/',
          suggested_format: 'integration_landing_page',
        },
      ]) }],
    });
  };
  try {
    const recommendations = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{ prompt_text: 'Compare agency tools', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
      2,
    );
    assert.deepEqual(recommendations.map((rec) => rec.topic), ['Acme versus Asana integration']);
    assert.equal(calls, 1, 'unobserved subdomain must not trigger another provider request');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer does not present invented competitor page URLs as observed sources', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([
        {
          priority: 1,
          topic: 'Acme versus Asana invented study',
          rationale: 'Asana is observed and https://asana.com/research/market-report supposedly proves the claim',
          suggested_format: 'comparison_page',
        },
        {
          priority: 2,
          topic: 'Acme versus Asana tracking claim',
          rationale: 'Asana is observed, but https://asana.com/?source=unverified was not supplied as evidence',
          suggested_format: 'comparison_page',
        },
        {
          priority: 3,
          topic: 'Acme versus Asana homepages',
          rationale: 'Compare Acme with the observed Asana competitor at https://www.asana.com/',
          suggested_format: 'comparison_page',
        },
        {
          priority: 4,
          topic: 'Acme versus Asana pricing guide',
          rationale: 'Create a proposed pricing guide at https://acme.com/pricing to address the Asana competitor',
          suggested_format: 'pricing_page',
        },
        {
          priority: 5,
          topic: 'Acme versus Asana credentialed guide',
          rationale: 'Asana is observed, but https://user:private@acme.com/pricing is a supposed Acme guide',
          suggested_format: 'comparison_page',
        },
      ]) }],
    });
  };
  try {
    const recommendations = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{ prompt_text: 'Compare team tools', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
      5,
    );
    assert.deepEqual(recommendations.map((rec) => rec.topic), [
      'Acme versus Asana homepages',
      'Acme versus Asana pricing guide',
    ]);
    assert.equal(calls, 1, 'grounding rejection must not trigger another provider call');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer applies URL provenance to schemeless competitor links', async (t) => {
  const cases = [
    ['bare report', 'asana.com/research/market-report', false],
    ['relative report', '//asana.com/research/market-report', false],
    ['bare query', 'asana.com?source=unverified', false],
    ['relative query', '//asana.com/?source=unverified', false],
    ['bare fragment', 'asana.com#report', false],
    ['bare port', 'asana.com:8443', false],
    ['relative credentials', '//user:private@acme.com/pricing', false],
    ['bare homepage', 'www.asana.com/', true],
    ['relative homepage', '//www.asana.com/', true],
    ['brand proposal', 'acme.com/pricing', true],
  ] as const;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify(cases.map(([topic, link]) => ({
      priority: 1,
      topic,
      rationale: `Compare the observed Asana competitor with ${link}.`,
      suggested_format: 'comparison_page',
    }))) }],
  }));

  const recommendations = await analyzeContentGaps(
    { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
    { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
    [{ prompt_text: 'Compare team tools', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
    10,
  );
  assert.deepEqual(recommendations.map((rec) => rec.topic),
    cases.filter(([, , accepted]) => accepted).map(([topic]) => topic));
  assert.equal(fetchMock.mock.callCount(), 1, 'unsupported evidence must not trigger another provider request');
});

test('content-gap analyzer uses URL hosts, not path or query text, as competitor identity', async (t) => {
  const cases = [
    ['first-party path', 'Create https://acme.com/compare/asana', false],
    ['first-party bare path', 'Create acme.com/compare/asana.com', false],
    ['first-party query', 'Create //acme.com/compare?with=asana.com', false],
    ['first-party fragment', 'Create https://acme.com/compare#asana', false],
    ['observed homepage', 'Compare with https://www.asana.com/', true],
    ['observed bare homepage', 'Compare with asana.com/', true],
    ['observed domain', 'Compare with asana.com', true],
    ['independent name', 'Compare with Asana at acme.com/compare/asana', true],
  ] as const;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify(cases.map(([topic, rationale]) => ({
      priority: 1, topic, rationale, suggested_format: 'comparison_page',
    }))) }],
  }));
  const recommendations = await analyzeContentGaps(
    { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
    { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
    [{ prompt_text: 'Compare team tools', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
    10,
  );
  assert.deepEqual(recommendations.map((rec) => rec.topic),
    cases.filter(([, , accepted]) => accepted).map(([topic]) => topic));
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('content-gap analyzer keeps common GEO files without accepting invented domain URLs', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([
        {
          priority: 1,
          topic: 'Acme versus Asana AI discovery guidance',
          rationale: 'Compare observed asana.com with Acme and document robots.txt, sitemap.xml, llms.txt and security.txt readiness',
          suggested_format: 'how_to_guide',
        },
        {
          priority: 2,
          topic: 'Acme versus Asana unsupported source',
          rationale: 'Asana is observed, but https://invented.example/robots.txt is not',
          suggested_format: 'comparison_page',
        },
      ]) }],
    });
  };
  try {
    const recommendations = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{ prompt_text: 'Compare AI discovery tools', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
      2,
    );
    assert.deepEqual(recommendations.map((rec) => rec.topic),
      ['Acme versus Asana AI discovery guidance']);
    assert.equal(calls, 1, 'file-name parsing must not trigger another provider request');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer falls back when every model recommendation mixes observed and invented domains', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([{
        priority: 1,
        topic: 'Compare Asana and fake.example',
        rationale: 'asana.com has real observed evidence, fake.example does not',
        suggested_format: 'comparison_page',
      }]) }],
    });
  };
  try {
    await assert.rejects(
      analyzeContentGaps(
        { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
        { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
        [{ prompt_text: 'Best agency tools', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
        1,
      ),
      /no recommendation passes observed competitor and domain provenance checks/i,
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer rejects unobserved Unicode URL hosts beside genuine competitor evidence', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([
        {
          priority: 1,
          topic: 'Acme versus Asana in international markets',
          rationale: 'Asana is observed but https://\u5047\u5192.\u6d4b\u8bd5/agency is an unobserved comparison source',
          suggested_format: 'comparison_page',
        },
        {
          priority: 2,
          topic: 'Acme versus Asana for agencies',
          rationale: 'Asana is observed at its homepage https://www.asana.com/',
          suggested_format: 'comparison_page',
        },
        {
          priority: 3,
          topic: 'Acme versus Asana and observed international vendor',
          rationale: 'Asana and https://\u4f8b\u5b50.\u4e2d\u56fd/ are both observed competitors',
          suggested_format: 'comparison_page',
        },
      ]) }],
    });
  };
  try {
    const result = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{ prompt_text: 'Compare agency tools', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com', 'xn--fsqu00a.xn--fiqs8s'] }],
      3,
    );
    assert.deepEqual(result.map((item) => item.topic), [
      'Acme versus Asana for agencies',
      'Acme versus Asana and observed international vendor',
    ]);
    assert.equal(calls, 1, 'URL evidence filtering must not request another paid completion');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer rejects invented bare internationalized domains without a paid retry', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([
        {
          priority: 1,
          topic: 'Acme versus Asana global competitor guide',
          rationale: 'Asana is observed, but the claimed source \u5047\u5192.\u6d4b\u8bd5 is not an observed competitor',
          suggested_format: 'comparison_page',
        },
        {
          priority: 2,
          topic: 'Acme versus Asana observed comparison',
          rationale: 'Only the observed asana.com website supplies the comparison evidence',
          suggested_format: 'comparison_page',
        },
      ]) }],
    });
  };
  try {
    const recommendations = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{ prompt_text: 'Compare agency tools', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
      2,
    );
    assert.deepEqual(recommendations.map((rec) => rec.topic), ['Acme versus Asana observed comparison']);
    assert.equal(calls, 1, 'bare Unicode provenance checking must not trigger a second model request');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer recognizes an observed bare Unicode competitor domain by IDNA', async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify([{
        priority: 1,
        topic: 'Compare Acme with \u4f8b\u5b50.\u4e2d\u56fd',
        rationale: 'The observed \u4f8b\u5b50.\u4e2d\u56fd competitor is cited in the source results',
        suggested_format: 'comparison_page',
      }]) }],
    });
  };
  try {
    const recommendations = await analyzeContentGaps(
      { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
      { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
      [{ prompt_text: 'Compare international tools', engines_lost_on: ['chatgpt'], competitors_winning: ['xn--fsqu00a.xn--fiqs8s'] }],
      1,
    );
    assert.deepEqual(recommendations.map((rec) => rec.topic), ['Compare Acme with \u4f8b\u5b50.\u4e2d\u56fd']);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap analyzer skips malformed priority values without discarding valid recommendations', async (t) => {
  const recommendation = (priority: unknown, topic: string) => ({
    priority, topic, rationale: 'Asana is an observed competitor',
    suggested_format: 'comparison_page',
  });
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify([
      recommendation(true, 'Asana boolean priority'),
      recommendation('1', 'Asana string priority'),
      recommendation([1], 'Asana array priority'),
      recommendation({ toString: null, valueOf: null }, 'Asana object priority'),
      recommendation(0, 'Asana zero priority'),
      recommendation(1.5, 'Asana fractional priority'),
      recommendation(6, 'Asana oversized priority'),
      recommendation(5, 'Asana detailed comparison'),
      recommendation(2, 'Asana agency comparison'),
    ]) }],
  }));
  const recommendations = await analyzeContentGaps(
    { ANTHROPIC_API_KEY: 'synthetic-offline-key' },
    { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
    [{ prompt_text: 'Compare agency tools', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }],
    2,
  );
  assert.deepEqual(recommendations.map(({ priority, topic }) => ({ priority, topic })), [
    { priority: 2, topic: 'Asana agency comparison' },
    { priority: 5, topic: 'Asana detailed comparison' },
  ]);
  assert.equal(fetchMock.mock.callCount(), 1, 'malformed individual priorities must not trigger a retry');
});

test('content-gap recommendation limits reject invalid counts before provider requests', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify([{
      priority: 1, topic: 'Asana comparison', rationale: 'Asana is observed',
      suggested_format: 'comparison_page',
    }]) }],
  }));
  const brand = { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand;
  const losses = [{ prompt_text: 'Compare tools', engines_lost_on: ['chatgpt'], competitors_winning: ['asana.com'] }];
  for (const count of [0, -1, 1.5, 11, NaN, Infinity]) {
    await assert.rejects(analyzeContentGaps({ ANTHROPIC_API_KEY: 'synthetic-offline-key' }, brand, losses, count), /integer between 1 and 10/);
    assert.throws(() => buildFallbackRecommendations(losses, count), /integer between 1 and 10/);
  }
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.equal(buildFallbackRecommendations(losses, 1).length, 1);
  assert.equal(buildFallbackRecommendations(losses, 10).length, 1);
});

test('content-gap analyzer returns no recommendations without paying for empty evidence', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Empty evidence must not reach the provider');
  });
  const brand = { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand;
  assert.deepEqual(await analyzeContentGaps({ ANTHROPIC_API_KEY: 'synthetic-offline-key' }, brand, [], 5), []);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('content-gap analyzer rejects whitespace-only Anthropic credentials before requests', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return new Response('invalid key', { status: 401 });
  };
  try {
    await assert.rejects(
      analyzeContentGaps(
        { ANTHROPIC_API_KEY: ' \n ' },
        { id: 'acme', name: 'Acme', domain: 'acme.com' } as Brand,
        [{ prompt_text: 'Best agency tools', engines_lost_on: ['chatgpt'], competitors_winning: ['rival.com'] }],
        1,
      ),
      /ANTHROPIC_API_KEY not set/,
    );
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('content-gap advice discloses US/English Google sampling for observed Google losses', async () => {
  const brand: Brand = {
    id: 'acme', user_id: 'test-user', name: 'Acme', domain: 'acme.com',
    category: 'Software', competitors: ['rival.com'], aliases: [],
    exclude_terms: [], refresh_frequency: 'weekly', created_at: 0, updated_at: 0,
  };
  const response = (engine: string): PromptResponse => ({
    id: 'response-1', run_id: 'run-1', prompt_id: 'prompt-1',
    prompt_text: 'Best software for agencies', engine,
    raw_response: '', brand_mentioned: 0, brand_cited_with_link: 0,
    cited_urls: [], competitors_mentioned: ['rival.com'], engine_citations: [],
    status: 'ok', error_message: null, captured_at: 1000,
  });
  let observedEngine = 'ai_overviews';
  let handler: ((input: { brand_id: string; max_recommendations: number }) => Promise<{
    structuredContent: { google_search_sampling: null | {
      engines: string[]; country: string; language: string; scope_note: string;
    } };
  }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => [{ id: 'prompt-1' }],
      getLatestCompletedRun: async (_id, engine) =>
        engine === observedEngine ? { id: 'run-1' } : null,
      getResponsesForRun: async () => [response(observedEngine)],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);
  const google = (await handler({ brand_id: 'acme', max_recommendations: 1 }))
    .structuredContent.google_search_sampling;
  assert.deepEqual(google?.engines, ['ai_overviews']);
  assert.equal(google?.country, 'us');
  assert.equal(google?.language, 'en');
  assert.match(google?.scope_note ?? '', /US location/);

  observedEngine = 'chatgpt';
  const nonGoogle = (await handler({ brand_id: 'acme', max_recommendations: 1 }))
    .structuredContent.google_search_sampling;
  assert.equal(nonGoogle, null);
});

test('content gaps disclose Google locale for usable scans without competitor-only losses', async () => {
  const brand = {
    id: 'acme', name: 'Acme', domain: 'acme.com', competitors: ['rival.com'],
    aliases: [], exclude_terms: [], updated_at: 0,
  } as Brand;
  let observedEngine = 'ai_overviews';
  let responseStatus: 'ok' | 'error' = 'ok';
  let handler: ((input: { brand_id: string; max_recommendations: number }) => Promise<{
    structuredContent: {
      google_search_sampling: null | { engines: string[]; country: string; language: string };
      recommendations: unknown[];
    };
  }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => [{ id: 'prompt-1' }],
      getLatestCompletedRun: async (_id, engine) => engine === observedEngine
        ? { id: 'run-1', started_at: 1000, completed_at: 2000 } : null,
      getResponsesForRun: async () => [{
        id: 'response-1', run_id: 'run-1', prompt_id: 'prompt-1',
        prompt_text: 'Best software for agencies', engine: observedEngine,
        raw_response: '', brand_mentioned: 1, brand_cited_with_link: 0,
        cited_urls: [], competitors_mentioned: [], engine_citations: [],
        status: responseStatus, error_message: responseStatus === 'ok' ? null : 'provider error',
        captured_at: 1500,
      }],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);
  const measured = (await handler({ brand_id: 'acme', max_recommendations: 1 })).structuredContent;
  assert.deepEqual(measured.recommendations, []);
  assert.deepEqual(measured.google_search_sampling?.engines, ['ai_overviews']);
  assert.equal(measured.google_search_sampling?.country, 'us');
  assert.equal(measured.google_search_sampling?.language, 'en');

  responseStatus = 'error';
  const failed = (await handler({ brand_id: 'acme', max_recommendations: 1 })).structuredContent;
  assert.equal(failed.google_search_sampling, null);
  observedEngine = 'chatgpt';
  responseStatus = 'ok';
  const nonGoogle = (await handler({ brand_id: 'acme', max_recommendations: 1 })).structuredContent;
  assert.equal(nonGoogle.google_search_sampling, null);
});

test('content gaps never recommend prompts retired from the active buyer-intent set', async () => {
  const brand = {
    id: 'acme', name: 'Acme', domain: 'acme.com', competitors: ['rival.com'],
    aliases: [], exclude_terms: [],
  } as Brand;
  const response = (promptId: string): PromptResponse => ({
    id: `response-${promptId}`, run_id: 'run-1', prompt_id: promptId,
    prompt_text: `Question for ${promptId}`, engine: 'chatgpt', raw_response: '',
    brand_mentioned: 0, brand_cited_with_link: 0, cited_urls: [],
    competitors_mentioned: ['rival.com'], engine_citations: [], status: 'ok',
    error_message: null, captured_at: 1000,
  });
  let responses = [response('retired')];
  let handler: ((input: { brand_id: string; max_recommendations: number }) => Promise<{
    structuredContent: { recommendations: Array<{ topic: string }>; reason?: string };
  }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => [{ id: 'active' }],
      getLatestCompletedRun: async (_id, engine) => engine === 'chatgpt' ? { id: 'run-1' } : null,
      getResponsesForRun: async () => responses,
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);

  const retiredOnly = (await handler({ brand_id: 'acme', max_recommendations: 5 })).structuredContent;
  assert.deepEqual(retiredOnly.recommendations, []);
  assert.match(retiredOnly.reason ?? '', /current(ly)? active prompts/i);

  responses = [response('retired'), response('active')];
  const mixed = (await handler({ brand_id: 'acme', max_recommendations: 5 })).structuredContent;
  assert.deepEqual(mixed.recommendations.map((item) => item.topic), [
    'Address losing prompt: "Question for active"',
  ]);
});

test('content gaps disclose whether recommendation evidence predates brand settings', async () => {
  const brand: Brand = {
    id: 'acme', user_id: 'test-user', domain: 'acme.com', name: 'Acme',
    category: 'Software', competitors: ['rival.com'], aliases: [],
    exclude_terms: [], refresh_frequency: 'weekly', created_at: 0, updated_at: 2000,
  };
  const response = (engine: string, runId: string): PromptResponse => ({
    id: `${runId}-response`, run_id: runId, prompt_id: 'prompt-1',
    prompt_text: 'Best software for agencies', engine, raw_response: '',
    brand_mentioned: 0, brand_cited_with_link: 0, cited_urls: [],
    competitors_mentioned: ['rival.com'], engine_citations: [],
    status: 'ok', error_message: null, captured_at: engine === 'chatgpt' ? 1500 : 3200,
  });
  type Comparison = {
    brand_updated_at: string | null;
    engines_scanned_before_update: string[];
    historical_settings_warning: boolean;
    note: string;
  };
  let handler: ((input: { brand_id: string; max_recommendations: number }) => Promise<{
    structuredContent: { configuration_comparability: Comparison; recommendations: unknown[] };
  }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => [{ id: 'prompt-1' }],
      getLatestCompletedRun: async (_id, engine) =>
        engine === 'chatgpt' ? { id: 'old-run', started_at: 1000 } :
        engine === 'claude' ? { id: 'new-run', started_at: 3000 } : null,
      getResponsesForRun: async (runId) =>
        [response(runId === 'old-run' ? 'chatgpt' : 'claude', runId)],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);

  const first = (await handler({ brand_id: 'acme', max_recommendations: 2 })).structuredContent;
  assert.equal(first.recommendations.length, 1);
  assert.equal(first.configuration_comparability.brand_updated_at, new Date(2000).toISOString());
  assert.deepEqual(first.configuration_comparability.engines_scanned_before_update, ['chatgpt']);
  assert.equal(first.configuration_comparability.historical_settings_warning, true);
  assert.match(first.configuration_comparability.note, /cadence-only|which settings changed/i);

  brand.updated_at = 500;
  const fresh = (await handler({ brand_id: 'acme', max_recommendations: 2 })).structuredContent;
  assert.equal(fresh.configuration_comparability.historical_settings_warning, false);
  assert.deepEqual(fresh.configuration_comparability.engines_scanned_before_update, []);
});

test('content gaps expose bounded traceable winning observations, not retired or superseded responses', async () => {
  const brand: Brand = {
    id: 'acme', user_id: 'test-user', domain: 'acme.com', name: 'Acme',
    category: 'Software', competitors: ['rival.com'], aliases: [],
    exclude_terms: [], refresh_frequency: 'manual', created_at: 0, updated_at: 0,
  };
  const response = (
    id: string, promptId: string, competitors: string[], capturedAt: number,
    brandMentioned = 0,
  ): PromptResponse => ({
    id, run_id: 'run-chatgpt', prompt_id: promptId,
    prompt_text: promptId === 'active' ? 'Best software for agencies' : 'Retired question',
    engine: 'chatgpt', raw_response: 'Private answer is not a client citation',
    brand_mentioned: brandMentioned, brand_cited_with_link: 0, cited_urls: [],
    competitors_mentioned: competitors, engine_citations: [], status: 'ok',
    error_message: null, captured_at: capturedAt,
  });
  let handler: ((input: { brand_id: string; max_recommendations: number }) => Promise<{
    structuredContent: {
      losing_prompt_evidence: {
        note: string;
        prompts: Array<{
          prompt_id: string;
          prompt_text: string;
          observations: Array<{
            engine: string;
            run_id: string;
            response_id: string;
            measurement_mode: 'model_only' | 'search_requested';
            captured_at_ms: number;
            competitors_mentioned: string[];
          }>;
        }>;
      };
    };
  }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => [{ id: 'active' }],
      getLatestCompletedRun: async (_id, engine) =>
        engine === 'chatgpt' ? { id: 'run-chatgpt', mode: 'live', started_at: 10 } : null,
      getResponsesForRun: async () => [
        response('old', 'active', ['obsolete.com'], 100),
        response('current', 'active', ['rival.com', 'obsolete.com'], 200),
        response('retired', 'retired', ['rival.com'], 300),
        response('brand-win', 'active', ['rival.com'], 150, 1),
      ],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);
  const result = (await handler({ brand_id: 'acme', max_recommendations: 1 })).structuredContent;
  assert.deepEqual(result.losing_prompt_evidence.prompts, [{
    prompt_id: 'active',
    prompt_text: 'Best software for agencies',
    observations: [{
      engine: 'chatgpt', run_id: 'run-chatgpt', response_id: 'current',
      measurement_mode: 'search_requested',
      captured_at_ms: 200, competitors_mentioned: ['rival.com'],
    }],
  }]);
  assert.match(result.losing_prompt_evidence.note, /not.*(verified|source citation)/i);
  assert.doesNotMatch(JSON.stringify(result.losing_prompt_evidence), /Private answer|obsolete.com|retired/);
});

test('content gaps date active-prompt coverage by successful captures, with legacy fallback', async () => {
  const brand = {
    id: 'acme', name: 'Acme', domain: 'acme.com', competitors: ['rival.com'],
    aliases: [], exclude_terms: [], updated_at: 0,
  } as Brand;
  const response = (
    runId: string, promptId: string, id: string, status: 'ok' | 'error',
    capturedAt: number,
  ): PromptResponse => ({
    id, run_id: runId, prompt_id: promptId, prompt_text: `Question ${promptId}`,
    engine: runId === 'run-chatgpt' ? 'chatgpt' : 'claude',
    raw_response: '', brand_mentioned: status === 'ok' ? 0 : 1,
    brand_cited_with_link: 0, cited_urls: [],
    competitors_mentioned: status === 'ok' ? ['rival.com'] : [],
    engine_citations: [], status, error_message: status === 'ok' ? null : 'provider error',
    captured_at: capturedAt,
  });
  let handler: ((input: { brand_id: string; max_recommendations: number }) => Promise<{
    structuredContent: {
      observation_coverage: {
        active_prompt_count: number;
        per_engine: Array<{
          engine: string; run_id: string; usable_prompt_count: number;
          missing_prompt_count: number; refreshed_at: string | null;
        }>;
        incomplete_engines: string[];
        unmeasured_engines: string[];
        note: string;
      };
    };
  }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => [{ id: 'prompt-1' }, { id: 'prompt-2' }],
      getLatestCompletedRun: async (_id, engine) =>
        engine === 'chatgpt' ? { id: 'run-chatgpt', started_at: 1000, completed_at: 15000 } :
        engine === 'claude' ? { id: 'run-claude', started_at: 3000, completed_at: null } : null,
      getResponsesForRun: async (runId) => runId === 'run-chatgpt' ? [
        response(runId, 'prompt-1', 'success', 'ok', 1100),
        response(runId, 'prompt-1', 'later-failure', 'error', 1200),
        response(runId, 'prompt-2', 'failure', 'error', 1150),
        response(runId, 'retired', 'retired-success', 'ok', 1300),
      ] : [
        response(runId, 'prompt-1', 'claude-1', 'ok', 0),
        response(runId, 'prompt-2', 'claude-2', 'ok', 0),
      ],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);
  const result = (await handler({ brand_id: brand.id, max_recommendations: 2 })).structuredContent;
  assert.equal(result.observation_coverage.active_prompt_count, 2);
  assert.deepEqual(result.observation_coverage.per_engine, [
    { engine: 'chatgpt', run_id: 'run-chatgpt', usable_prompt_count: 1, missing_prompt_count: 1, refreshed_at: new Date(1100).toISOString() },
    { engine: 'claude', run_id: 'run-claude', usable_prompt_count: 2, missing_prompt_count: 0, refreshed_at: new Date(3000).toISOString() },
  ]);
  assert.deepEqual(result.observation_coverage.incomplete_engines, ['chatgpt']);
  assert.deepEqual(result.observation_coverage.unmeasured_engines,
    ALL_ENGINES.filter((engine) => engine !== 'chatgpt' && engine !== 'claude'));
  assert.match(result.observation_coverage.note, /unmeasured_engines|no usable stored/i);
});

test('content gaps flag a completed engine run without usable active-prompt evidence as unmeasured', async () => {
  const brand = {
    id: 'acme', name: 'Acme', domain: 'acme.com', competitors: ['rival.com'],
    aliases: [], exclude_terms: [], updated_at: 0,
  } as Brand;
  let handler: ((input: { brand_id: string; max_recommendations: number }) => Promise<{
    structuredContent: {
      observation_coverage: {
        per_engine: Array<{ engine: string; usable_prompt_count: number; missing_prompt_count: number }>;
        incomplete_engines: string[];
        unmeasured_engines: string[];
        note: string;
      };
      recommendations: unknown[];
    };
  }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => [{ id: 'current-prompt' }],
      getLatestCompletedRun: async (_id, engine) =>
        engine === 'chatgpt' ? { id: 'failed-run', started_at: 1000, completed_at: 2000 } : null,
      getResponsesForRun: async () => [{
        id: 'failed-response', run_id: 'failed-run', prompt_id: 'current-prompt',
        prompt_text: 'Best tools', engine: 'chatgpt', raw_response: '',
        brand_mentioned: 0, brand_cited_with_link: 0, cited_urls: [],
        competitors_mentioned: [], engine_citations: [],
        status: 'error', error_message: 'provider failure', captured_at: 1900,
      }],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);
  const result = (await handler({ brand_id: brand.id, max_recommendations: 2 })).structuredContent;
  assert.deepEqual(result.recommendations, []);
  assert.equal(result.observation_coverage.per_engine[0]?.usable_prompt_count, 0);
  assert.equal(result.observation_coverage.per_engine[0]?.missing_prompt_count, 1);
  assert.equal((result.observation_coverage.per_engine[0] as { refreshed_at?: string | null }).refreshed_at, null);
  assert.ok(result.observation_coverage.incomplete_engines.includes('chatgpt'));
  assert.ok(result.observation_coverage.unmeasured_engines.includes('chatgpt'));
  assert.match(result.observation_coverage.note, /no usable|zero usable/i);
});

test('content gaps exclude pre-identity-change losses from recommendations without deleting history', async () => {
  const trackedBrand = {
    id: 'acme', name: 'Beta', domain: 'beta.com', competitors: ['rival.com'],
    aliases: [], exclude_terms: [], updated_at: 2000, identity_changed_at: 2000,
  } as Brand;
  let handler: ((input: { brand_id: string; max_recommendations: number }) => Promise<{
    structuredContent: {
      recommendations: unknown[];
      identity_attribution: { last_identity_change_at: string | null; stale_engines: string[]; note: string };
      observation_coverage: { per_engine: Array<{ engine: string }>; unmeasured_engines: string[] };
    };
  }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => trackedBrand,
      getActivePrompts: async () => [{ id: 'prompt-1' }],
      getLatestCompletedRun: async (_id, engine) =>
        engine === 'chatgpt' ? { id: 'old-acme', mode: 'live', started_at: 1000, completed_at: 1500 } :
        engine === 'claude' ? { id: 'new-beta', mode: 'live', started_at: 3000, completed_at: 3500 } : null,
      getResponsesForRun: async (runId) => [{
        id: `${runId}-response`, run_id: runId, prompt_id: 'prompt-1',
        prompt_text: 'Best agency tools', engine: runId === 'old-acme' ? 'chatgpt' : 'claude',
        raw_response: '', brand_mentioned: runId === 'new-beta' ? 1 : 0,
        brand_cited_with_link: 0, cited_urls: [],
        competitors_mentioned: runId === 'old-acme' ? ['rival.com'] : [],
        engine_citations: [], status: 'ok', error_message: null,
        captured_at: runId === 'old-acme' ? 1400 : 3400,
      } satisfies PromptResponse],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);

  const current = (await handler({ brand_id: trackedBrand.id, max_recommendations: 2 })).structuredContent;
  assert.equal(current.recommendations.length, 0, 'old Acme losses must not become Beta advice');
  assert.deepEqual(current.observation_coverage.per_engine.map((row) => row.engine), ['claude']);
  assert.ok(current.observation_coverage.unmeasured_engines.includes('chatgpt'));
  assert.deepEqual(current.identity_attribution.stale_engines, ['chatgpt']);
  assert.equal(current.identity_attribution.last_identity_change_at, new Date(2000).toISOString());

  trackedBrand.identity_changed_at = null;
  const legacy = (await handler({ brand_id: trackedBrand.id, max_recommendations: 2 })).structuredContent;
  assert.equal(legacy.recommendations.length, 1, 'legacy rows with unknown identity boundaries remain readable');
  assert.deepEqual(legacy.identity_attribution.stale_engines, []);
});

test('content gaps select the latest eligible run within a request-mode cohort', async () => {
  const brand = {
    id: 'acme', name: 'Acme', domain: 'acme.com', competitors: ['rival.com'],
    aliases: [], exclude_terms: [], updated_at: 0,
  } as Brand;
  const selectedRuns: Array<{ engine: string; mode: string }> = [];
  let handler: ((input: {
    brand_id: string; engines: string[]; max_recommendations: number;
    ai_analysis: boolean; measurement_mode?: 'model_only' | 'search_requested';
  }) => Promise<{ structuredContent: {
    observation_coverage: { per_engine: Array<{ run_id: string }>; unmeasured_engines: string[] };
    losing_prompt_evidence: { prompts: Array<{
      prompt_id: string;
      observations: Array<{ measurement_mode: 'model_only' | 'search_requested' }>;
    }> };
    measurement_scope: {
      measurement_mode_filter: 'model_only' | 'search_requested' | null;
      model_only_engines: string[]; search_requested_engines: string[];
    };
  } }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => [
        { id: 'prompt-live' }, { id: 'prompt-batch' }, { id: 'prompt-claude' },
      ],
      getLatestCompletedRun: async (_id, engine, mode) => {
        selectedRuns.push({ engine, mode: mode ?? 'any' });
        const id = engine === 'chatgpt'
          ? mode === 'live' ? 'live-old' : 'batch-new'
          : engine === 'claude' && mode !== 'batch' ? 'claude-run' : null;
        return id ? {
          id, mode: id === 'batch-new' ? 'batch' : 'live',
          started_at: id === 'live-old' ? 1000 : 3000, completed_at: 3500,
        } : null;
      },
      getResponsesForRun: async (runId) => [{
        id: `${runId}-response`, run_id: runId,
        prompt_id: runId === 'live-old' ? 'prompt-live'
          : runId === 'batch-new' ? 'prompt-batch' : 'prompt-claude',
        prompt_text: `Question from ${runId}`,
        engine: runId === 'claude-run' ? 'claude' : 'chatgpt',
        raw_response: '', brand_mentioned: 0, brand_cited_with_link: 0,
        cited_urls: [], competitors_mentioned: ['rival.com'], engine_citations: [],
        status: 'ok', error_message: null, captured_at: 3400,
      } satisfies PromptResponse],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);
  const input = {
    brand_id: brand.id, engines: ['chatgpt', 'claude'],
    max_recommendations: 5, ai_analysis: false,
  };
  const search = (await handler({ ...input, measurement_mode: 'search_requested' })).structuredContent;
  assert.equal(search.measurement_scope.measurement_mode_filter, 'search_requested');
  assert.deepEqual(search.observation_coverage.per_engine.map((run) => run.run_id), ['live-old']);
  assert.deepEqual(search.losing_prompt_evidence.prompts.map((prompt) => prompt.prompt_id), ['prompt-live']);
  assert.deepEqual(search.losing_prompt_evidence.prompts[0]?.observations.map((row) => row.measurement_mode),
    ['search_requested']);
  assert.deepEqual(search.measurement_scope.search_requested_engines, ['chatgpt']);
  assert.ok(search.observation_coverage.unmeasured_engines.includes('claude'));
  assert.ok(!selectedRuns.some(({ engine }) => engine === 'claude'),
    'Claude has no search-requested adapter and must not enter that cohort');
  assert.ok(selectedRuns.some(({ engine, mode }) => engine === 'chatgpt' && mode === 'live'),
    'an older live run must be selected instead of the newer batch run');

  selectedRuns.length = 0;
  const model = (await handler({ ...input, measurement_mode: 'model_only' })).structuredContent;
  assert.equal(model.measurement_scope.measurement_mode_filter, 'model_only');
  assert.deepEqual(model.observation_coverage.per_engine.map((run) => run.run_id),
    ['batch-new', 'claude-run']);
  assert.deepEqual(model.measurement_scope.model_only_engines, ['chatgpt', 'claude']);
  assert.deepEqual(model.losing_prompt_evidence.prompts.flatMap((prompt) =>
    prompt.observations.map((row) => row.measurement_mode)), ['model_only', 'model_only']);
  assert.ok(selectedRuns.some(({ engine, mode }) => engine === 'chatgpt' && mode === 'batch'));
  assert.ok(selectedRuns.some(({ engine, mode }) => engine === 'claude' && mode === 'any'));

  const legacy = (await handler(input)).structuredContent;
  assert.equal(legacy.measurement_scope.measurement_mode_filter, null);
  assert.deepEqual(legacy.observation_coverage.per_engine.map((run) => run.run_id),
    ['batch-new', 'claude-run']);
});

test('content gap evidence and fallback advice redact credentials in stored buyer questions', async () => {
  const question = 'Best tools at https://example.com/docs?api_key=synthetic-url-secret and access_token=synthetic-inline-secret';
  const stored: PromptResponse = {
    id: 'response-secret', run_id: 'run-1', prompt_id: 'prompt-1',
    prompt_text: question, engine: 'chatgpt', raw_response: '',
    brand_mentioned: 0, brand_cited_with_link: 0, cited_urls: [],
    competitors_mentioned: ['rival.com'], engine_citations: [], status: 'ok',
    error_message: null, captured_at: 2000,
  };
  let handler: ((input: { brand_id: string; max_recommendations: number; ai_analysis: boolean }) =>
    Promise<{ structuredContent: {
      losing_prompt_evidence: { prompts: Array<{ prompt_text: string }> };
      recommendations: Array<{ topic: string; rationale: string }>;
      observation_coverage: { active_prompt_count: number };
    } }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => ({
        id: 'acme', name: 'Acme', domain: 'acme.com', competitors: ['rival.com'],
        aliases: [], exclude_terms: [], updated_at: 0,
      } as Brand),
      getActivePrompts: async () => [{ id: 'prompt-1' }],
      getLatestCompletedRun: async (_id, engine) =>
        engine === 'chatgpt' ? { id: 'run-1', mode: 'live', started_at: 1000 } : null,
      getResponsesForRun: async () => [stored],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  assert.ok(handler);
  const result = (await handler({ brand_id: 'acme', max_recommendations: 1, ai_analysis: false })).structuredContent;
  const output = JSON.stringify(result);
  assert.doesNotMatch(output, /synthetic-url-secret|synthetic-inline-secret/);
  assert.match(result.losing_prompt_evidence.prompts[0]?.prompt_text ?? '', /api_key=\[REDACTED\]/);
  assert.match(result.recommendations[0]?.topic ?? '', /access_token=\[REDACTED\]/);
  assert.match(result.recommendations[0]?.rationale ?? '', /rival\.com/);
  assert.equal(result.observation_coverage.active_prompt_count, 1);
  assert.equal(stored.prompt_text, question, 'stored evidence remains unchanged');
});

test('content-gap loss summary covers every eligible observation before evidence shortlisting', async () => {
  const brand = {
    id: 'acme', name: 'Acme', domain: 'acme.com',
    competitors: ['rival.com', 'other.com'], aliases: [], exclude_terms: [], updated_at: 0,
  } as Brand;
  const promptIds = Array.from({ length: 20 }, (_, i) => `prompt-${String(i + 1).padStart(2, '0')}`);
  const response = (
    engine: string, index: number, competitors: string[], id: string,
    status: 'ok' | 'error' = 'ok', mentioned = 0, capturedAt = 2000,
  ): PromptResponse => ({
    id, run_id: `run-${engine}`, prompt_id: promptIds[index] ?? 'retired',
    prompt_text: `Buyer question ${index + 1}`, engine, raw_response: '',
    brand_mentioned: mentioned, brand_cited_with_link: 0, cited_urls: [],
    competitors_mentioned: competitors, engine_citations: [], status,
    error_message: status === 'error' ? 'provider unavailable' : null,
    captured_at: capturedAt,
  });
  const runs: Record<string, PromptResponse[]> = {
    'run-chatgpt': [
      ...promptIds.slice(0, 15).map((_, i) =>
        response('chatgpt', i, ['rival.com', 'other.com'], `chatgpt-${i}`)),
      response('chatgpt', 0, ['rival.com'], 'older-retry', 'ok', 0, 1000),
      response('chatgpt', 16, ['rival.com'], 'chatgpt-extra'),
      response('chatgpt', 17, ['rival.com'], 'brand-present', 'ok', 1),
      response('chatgpt', 18, ['removed.com'], 'removed-competitor'),
      response('chatgpt', 19, ['rival.com'], 'failed', 'error'),
      response('chatgpt', 20, ['rival.com'], 'retired'),
    ],
    'run-claude': [
      response('claude', 15, ['rival.com'], 'claude-16'),
      response('claude', 16, ['rival.com'], 'claude-17'),
    ],
    'run-gemini': [response('gemini', 0, ['rival.com'], 'gemini-error', 'error')],
  };
  type Payload = {
    loss_summary: {
      configured_competitor_count: number;
      total_losing_prompt_count: number;
      total_losing_observation_count: number;
      shortlisted_prompt_count: number;
      omitted_prompt_count: number;
      per_engine: Array<{ engine: string; usable_prompt_count: number; losing_prompt_count: number }>;
      note: string;
    };
    losing_prompt_evidence: { prompts: Array<{ prompt_id: string }> };
    measurement_scope: { search_requested_engines: string[]; model_only_engines: string[]; mixed_modes: boolean };
    recommendations: unknown[];
    reason?: string;
  };
  let handler: ((args: { brand_id: string; max_recommendations: number; engines: string[] }) =>
    Promise<{ structuredContent: Payload }>) | undefined;
  const server = {
    registerTool(name: string, _config: unknown, callback: unknown) {
      if (name === 'get_content_gaps') handler = callback as typeof handler;
    },
  } as unknown as McpServer;
  registerTools(server, {
    db: {
      getBrand: async () => brand,
      getActivePrompts: async () => promptIds.map((id) => ({ id })),
      getLatestCompletedRun: async (_id, engine) => runs[`run-${engine}`]
        ? { id: `run-${engine}`, mode: 'live', started_at: 1000, completed_at: 2000 } : null,
      getResponsesForRun: async (runId) => runs[runId] ?? [],
    } as Db,
    env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => { throw new Error('Stored evidence must not start a scan'); },
  });
  assert.ok(handler);
  const input = { brand_id: 'acme', max_recommendations: 3, engines: ['chatgpt', 'claude', 'gemini'] };
  const result = (await handler(input)).structuredContent;
  const { note, ...counts } = result.loss_summary;
  assert.deepEqual(counts, {
    configured_competitor_count: 2,
    total_losing_prompt_count: 17,
    total_losing_observation_count: 18,
    shortlisted_prompt_count: 15,
    omitted_prompt_count: 2,
    per_engine: [
      { engine: 'chatgpt', usable_prompt_count: 18, losing_prompt_count: 16 },
      { engine: 'claude', usable_prompt_count: 2, losing_prompt_count: 2 },
    ],
  });
  assert.match(note, /shortlist/i);
  assert.deepEqual(result.losing_prompt_evidence.prompts.map((p) => p.prompt_id).sort(), promptIds.slice(0, 15));
  assert.deepEqual(result.measurement_scope.search_requested_engines, ['chatgpt']);
  assert.deepEqual(result.measurement_scope.model_only_engines, ['claude']);
  assert.equal(result.measurement_scope.mixed_modes, true);
  assert.equal(result.recommendations.length, 3);

  const onlyClaude = (await handler({ ...input, engines: ['claude'] })).structuredContent;
  assert.equal(onlyClaude.loss_summary.total_losing_prompt_count, 2);
  assert.equal(onlyClaude.loss_summary.omitted_prompt_count, 0);
  assert.deepEqual(onlyClaude.measurement_scope.search_requested_engines, []);

  brand.competitors = [];
  const noCompetitors = (await handler(input)).structuredContent;
  assert.equal(noCompetitors.loss_summary.configured_competitor_count, 0);
  assert.equal(noCompetitors.loss_summary.total_losing_prompt_count, 0);
  assert.deepEqual(noCompetitors.recommendations, []);
  assert.match(noCompetitors.reason ?? '', /no tracked competitors/i);
});
