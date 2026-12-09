// Worker-only per-engine HTTP fan-out across the supported LLM/SERP engines.
// runEngines() creates one runs row per engine then fires one
// self-fetch per engine to /admin/run-engine, so each engine executes
// in its OWN worker invocation with its own 50-subrequest budget. A
// naive "Promise.all every engine in one invocation" exceeds the
// free-plan cap with ~100 LLM fetches and half the rows go missing.
//
// The self-fetch goes through env.SELF.fetch() — a Cloudflare service
// binding pointing this worker at itself. A public-URL fetch back to
// the same hostname triggers Cloudflare's "Worker called itself"
// guard (error code 1042) and never reaches the handler.
//
// The runtime-agnostic engine registry (ALL_ENGINES, availability,
// in-process dispatch) lives in src/core/engines.ts; the local CLI
// uses that directly and never touches this file.

import {
  getAvailableEngines,
  uniqueEngineNames,
  type EngineKeys,
  type EngineName,
  type EngineRun,
  type RunEnginesResult,
} from './core/engines.js';
import type { Brand, Db, Prompt } from './db/types.js';

export interface WorkerEnginesEnv extends EngineKeys {
  db: Db;
  SEED_SECRET: string;
  // Service binding back to this worker — see file header for why a
  // service binding is required (the public-URL fetch is blocked by
  // Cloudflare's 1042 self-call guard).
  SELF: Fetcher;
  // Public URL of the deployed Worker. Required by the cron handler
  // (no Request to derive an origin from); HTTP-triggered code paths
  // fall back to `new URL(request.url).origin` when SELF_URL is
  // missing.
  SELF_URL?: string;
}

// Structural type shared by Worker fetch ExecutionContext and the retained
// legacy Durable Object context. Current hosted /mcp refreshes use the Worker
// ExecutionContext; the legacy class still satisfies this during migration.
export interface WaitUntilCtx {
  waitUntil(promise: Promise<unknown>): void;
}

const PROMPT_SNAPSHOT_ERRORS = {
  duplicate: 'prompt_ids contains duplicates',
  unexpected: 'prompt lookup returned unexpected IDs',
  missing: 'prompt snapshot IDs not found',
  wrongBrand: 'prompt snapshot IDs do not belong to the requested brand',
} as const;

export class PromptSnapshotIntegrityError extends Error {
  constructor(readonly reason: keyof typeof PROMPT_SNAPSHOT_ERRORS) {
    super(PROMPT_SNAPSHOT_ERRORS[reason]);
    this.name = 'PromptSnapshotIntegrityError';
  }
}

// Only known integrity diagnostics may leave the snapshot boundary. Storage
// errors can contain private query details, and prompt IDs are untrusted input.
export function describePromptSnapshotFailure(error: unknown): { prefix: string; message: string } {
  if (error instanceof PromptSnapshotIntegrityError) {
    return { prefix: 'Prompt snapshot integrity error', message: PROMPT_SNAPSHOT_ERRORS[error.reason] };
  }
  return { prefix: 'Prompt snapshot resolution error', message: 'prompt snapshot could not be resolved' };
}

// Resolve the prompt snapshot captured before Worker fan-out. Prompt
// regeneration soft-deactivates old rows, so this must not use
// getActivePrompts(). Reconstructing from the requested IDs keeps engine
// execution order stable even if an adapter returns rows in another order.
export async function resolveRunPromptSnapshot(
  db: Db,
  brandId: string,
  promptIds: string[],
): Promise<Prompt[]> {
  const requestedIds = new Set(promptIds);
  if (requestedIds.size !== promptIds.length) {
    throw new PromptSnapshotIntegrityError('duplicate');
  }
  const resolved = await db.getPromptsByIds(promptIds);
  const byId = new Map(resolved.map((prompt) => [prompt.id, prompt]));
  const unexpected = resolved.filter((prompt) => !requestedIds.has(prompt.id));
  if (unexpected.length > 0) {
    throw new PromptSnapshotIntegrityError('unexpected');
  }
  const missing = promptIds.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw new PromptSnapshotIntegrityError('missing');
  }
  const wrongBrand = promptIds.filter(
    (id) => byId.get(id)?.brand_id !== brandId,
  );
  if (wrongBrand.length > 0) {
    throw new PromptSnapshotIntegrityError('wrongBrand');
  }
  return promptIds.map((id) => byId.get(id)!);
}

function resolveSelfUrl(env: WorkerEnginesEnv, request?: Request): string {
  if (env.SELF_URL && env.SELF_URL.length > 0) {
    return env.SELF_URL.replace(/\/$/, '');
  }
  if (request) {
    return new URL(request.url).origin;
  }
  throw new Error(
    'runEngines: SELF_URL not set and no request available to derive origin — set env.SELF_URL in wrangler.jsonc',
  );
}

