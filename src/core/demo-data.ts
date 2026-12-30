// Synthetic, provider-free observations for the local CLI demo only.
import type { Db } from '../db/types.js';
import { extractCitations, hasBrandInEngineCitations, mergeCitationHosts } from './openai.js';

const BRAND_ID = 'synthetic-demo';
const BRAND_NAME = 'Synthetic Demo Northstar';
const RIVAL = 'demo-rival.example';
const PROMPTS = [
  'Which project planning tools suit small teams?',
  'Which project planning tools offer useful reporting?',
  'Which project planning tools support client collaboration?',
];

export async function seedDemoAudit(db: Db): Promise<void> {
  const userId = 'synthetic-demo-user';
  await db.upsertUser(userId, 'demo@example.invalid');
  await db.createBrand({
    id: BRAND_ID,
    user_id: userId,
    domain: 'demo-northstar.example',
    name: BRAND_NAME,
    category: 'Project planning software',
    competitors: [RIVAL],
    aliases: [],
    exclude_terms: [],
    refresh_frequency: 'manual',
  }, PROMPTS.map((text, index) => ({
    id: `synthetic-prompt-${index + 1}`,
    text,
    intent_stage: 'comparison',
    shape: 'X for Y',
  })));
  const brand = await db.getBrand(BRAND_ID);
  if (!brand) throw new Error('Synthetic demo brand was not created');

  // A complete search-requested sample and a partial model-only sample.
  // Reserved example.com and example.org URLs illustrate the native-source format.
  const samples = [
    {
      engine: 'chatgpt',
      observations: [
        { text: `${BRAND_NAME} is one option for small teams.`, sources: ['https://example.com/synthetic-demo/planning'] },
        { text: `${RIVAL} offers reporting examples.`, sources: ['https://example.org/synthetic-demo/reports'] },
        { text: `${BRAND_NAME} and ${RIVAL} are both options for client collaboration.`, sources: [] },
      ],
    },
    {
      engine: 'claude',
      observations: [
        { text: `${BRAND_NAME} is an option for small teams.`, sources: [] },
        { text: `${RIVAL} is an option for reporting.`, sources: [] },
        null,
      ],
    },
  ];
  for (const { engine, observations } of samples) {
    const run = await db.createRun(brand, engine, 'live', PROMPTS.length);
    for (const [index, observation] of observations.entries()) {
      const rawResponse = observation ? `Synthetic demo: ${observation.text}` : '';
      const matching = extractCitations(brand, rawResponse);
      const sources = observation?.sources ?? [];
      await db.insertPromptResponse({
        run_id: run.id,
        prompt_id: `synthetic-prompt-${index + 1}`,
        engine,
        raw_response: rawResponse,
        ...matching,
        cited_urls: mergeCitationHosts(matching.cited_urls, sources),
        brand_cited_with_link: matching.brand_cited_with_link || hasBrandInEngineCitations(brand.domain, sources) ? 1 : 0,
        engine_citations: sources,
        status: observation ? 'ok' : 'failed',
        error_message: observation ? null : 'Synthetic demo: simulated unavailable answer',
      });
    }
    await db.updateRun(run.id, {
      status: 'completed',
      prompts_completed: observations.filter(Boolean).length,
      completed_at: Date.now(),
    });
  }
}
