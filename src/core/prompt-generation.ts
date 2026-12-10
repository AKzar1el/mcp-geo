// Dynamic prompt generation via Claude Haiku. Replaces the hardcoded
// list seedTestBrand used to ship.
//
// Contract: on success, replaces the active prompts via replacePrompts,
// retaining historical rows and requiring the original roster and category.
// On failure (network, parse, validation), throws without touching the
// DB so callers can fall back or retry.

import { chatCompletion as anthropicChat } from './anthropic.js';
import type { Brand, Db, NewPromptInput } from '../db/types.js';
import { normalizeExactPrompts } from './prompt-set.js';

export interface PromptGenEnv {
  db: Db;
  ANTHROPIC_API_KEY?: string;
}

function requireAnthropicKey(env: PromptGenEnv): string {
  if (!env.ANTHROPIC_API_KEY?.trim()) {
    throw new Error('ANTHROPIC_API_KEY not set — prompt generation requires Claude Haiku');
  }
  return env.ANTHROPIC_API_KEY;
}

const BASE_SYSTEM_PROMPT = [
  'You generate commercial-intent search prompts that potential buyers would ask an AI assistant when researching a category.',
  'Return a JSON array only — no prose, no markdown fences.',
  'Each item: { "prompt": string, "intent_stage": "awareness"|"comparison"|"decision", "shape": string }.',
  'Criteria:',
  '1. Commercial intent — the asker is in a buying or evaluation mindset.',
  '2. Realistic — phrased the way a real buyer would type it into ChatGPT.',
  "3. Category-level (not brand-level) — most prompts should NOT name the user's brand. Point: see if the brand gets cited unprompted.",
  '4. Varied prompt shapes: "best X for Y", "X vs Y", "alternatives to X", "what\'s the [cheapest/easiest/best] X", "X for [use case]".',
  '5. No vague queries like "what is X" or "how does X work".',
  '6. Mix awareness / comparison / decision stages.',
].join('\n');

const STRICT_SUFFIX =
  '\nReturn ONLY a JSON array. No prose. No code fences.';

function buildUserPrompt(brand: Brand, count: number): string {
  const competitors =
    brand.competitors.length > 0
      ? brand.competitors.join(', ')
      : '(none specified)';
  return [
    `Brand name: ${brand.name}`,
    `Brand domain: ${brand.domain}`,
    `Category: ${brand.category ?? '(unspecified)'}`,
    `Known competitors: ${competitors}`,
    '',
    `Generate exactly ${count} commercial-intent prompts for this category.`,
  ].join('\n');
}

function extractJsonArrayText(text: string): string {
  // Claude often wraps JSON in markdown fences despite "no fences"
  // instructions. Strip them defensively before scanning for [ / ].
  let cleaned = text.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*\n?/i, '');
  cleaned = cleaned.replace(/\n?```\s*$/, '');

  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start === -1 || end === -1 || end < start) {
    throw new Error('No JSON array found in generator response');
  }
  return cleaned.slice(start, end + 1);
}

const VALID_STAGES = new Set(['awareness', 'comparison', 'decision']);

class InvalidGeneratedPromptsResponse extends Error {}

export class PromptGenerationConflictError extends Error {
  constructor() {
    super('Active prompts changed during generation or brand category changed; generated prompts were not applied');
  }
}

function validateAndShape(
  raw: unknown,
  expectedCount: number,
): NewPromptInput[] {
  if (!Array.isArray(raw)) {
    throw new Error('Generator returned non-array');
  }
  const out: NewPromptInput[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const text = obj.prompt;
    const intent_stage = obj.intent_stage;
    const shape = obj.shape;
    if (typeof text !== 'string') continue;
    let normalizedText: string;
    try {
      // Generated questions must meet the same limits as manually supplied sets.
      [normalizedText] = normalizeExactPrompts([text]);
    } catch {
      continue;
    }
    const normalizedStage =
      typeof intent_stage === 'string' && VALID_STAGES.has(intent_stage)
        ? intent_stage
        : null;
    const normalizedShape =
      typeof shape === 'string' && shape.trim().length > 0 ? shape : null;
    const dedupeKey = normalizedText.toLowerCase().normalize('NFC');
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      text: normalizedText,
      intent_stage: normalizedStage,
      shape: normalizedShape,
    });
  }
  if (out.length !== expectedCount) {
    throw new Error(
      `Generator returned ${out.length} unique valid prompts; expected ${expectedCount}`,
    );
  }
  return out;
}

async function callGenerator(
  env: PromptGenEnv,
  brand: Brand,
  count: number,
  strict: boolean,
): Promise<NewPromptInput[]> {
  const systemPrompt = strict
    ? BASE_SYSTEM_PROMPT + STRICT_SUFFIX
    : BASE_SYSTEM_PROMPT;
  const userPrompt = buildUserPrompt(brand, count);
  const responseText = await anthropicChat(
    requireAnthropicKey(env),
    userPrompt,
    systemPrompt,
    4000,
  );
  try {
    const jsonText = extractJsonArrayText(responseText);
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      // Parser errors can quote private generated content. Keep only a stable
      // diagnostic, including in the cause chain and strict-retry warning.
      throw new Error('Generator returned invalid JSON');
    }
    return validateAndShape(parsed, count);
  } catch (error) {
    throw new InvalidGeneratedPromptsResponse(
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }
}

export async function generatePrompts(
  env: PromptGenEnv,
  brand: Brand,
  count = 20,
  expectedActiveIds?: readonly string[],
): Promise<NewPromptInput[]> {
  // Validate before either provider attempt: invalid counts cannot be fulfilled.
  if (!Number.isInteger(count) || count < 1 || count > 50) {
    throw new RangeError('count must be an integer between 1 and 50');
  }
  requireAnthropicKey(env);
  // Capture the active roster before the provider call so even an explicit
  // regeneration cannot overwrite a newer manual or generated prompt set.
  const roster = expectedActiveIds ?? (await env.db.getActivePrompts(brand.id)).map(({ id }) => id);
  let prompts: NewPromptInput[];
  try {
    prompts = await callGenerator(env, brand, count, false);
  } catch (firstErr) {
    // A stricter JSON instruction cannot fix a provider or transport failure.
    if (!(firstErr instanceof InvalidGeneratedPromptsResponse)) throw firstErr;
    console.warn('generatePrompts: first attempt failed, retrying strict', {
      brand_id: brand.id,
      message: (firstErr as Error).message,
    });
    prompts = await callGenerator(env, brand, count, true);
  }
  const inserted = await env.db.replacePrompts(brand.id, prompts, roster, brand.category);
  if (inserted !== prompts.length) {
    throw new PromptGenerationConflictError();
  }
  return prompts;
}
