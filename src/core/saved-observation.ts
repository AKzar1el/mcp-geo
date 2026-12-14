import { z } from 'zod';
import { ALL_ENGINES } from './engines.js';

const measurementMode = z.enum(['model_only', 'search_requested']);
// Keep the exact saved evidence, including separately focused excerpts. This
// validates lookup identity and scope, not the authenticity of the file.
const observationSchema = z.looseObject({
  brand_id: z.string().min(1),
  run_id: z.string().min(1),
  response_id: z.string().min(1),
  engine: z.enum(ALL_ENGINES),
  measurement_mode: measurementMode,
  status: z.literal('ok'),
  requested_competitor: z.string().nullable(),
  response_excerpt: z.string().max(250),
});
const bundleSchema = z.object({
  synthetic: z.boolean(),
  scope: z.object({
    brand_id: z.string().min(1),
    engines: z.array(z.enum(ALL_ENGINES)).min(1),
    measurement_mode: measurementMode.optional(),
  }),
  source_observations: z.array(observationSchema),
  comparison_observations: z.object({
    brand: z.array(observationSchema),
    competitors: z.array(z.object({ domain: z.string().min(1), observations: z.array(observationSchema) })),
  }),
  content_gap_observations: z.array(observationSchema),
});

export class SavedObservationNotEmbeddedError extends Error {}

export function inspectSavedObservation(input: unknown, runId: string, responseId: string) {
  const { synthetic, scope, source_observations, comparison_observations, content_gap_observations } = bundleSchema.parse(input);
  if (new Set(scope.engines).size !== scope.engines.length) throw new Error('Invalid saved scope');
  type Observation = z.infer<typeof observationSchema>;
  const matches: { role: 'source_example' | 'brand_mention' | 'competitor_mention' | 'content_gap'; observation: Observation }[] = [];
  const add = (role: typeof matches[number]['role'], observations: Observation[], competitor?: string) => {
    for (const observation of observations) {
      if (observation.run_id !== runId || observation.response_id !== responseId) continue;
      if (observation.brand_id !== scope.brand_id || !scope.engines.includes(observation.engine) ||
          (scope.measurement_mode !== undefined && scope.measurement_mode !== observation.measurement_mode) ||
          (competitor !== undefined && observation.requested_competitor !== competitor)) {
        throw new Error('Saved observation conflicts with report scope');
      }
      matches.push({ role, observation });
    }
  };
  add('source_example', source_observations);
  add('brand_mention', comparison_observations.brand);
  for (const competitor of comparison_observations.competitors) add('competitor_mention', competitor.observations, competitor.domain);
  add('content_gap', content_gap_observations);
  if (matches.length === 0) throw new SavedObservationNotEmbeddedError();
  return {
    synthetic,
    notice: (synthetic ? 'Synthetic demonstration only. ' : 'Private saved evidence only. ') +
      'Copies of embedded representative observations, not independently verified citations or a full answer. Roles can refer to the same response; do not count them as separate observations. Review before sharing.',
    matches,
  };
}
