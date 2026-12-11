import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

const sourceReceipts = z.object({
  top_sources: z.array(z.object({
    per_engine_examples: z.record(z.string(), z.object({
      run_id: z.string(),
      response_id: z.string(),
    })),
  })),
});

// Exercise the actual registered MCP tools, including output validation,
// without a separate client process, live provider, or report scoring logic.
export async function collectDemoReport(server: McpServer) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'synthetic-audit-report', version: '1' });
  const scope = {
    brand_id: 'synthetic-demo',
    engines: ['chatgpt', 'claude'],
    active_prompts_only: true,
  };
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError || !result.structuredContent) {
      throw new Error(`Synthetic audit report could not read ${name}`);
    }
    return result.structuredContent;
  };

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const visibility = await call('check_visibility', scope);
    const comparison = await call('compare_competitors', { ...scope, days: 30 });
    const citations = await call('get_citations', { ...scope, days: 30, current_identity_only: true });
    const contentGaps = await call('get_content_gaps', {
      brand_id: scope.brand_id, engines: scope.engines, ai_analysis: false,
    });
    const receipts = new Map<string, { run_id: string; response_id: string }>();
    for (const source of sourceReceipts.parse(citations).top_sources) {
      for (const receipt of Object.values(source.per_engine_examples)) {
        receipts.set(JSON.stringify([receipt.run_id, receipt.response_id]), receipt);
      }
    }
    const sourceObservations = [];
    for (const receipt of receipts.values()) {
      sourceObservations.push(await call('get_observation_evidence', { brand_id: scope.brand_id, ...receipt }));
    }
    return {
      synthetic: true,
      notice: 'Synthetic demonstration only; not real AI visibility measurements or independently verified citations. Do not use in a client audit.',
      scope: { ...scope, comparison_and_citation_days: 30, citation_current_identity_only: true },
      visibility,
      comparison,
      citations,
      source_observations: sourceObservations,
      content_gaps: contentGaps,
    };
  } finally {
    try {
      await client.close();
    } finally {
      await server.close();
    }
  }
}
