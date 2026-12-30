import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { EngineName } from './engines.js';

const receiptSchema = z.object({ run_id: z.string(), response_id: z.string() });
type Receipt = z.infer<typeof receiptSchema>;
export type AuditMeasurementMode = 'model_only' | 'search_requested';
export type ObservationReadOptions = {
  brandId: string;
  runId: string;
  responseId: string;
  focusCompetitor?: string;
  focusSourceUrl?: string;
};

const sourceReceipts = z.object({
  top_sources: z.array(z.object({
    per_engine_examples: z.record(z.string(), receiptSchema),
  })),
});
const comparisonReceipts = z.object({
  mention_evidence_samples: z.object({
    brand: z.array(receiptSchema),
    competitors: z.array(z.object({ domain: z.string(), samples: z.array(receiptSchema) })),
  }),
});
const gapReceipts = z.object({
  losing_prompt_evidence: z.object({
    prompts: z.array(z.object({
      observations: z.array(receiptSchema.extend({ competitors_mentioned: z.array(z.string()) })),
    })),
  }),
});

// Exercise the actual registered MCP tools, including output validation,
// without a separate client process, live provider, or report scoring logic.
export async function collectDemoReport(server: McpServer) {
  return collectAuditReport(server, { brandId: 'synthetic-demo', engines: ['chatgpt', 'claude'], days: 30, synthetic: true });
}

// Unlike check_visibility, content-gap coverage is defined even for an
// unscanned brand. Reuse its current-identity and active-question selection
// without including recommendations or private observation receipts.
const readinessCoverage = z.object({
  observation_coverage: z.object({
    active_prompt_count: z.number().int().nonnegative(),
    per_engine: z.array(z.object({
      engine: z.string(), usable_prompt_count: z.number().int().nonnegative(),
      missing_prompt_count: z.number().int().nonnegative(), refreshed_at: z.string().nullable(),
    })),
  }),
  identity_attribution: z.object({ stale_engines: z.array(z.string()) }),
  configuration_comparability: z.object({ engines_scanned_before_update: z.array(z.string()) }),
});

// Assess the latest recorded timestamp for each selected engine, not the age
// of every answer in its sample or the freshness of the provider itself.
export function assessCaptureAge(rows: readonly { engine: string; usable_prompts: number; refreshed_at: string | null }[],
  maxAgeHours: number, nowMs: number) {
  const perEngine = rows.map((row) => {
    const timestamp = row.refreshed_at && row.usable_prompts > 0 ? Date.parse(row.refreshed_at) : NaN;
    const age = nowMs - timestamp;
    const status = !Number.isFinite(age) ? 'unavailable'
      : age < 0 ? 'future_timestamp'
        : age > maxAgeHours * 3_600_000 ? 'too_old' : 'within_limit';
    return { engine: row.engine, status, latest_capture_age_ms: Number.isFinite(age) && age >= 0 ? age : null };
  });
  return {
    checked_at: new Date(nowMs).toISOString(), max_age_hours: maxAgeHours,
    all_within_limit: perEngine.length > 0 && perEngine.every((row) => row.status === 'within_limit'),
    per_engine: perEngine,
    note: 'Checks the latest eligible stored timestamp per engine; older records may use a run timestamp fallback. This does not establish the age of every answer or provider freshness.',
  };
}

type AuditReadinessOptions = {
  brandId: string; engines: EngineName[]; measurementMode?: AuditMeasurementMode; categoryPromptReviewPending: boolean;
  maxCaptureAgeHours?: number;
};

function buildAuditReadiness(contentGaps: unknown, options: AuditReadinessOptions, nowMs = Date.now()) {
  const { observation_coverage, identity_attribution, configuration_comparability } = readinessCoverage.parse(contentGaps);
  const active = observation_coverage.active_prompt_count;
  const coverage = new Map(observation_coverage.per_engine.map((row) => [row.engine, row]));
  const perEngine = options.engines.map((engine) => {
    const row = coverage.get(engine);
    const incompatible = options.measurementMode === 'search_requested' && (engine === 'claude' || engine === 'gemini');
    const usable = row?.usable_prompt_count ?? 0;
    const status = incompatible ? 'incompatible_mode'
      : identity_attribution.stale_engines.includes(engine) ? 'stale_identity'
        : !row ? 'no_eligible_run'
          : usable === 0 ? 'no_usable_active_prompts'
            : usable === active ? 'complete' : 'partial';
    return {
      engine, status, usable_prompts: usable,
      missing_prompts: incompatible ? null : (row?.missing_prompt_count ?? active),
      refreshed_at: row?.refreshed_at ?? null,
      settings_warning: configuration_comparability.engines_scanned_before_update.includes(engine),
    };
  });
  const evidenceStatus = active === 0 ? 'no_active_prompts'
    : !perEngine.some((row) => row.usable_prompts > 0) ? 'no_usable_observations'
      : perEngine.every((row) => row.status === 'complete') ? 'complete' : 'partial';
  return {
    brand_id: options.brandId,
    measurement_mode: options.measurementMode ?? null,
    category_prompt_review_pending: options.categoryPromptReviewPending,
    active_prompt_count: active,
    evidence_status: evidenceStatus,
    per_engine: perEngine,
    ...(options.maxCaptureAgeHours === undefined ? {} : {
      capture_age_check: assessCaptureAge(perEngine, options.maxCaptureAgeHours, nowMs),
    }),
    note: 'Latest eligible stored runs for the selected engines and request mode only. Complete means every current active question has a usable stored response on every selected engine, not that evidence is fresh, the category review is complete, or a full audit export is guaranteed. Missing questions and incompatible modes are unmeasured, not zero visibility. A new scan requires separate authorization and may incur provider charges. No provider calls were made.',
  };
}

