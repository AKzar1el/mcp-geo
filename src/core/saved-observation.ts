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

type Observation = z.infer<typeof observationSchema>;
type ObservationRole = 'source_example' | 'brand_mention' | 'competitor_mention' | 'content_gap';

function collectMatches(input: unknown, include: (observation: Observation) => boolean) {
  const { synthetic, scope, source_observations, comparison_observations, content_gap_observations } = bundleSchema.parse(input);
  if (new Set(scope.engines).size !== scope.engines.length) throw new Error('Invalid saved scope');
  const matches: { role: ObservationRole; observation: Observation }[] = [];
  const receipts = new Map<string, Pick<Observation, 'engine' | 'measurement_mode'>>();
  const add = (role: ObservationRole, observations: Observation[], competitor?: string) => {
    for (const observation of observations) {
      if (!include(observation)) continue;
      if (observation.brand_id !== scope.brand_id || !scope.engines.includes(observation.engine) ||
          (scope.measurement_mode !== undefined && scope.measurement_mode !== observation.measurement_mode) ||
          (competitor !== undefined && observation.requested_competitor !== competitor)) {
        throw new Error('Saved observation conflicts with report scope');
      }
      const { run_id, response_id, engine, measurement_mode } = observation;
      if (![run_id, response_id].every((id) => id.trim() && id.length <= 128 && !id.startsWith('-'))) {
        throw new Error('Invalid saved observation receipt');
      }
      // The same receipt can have several focused excerpts, but its measurement identity cannot vary.
      const key = JSON.stringify([run_id, response_id]);
      const previous = receipts.get(key);
      if (previous && (previous.engine !== engine || previous.measurement_mode !== measurement_mode)) {
        throw new Error('Conflicting saved observation identity');
      }
      receipts.set(key, { engine, measurement_mode });
      matches.push({ role, observation });
    }
  };
  add('source_example', source_observations);
  add('brand_mention', comparison_observations.brand);
  for (const competitor of comparison_observations.competitors) add('competitor_mention', competitor.observations, competitor.domain);
  add('content_gap', content_gap_observations);
  return { synthetic, matches };
}

export function listSavedObservations(input: unknown) {
  const { synthetic, matches } = collectMatches(input, () => true);
  type Entry = Pick<Observation, 'run_id' | 'response_id' | 'engine' | 'measurement_mode'> & { roles: ObservationRole[] };
  const entries = new Map<string, Entry>();
  for (const { role, observation: { run_id, response_id, engine, measurement_mode } } of matches) {
    const key = JSON.stringify([run_id, response_id]);
    const existing = entries.get(key);
    if (existing) {
      if (!existing.roles.includes(role)) existing.roles.push(role);
    } else {
      entries.set(key, { run_id, response_id, engine, measurement_mode, roles: [role] });
    }
  }
  return {
    synthetic,
    notice: (synthetic ? 'Synthetic demonstration only. ' : 'Private saved evidence only. ') +
      'Unique receipts for embedded representative observations only, not a complete observation inventory or independently verified citations. Use --inspect-report-observation with both IDs. Review before sharing.',
    observations: [...entries.values()],
  };
}

export function inspectSavedObservation(input: unknown, runId: string, responseId: string) {
  const { synthetic, matches } = collectMatches(input, (observation) => observation.run_id === runId && observation.response_id === responseId);
  if (matches.length === 0) throw new SavedObservationNotEmbeddedError();
  return {
    synthetic,
    notice: (synthetic ? 'Synthetic demonstration only. ' : 'Private saved evidence only. ') +
      'Copies of embedded representative observations, not independently verified citations or a full answer. Roles can refer to the same response; do not count them as separate observations. Review before sharing.',
    matches,
  };
}
