import type { Db } from '../db/types.js';
import { hasRequiredIdentifier } from './admin-run-input.js';
import { applyExactPromptSet, normalizeExactPrompts, PromptSetConflictError } from './prompt-set.js';
import { generatePrompts, PromptGenerationConflictError, type PromptGenEnv } from './prompt-generation.js';
import {
  BrandMetadataConflictError,
  updateTrackedBrand,
  type UpdateTrackedBrandInput,
} from './update-brand.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function isPromptGenerationConflict(error: unknown): boolean {
  try {
    return error instanceof PromptGenerationConflictError;
  } catch {
    // Unknown thrown values can have a trapping prototype (for example a Proxy).
    return false;
  }
}

export async function handleAdminGeneratePrompts(
  request: Request,
  env: Pick<PromptGenEnv, 'ANTHROPIC_API_KEY'>,
  db: Db,
): Promise<Response> {
  const body = await request.json().catch(() => null) as { brand_id?: unknown; count?: number } | null;
  const brandId = body?.brand_id;
  if (!hasRequiredIdentifier(brandId)) {
    return jsonResponse({ error: 'brand_id required' }, 400);
  }
  if (!env.ANTHROPIC_API_KEY?.trim()) {
    return jsonResponse({ error: 'ANTHROPIC_API_KEY not set — prompt generation requires Claude Haiku' }, 400);
  }
  if (body?.count !== undefined &&
      (!Number.isInteger(body.count) || body.count < 1 || body.count > 50)) {
    return jsonResponse({ error: 'count must be an integer between 1 and 50' }, 400);
  }
  const count = body?.count ?? 20;
  try {
    const brand = await db.getBrand(brandId);
    if (!brand) return jsonResponse({ error: 'brand not found' }, 404);
    const generated = await generatePrompts({ db, ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY }, brand, count);
    return jsonResponse({
      brand_id: brand.id,
      prompts_inserted: generated.length,
      prompt_source: 'generated',
    });
  } catch (error) {
    // A concurrent roster change is expected and requires review, not another
    // automatic provider request. Never reflect arbitrary exception messages.
    if (isPromptGenerationConflict(error)) {
      return jsonResponse({
        error: 'prompt generation failed',
        message: 'Active prompts or brand category changed; review the current prompt set before retrying.',
      }, 409);
    }
    console.error('handleAdminGeneratePrompts: generation failed');
    return jsonResponse({
      error: 'prompt generation failed',
      message: 'Review provider configuration and the current prompt set before retrying.',
    }, 500);
  }
}

export async function handleAdminSetPrompts(
  request: Request,
  db: Db,
): Promise<Response> {
  let body: { brand_id?: string; prompts?: unknown } | null = null;
  try {
    body = (await request.json()) as { brand_id?: string; prompts?: unknown };
  } catch {
    return jsonResponse({ error: 'invalid JSON body' }, 400);
  }

  const brandId = body?.brand_id;
  if (!hasRequiredIdentifier(brandId)) {
    return jsonResponse({ error: 'brand_id required' }, 400);
  }
  if (
    !Array.isArray(body?.prompts) ||
    !body.prompts.every((prompt) => typeof prompt === 'string')
  ) {
    return jsonResponse({ error: 'prompts must be an array of strings' }, 400);
  }

  // Reject invalid measurements before consuming database reads or writes.
  let prompts: string[];
  try {
    prompts = normalizeExactPrompts(body.prompts);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 400);
  }

  const brand = await db.getBrand(brandId);
  if (!brand) return jsonResponse({ error: 'brand not found' }, 404);

  try {
    const result = await applyExactPromptSet(db, brandId, prompts, brand.category);
    return jsonResponse({
      brand_id: brandId,
      ...result,
      next_steps: `POST /admin/run-live with brand_id '${brandId}' to scan this prompt set.`,
    });
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, err instanceof PromptSetConflictError ? 409 : 400);
  }
}

export async function handleAdminListBrands(db: Db): Promise<Response> {
  const brands = await db.listBrands();
  return jsonResponse({
    brands: brands.map((brand) => ({
      brand_id: brand.id,
      name: brand.name,
      domain: brand.domain,
      category: brand.category,
      competitors: brand.competitors,
      aliases: brand.aliases,
      exclude_terms: brand.exclude_terms,
      refresh_frequency: brand.refresh_frequency,
      active_prompts: brand.active_prompts,
      created_at: new Date(brand.created_at).toISOString(),
    })),
    hint:
      brands.length === 0
        ? 'No brands tracked yet - POST /admin/seed to add one.'
        : undefined,
  });
}