export function isAuditReady(readiness: ReturnType<typeof buildAuditReadiness>): boolean {
  return readiness.evidence_status === 'complete' && !readiness.category_prompt_review_pending &&
    readiness.per_engine.every((engine) => !engine.settings_warning) && readiness.capture_age_check?.all_within_limit !== false;
}

export class AuditReadinessBlockedError extends Error {
  constructor(readonly readiness: ReturnType<typeof buildAuditReadiness>) {
    super('Stored audit export blocked by readiness conditions');
  }
}

export async function collectAuditReadiness(server: McpServer, options: AuditReadinessOptions) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'stored-audit-readiness', version: '1' });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name: 'get_content_gaps', arguments: {
      brand_id: options.brandId, engines: options.engines, ai_analysis: false,
      ...(options.measurementMode === undefined ? {} : { measurement_mode: options.measurementMode }),
    } });
    if (result.isError || !result.structuredContent) throw new Error('Stored audit readiness could not be read');
    return buildAuditReadiness(result.structuredContent, options);
  } finally {
    try {
      await client.close();
    } finally {
      await server.close();
    }
  }
}

export async function collectCitationPage(server: McpServer, options: { brandId: string; engines: EngineName[]; days: number; measurementMode?: AuditMeasurementMode; cursor?: string; limit?: number; rankedSourceDomain?: string }) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'stored-citation-page', version: '1' });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    // Match the stored report's citation scope exactly; the handler validates
    // the cursor against its original window, identity and active prompt roster.
    const result = await client.callTool({ name: 'get_citations', arguments: {
      brand_id: options.brandId,
      engines: options.engines,
      days: options.days,
      active_prompts_only: true,
      current_identity_only: true,
      limit: options.limit ?? 100,
      ...(options.measurementMode === undefined ? {} : { measurement_mode: options.measurementMode }),
      ...(options.rankedSourceDomain === undefined ? {} : { ranked_source_domain: options.rankedSourceDomain }),
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    } });
    if (result.isError || !result.structuredContent) {
      throw new Error('Stored citation page could not be read. If continuing, retain the original audit scope; restart pagination if the brand identity or active prompt roster changed.');
    }
    return result.structuredContent;
  } finally {
    try {
      await client.close();
    } finally {
      await server.close();
    }
  }
}

export async function collectAuditPrompts(server: McpServer, brandId: string) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'stored-audit-prompts', version: '1' });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name: 'list_prompts', arguments: { brand_id: brandId } });
    if (result.isError || !result.structuredContent) {
      throw new Error('Stored buyer questions could not be read. Use --list-brands to find the original brand ID.');
    }
    return result.structuredContent;
  } finally {
    try {
      await client.close();
    } finally {
      await server.close();
    }
  }
}

export async function collectObservationEvidence(server: McpServer, options: ObservationReadOptions) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'stored-observation-evidence', version: '1' });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name: 'get_observation_evidence', arguments: {
      brand_id: options.brandId,
      run_id: options.runId,
      response_id: options.responseId,
      ...(options.focusCompetitor === undefined ? {} : { focus_competitor: options.focusCompetitor }),
      ...(options.focusSourceUrl === undefined ? {} : { focus_source_url: options.focusSourceUrl }),
    } });
    if (result.isError || !result.structuredContent) {
      throw new Error('Stored observation could not be read. Use the original brand, run and response IDs and only recorded competitor or redacted source URL focuses.');
    }
    return result.structuredContent;
  } finally {
    try {
      await client.close();
    } finally {
      await server.close();
    }
  }
}

