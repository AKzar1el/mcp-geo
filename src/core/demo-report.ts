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

export async function collectCitationPage(server: McpServer, options: { brandId: string; engines: EngineName[]; days: number; measurementMode?: AuditMeasurementMode; cursor?: string; limit?: number }) {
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

export async function collectAuditReport(server: McpServer, options: { brandId: string; engines: EngineName[]; days: number; synthetic: boolean; measurementMode?: AuditMeasurementMode }) {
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
    const promptRoster = options.synthetic ? undefined : await call('list_prompts', { brand_id: scope.brand_id });
    const visibility = await call('check_visibility', scope);
    const history = await call('get_visibility_history', { ...scope, days: options.days, granularity: 'weekly', current_identity_only: true });
    const comparison = await call('compare_competitors', { ...scope, days: options.days });
    const citations = await call('get_citations', { ...scope, days: options.days, current_identity_only: true, ...(options.synthetic ? {} : { limit: 100 }) });
    const contentGaps = await call('get_content_gaps', {
      brand_id: scope.brand_id, engines: scope.engines, ai_analysis: false,
      ...(options.measurementMode === undefined ? {} : { measurement_mode: options.measurementMode }),
    });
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