export async function handleAdminUpdateBrand(
  request: Request,
  db: Db,
): Promise<Response> {
  let body: Record<string, unknown> | null = null;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'invalid JSON body' }, 400);
  }

  const brandId = body?.brand_id;
  if (!body || !hasRequiredIdentifier(brandId)) {
    return jsonResponse({ error: 'brand_id required' }, 400);
  }

  // Enforce the MCP update_brand bounds before looking up the tracked brand.
  for (const [field, min, max] of [
    ['name', 1, 200],
    ['domain', 3, 253],
  ] as const) {
    const value = body[field];
    if (
      value !== undefined &&
      (typeof value !== 'string' || value.length < min || value.length > max)
    ) {
      return jsonResponse({ error: `${field} must be a string of ${min}-${max} characters` }, 400);
    }
  }
  if (
    body.category !== undefined &&
    body.category !== null &&
    typeof body.category !== 'string'
  ) {
    return jsonResponse({ error: 'category must be a string or null' }, 400);
  }
  if (
    typeof body.category === 'string' &&
    (body.category.length < 1 || body.category.length > 200)
  ) {
    return jsonResponse({ error: 'category must be between 1 and 200 characters' }, 400);
  }
  for (const field of ['competitors', 'aliases', 'exclude_terms'] as const) {
    const values = body[field];
    if (values === undefined) continue;
    if (!Array.isArray(values) || !values.every((value) => typeof value === 'string')) {
      return jsonResponse({ error: `${field} must be an array of strings` }, 400);
    }
    if (values.length > 20) {
      return jsonResponse({ error: `${field} must contain at most 20 entries` }, 400);
    }
    const min = field === 'competitors' ? 3 : 1;
    const max = field === 'competitors' ? 253 : 100;
    if (values.some((value: string) => value.length < min || value.length > max)) {
      return jsonResponse({ error: `${field} entries must be between ${min} and ${max} characters` }, 400);
    }
  }
  if (
    body.refresh_frequency !== undefined &&
    body.refresh_frequency !== 'daily' &&
    body.refresh_frequency !== 'weekly' &&
    body.refresh_frequency !== 'manual'
  ) {
    return jsonResponse(
      { error: 'refresh_frequency must be daily, weekly, or manual' },
      400,
    );
  }

  const input: UpdateTrackedBrandInput = {
    brand_id: brandId,
    name: body.name as string | undefined,
    domain: body.domain as string | undefined,
    category: body.category as string | null | undefined,
    competitors: body.competitors as string[] | undefined,
    aliases: body.aliases as string[] | undefined,
    exclude_terms: body.exclude_terms as string[] | undefined,
    refresh_frequency: body.refresh_frequency as
      | 'daily'
      | 'weekly'
      | 'manual'
      | undefined,
  };

  try {
    const result = await updateTrackedBrand(db, input);
    return jsonResponse({
      updated: result.updated,
      brand_id: result.brand_id,
      changed_fields: result.changed_fields,
      prompt_set_review_recommended: result.prompt_set_review_recommended,
      historical_attribution_review_recommended: result.historical_attribution_review_recommended,
      brand: {
        name: result.brand.name,
        domain: result.brand.domain,
        category: result.brand.category,
        competitors: result.brand.competitors,
        aliases: result.brand.aliases,
        exclude_terms: result.brand.exclude_terms,
        refresh_frequency: result.brand.refresh_frequency,
      },
      next_steps: [
        result.prompt_set_review_recommended
          ? `Category changed, but active prompts and historical runs were preserved. Review GET /admin/list-prompts?brand_id=${encodeURIComponent(brandId)} and POST /admin/set-prompts with a corrected prompt set before POST /admin/run-live. Paid /admin/generate-prompts is optional.`
          : `POST /admin/run-live with brand_id '${brandId}' to scan using the updated brand metadata. Active prompts and historical runs were preserved.`,
        ...(result.historical_attribution_review_recommended
          ? ['Matching identity changed: previously stored visibility scores reflect the former name/domain/aliases/exclusions and are not directly comparable to new scans. Preserve historical evidence and establish a new baseline.']
          : []),
      ].join(' '),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse({ error: message }, err instanceof BrandMetadataConflictError ? 409 : message === 'brand not found' ? 404 : 400);
  }
}

export async function handleAdminListPrompts(
  request: Request,
  db: Db,
): Promise<Response> {
  const brandId = new URL(request.url).searchParams.get('brand_id');
  if (!hasRequiredIdentifier(brandId)) {
    return jsonResponse({ error: 'brand_id required' }, 400);
  }

  const brand = await db.getBrand(brandId);
  if (!brand) return jsonResponse({ error: 'brand not found' }, 404);

  const prompts = await db.getActivePrompts(brandId);
  return jsonResponse({
    brand_id: brandId,
    prompts: prompts.map((prompt) => ({
      id: prompt.id,
      text: prompt.text,
      intent_stage: prompt.intent_stage,
      shape: prompt.shape,
      created_at: new Date(prompt.created_at).toISOString(),
    })),
    count: prompts.length,
    category_prompt_review_pending: brand.category_prompt_review_pending === true,
    prompt_review_note: brand.category_prompt_review_pending === true
      ? 'The category changed after active prompts were confirmed. Review and explicitly confirm or replace the buyer questions before a new provider-backed scan.'
      : null,
  });
}