export async function collectAuditReport(server: McpServer, options: {
  brandId: string; engines: EngineName[]; days: number; synthetic: boolean; measurementMode?: AuditMeasurementMode;
  readinessGate?: Pick<AuditReadinessOptions, 'categoryPromptReviewPending' | 'maxCaptureAgeHours'>;
}) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'synthetic-audit-report', version: '1' });
  const scope = {
    brand_id: options.brandId,
    engines: options.engines,
    active_prompts_only: true,
    ...(options.measurementMode === undefined ? {} : { measurement_mode: options.measurementMode }),
  };
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError || !result.structuredContent) {
      throw new Error(`Audit report could not read ${name}`);
    }
    return result.structuredContent;
  };

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const gapArgs = {
      brand_id: scope.brand_id, engines: scope.engines, ai_analysis: false,
      ...(options.measurementMode === undefined ? {} : { measurement_mode: options.measurementMode }),
    };
    // The CLI holds a single read-only SQLite snapshot. Reuse this very same
    // content-gap result in the export rather than checking a separate snapshot.
    const gatedGaps = options.readinessGate ? await call('get_content_gaps', gapArgs) : undefined;
    let readinessReceipt: { status: 'passed'; checked_at: string; max_capture_age_hours: number | null } | undefined;
    if (options.readinessGate && gatedGaps) {
      const checkedAt = Date.now();
      const readiness = buildAuditReadiness(gatedGaps, { ...options, ...options.readinessGate }, checkedAt);
      if (!isAuditReady(readiness)) throw new AuditReadinessBlockedError(readiness);
      // Record the gate actually evaluated within this snapshot, not a later review.
      readinessReceipt = {
        status: 'passed', checked_at: new Date(checkedAt).toISOString(),
        max_capture_age_hours: readiness.capture_age_check?.max_age_hours ?? null,
      };
    }
    const promptRoster = options.synthetic ? undefined : await call('list_prompts', { brand_id: scope.brand_id });
    const visibility = await call('check_visibility', scope);
    const history = await call('get_visibility_history', { ...scope, days: options.days, granularity: 'weekly', current_identity_only: true });
    const comparison = await call('compare_competitors', { ...scope, days: options.days });
    const citations = await call('get_citations', { ...scope, days: options.days, current_identity_only: true, ...(options.synthetic ? {} : { limit: 100 }) });
    const contentGaps = gatedGaps ?? await call('get_content_gaps', gapArgs);
    // Reuse exact observation lookups across report sections, but keep
    // separately focused excerpts when the same response mentions multiple brands.
    const observations = new Map<string, Awaited<ReturnType<typeof call>>>();
    const resolve = async (receipt: Receipt, focusCompetitor?: string) => {
      const { run_id, response_id } = receipt;
      const key = JSON.stringify([run_id, response_id, focusCompetitor ?? null]);
      const cached = observations.get(key);
      if (cached) return cached;
      const evidence = await call('get_observation_evidence', {
        brand_id: scope.brand_id, run_id, response_id,
        ...(focusCompetitor ? { focus_competitor: focusCompetitor } : {}),
      });
      observations.set(key, evidence);
      return evidence;
    };
    const receipts = new Map<string, Receipt>();
    for (const source of sourceReceipts.parse(citations).top_sources) {
      for (const receipt of Object.values(source.per_engine_examples)) {
        receipts.set(JSON.stringify([receipt.run_id, receipt.response_id]), receipt);
      }
    }
    const sourceObservations = [];
    for (const receipt of receipts.values()) {
      sourceObservations.push(await resolve(receipt));
    }
    const samples = comparisonReceipts.parse(comparison).mention_evidence_samples;
    const brandObservations = [];
    for (const receipt of samples.brand) brandObservations.push(await resolve(receipt));
    const competitorObservations = [];
    for (const { domain, samples: competitorSamples } of samples.competitors) {
      const evidence = [];
      for (const receipt of competitorSamples) evidence.push(await resolve(receipt, domain));
      competitorObservations.push({ domain, observations: evidence });
    }
    const gapObservations = [];
    for (const prompt of gapReceipts.parse(contentGaps).losing_prompt_evidence.prompts) {
      for (const receipt of prompt.observations) {
        // One focused excerpt per shortlisted loss, not one per competitor.
        gapObservations.push(await resolve(receipt, receipt.competitors_mentioned[0]));
      }
    }
    return {
      synthetic: options.synthetic,
      notice: options.synthetic
        ? 'Synthetic demonstration only; not real AI visibility measurements or independently verified citations. Do not use in a client audit.'
        : 'Stored audit evidence only, not a fresh scan or independently verified citations. Citation rows are the first page; inspect has_more and next_cursor for additional evidence. Source observations resolve representative top-source receipts, not every citation. Review private evidence before sharing.',
      scope: { ...scope, comparison_and_citation_days: options.days, citation_current_identity_only: true, ...(options.synthetic ? {} : { citation_page_limit: 100 }) },
      ...(readinessReceipt === undefined ? {} : { readiness_gate: readinessReceipt }),
      ...(promptRoster === undefined ? {} : { prompt_roster: promptRoster }),
      visibility,
      history,
      comparison,
      comparison_observations: { brand: brandObservations, competitors: competitorObservations },
      citations,
      source_observations: sourceObservations,
      content_gaps: contentGaps,
      content_gap_observations: gapObservations,
      competitive_evidence_note: 'Comparison observations resolve the returned mention samples (up to five per target). Content gap observations resolve only the returned shortlist of losses, with one recorded competitor prioritized per observation. Excerpts are best effort and do not replace full-window counts or establish independently verified citations.',
    };
  } finally {
    try {
      await client.close();
    } finally {
      await server.close();
    }
  }
}