// When `engineNames` is undefined, fans out across every engine whose
// API key is configured. When it's provided, runs exactly that set
// (still subject to availability — a requested engine without a key is
// dropped with a console warning rather than crashing the whole run).
// Returns early with an empty result if no engines are available at
// all so callers can surface a clear error.
//
// Pass `request` from /admin/* handlers (we use its origin as a
// fallback for env.SELF_URL). Pass undefined from cron / Durable
// Object contexts and rely on env.SELF_URL.
export async function runEngines(
  env: WorkerEnginesEnv,
  ctx: WaitUntilCtx,
  brand: Brand,
  prompts: Prompt[],
  engineNames?: EngineName[],
  request?: Request,
  waitForCompletion = false,
): Promise<RunEnginesResult> {
  const promptIds = prompts.map((prompt) => prompt.id);
  const available = getAvailableEngines(env);
  const availableSet = new Set<EngineName>(available);
  // A repeated engine name must never create a second run/provider request.
  const requested = uniqueEngineNames(engineNames ?? available);
  const filtered = requested.filter((e) => {
    if (availableSet.has(e)) return true;
    console.warn('runEngines: requested engine has no API key, skipping', {
      engine: e,
    });
    return false;
  });

  if (filtered.length === 0) {
    console.error(
      'runEngines: no engines available — set at least one of OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, PERPLEXITY_API_KEY, XAI_API_KEY, SERPAPI_API_KEY',
    );
    return { run_ids: {}, engines: [], ...(waitForCompletion ? { failed_engines: [] } : {}) };
  }

  const selfUrl = resolveSelfUrl(env, request);

  const engineRuns: EngineRun[] = [];
  const run_ids: Record<string, string> = {};
  try {
    for (const engine of filtered) {
      const reservation = await env.db.reserveLiveRun(brand, engine, prompts.length);
      if (!reservation) continue;
      run_ids[engine] = reservation.run.id;
      if (reservation.started) {
        engineRuns.push({ engine, run_id: reservation.run.id });
      }
    }
  } catch (error) {
    // No provider calls have started yet: release any earlier reservations
    // rather than leaving them unusable until the stale-run window expires.
    await Promise.allSettled(engineRuns.map((er) =>
      env.db.failRunIfInProgress(er.run_id, 'A later engine reservation failed'),
    ));
    throw error;
  }

  const completion = Promise.allSettled(
    engineRuns.map(async (er) => {
        const url = `${selfUrl}/admin/run-engine`;
        const body = {
          run_id: er.run_id,
          brand_id: brand.id,
          engine: er.engine,
          prompt_ids: promptIds,
        };
        // env.SELF.fetch() routes through Cloudflare's internal
        // service-binding fabric so this call doesn't trip the
        // "Worker called itself" guard (1042) that blocks
        // fetch()-to-own-hostname. The URL is still needed because
        // Request requires a valid absolute URL; the binding routes
        // by pathname, so the host portion of the URL doesn't
        // actually need to resolve over public DNS.
        const response = await env.SELF.fetch(
          new Request(url, {
            method: 'POST',
            headers: {
              'X-Seed-Secret': env.SEED_SECRET,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
          }),
        );
        // Useful for users debugging their own deploys — leaves a
        // trail in wrangler tail showing which engine completed
        // (and which didn't).
        console.log('runEngines: self-fetch response', {
          engine: er.engine,
          run_id: er.run_id,
          status: response.status,
        });
        return response;
      }),
  ).then(async (results) => {
    const failedEngines: EngineName[] = [];
    for (const [i, r] of results.entries()) {
      let dispatchError: string | null = null;
      if (r.status === 'rejected') {
        // Raw rejections can include private request details or throw during
        // string conversion. Keep failure reconciliation independent of them.
        console.error('runEngines: self-fetch rejected', {
          engine: engineRuns[i].engine,
          run_id: engineRuns[i].run_id,
        });
        dispatchError = 'Engine dispatch failed before completion';
      } else if (!r.value.ok) {
        console.error('runEngines: /admin/run-engine returned non-2xx', {
          engine: engineRuns[i].engine,
          run_id: engineRuns[i].run_id,
          status: r.value.status,
        });
        dispatchError = `Engine dispatch returned HTTP ${r.value.status}`;
      }
      if (dispatchError) {
        failedEngines.push(engineRuns[i].engine);
        try {
          await env.db.failRunIfInProgress(engineRuns[i].run_id, dispatchError);
        } catch {
          // The transport already failed. Do not mask the original failure or
          // issue another provider request just because status storage failed.
          console.error('runEngines: could not mark failed dispatch terminal', {
            engine: engineRuns[i].engine,
            run_id: engineRuns[i].run_id,
          });
        }
      }
    }
    return failedEngines;
  });

  // Top-level HTTP waitUntil() work is canceled 30 seconds after the
  // response is sent. Authenticated operator flows can opt into awaiting
  // the service-binding calls so their per-engine Worker invocations stay
  // attached to the live HTTP request instead of being orphaned mid-scan.
  if (waitForCompletion) {
    return { run_ids, engines: engineRuns.map((er) => er.engine), failed_engines: await completion };
  } else if (engineRuns.length > 0) {
    ctx.waitUntil(completion);
  }

  return { run_ids, engines: engineRuns.map((er) => er.engine) };
}
