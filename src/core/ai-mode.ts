// Google AI Mode via SerpAPI. This is a distinct search surface from
// Google AI Overviews and is opt-in because enabling it adds one SerpAPI
// request per prompt. SERPAPI_AI_MODE_ENABLED must be truthy in addition
// to SERPAPI_API_KEY before the engine is included in automatic refreshes.

import { extractCitations, hasBrandInEngineCitations } from './openai.js';
import type { Brand, Db, EnginePromptResult, Prompt } from '../db/types.js';
import { fetchWithTimeout } from './fetch.js';
import { redactSerpApiError } from './serpapi-error.js';
import {
  MAX_SERPAPI_ANSWER_TEXT_LENGTH,
  flattenSerpApiAnswer,
  flattenSerpApiReferences,
  type SerpApiAnswerBlock,
} from './serpapi-answer.js';

export const MODEL = 'serpapi-google-ai-mode';
export const ENGINE = 'ai_mode';

const LIVE_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const SERPAPI_URL = 'https://serpapi.com/search.json';

export interface AiModeEnv {
  db: Db;
  SERPAPI_API_KEY?: string;
  SERPAPI_AI_MODE_ENABLED?: string;
}

export interface AiModeCompletion {
  text: string;
  citations: string[];
}

interface SerpApiReference {
  link?: string;
}

interface SerpApiAiModeResponse {
  text_blocks?: SerpApiAnswerBlock[];
  references?: SerpApiReference[];
  reconstructed_markdown?: string;
  error?: string;
}

function requireSerpApiKey(env: AiModeEnv): string {
  if (!env.SERPAPI_API_KEY) throw new Error('SERPAPI_API_KEY not set');
  return env.SERPAPI_API_KEY;
}

export async function chatCompletion(
  apiKey: string,
  userText: string,
): Promise<AiModeCompletion> {
  return fetchCompletion(apiKey, userText).catch((error: unknown) => {
    throw new Error(redactSerpApiError(error, apiKey));
  });
}

async function fetchCompletion(
  apiKey: string,
  userText: string,
): Promise<AiModeCompletion> {
  const params = new URLSearchParams({
    api_key: apiKey,
    engine: 'google_ai_mode',
    q: userText,
    gl: 'us',
    hl: 'en',
    no_cache: 'true',
  });
  const resp = await fetchWithTimeout(`${SERPAPI_URL}?${params.toString()}`, { method: 'GET' });
  if (!resp.ok) {
    const body = await resp.text().catch(() => {
      throw new Error(`SerpAPI AI Mode search failed: ${resp.status} (unable to read error response)`);
    });
    throw new Error(`SerpAPI AI Mode search failed: ${resp.status} ${body}`);
  }
  const payload: unknown = await resp.json().catch(() => {
    throw new Error('SerpAPI AI Mode invalid JSON response');
  });
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('SerpAPI AI Mode invalid response shape');
  }
  const data = payload as SerpApiAiModeResponse;
  if (typeof data.error === 'string' && data.error.length > 0) {
    throw new Error(`SerpAPI AI Mode error: ${data.error}`);
  }
  // Do not score a partial answer when the provider's evidence envelope is malformed.
  if ((data.error != null && typeof data.error !== 'string') ||
      (data.reconstructed_markdown != null && typeof data.reconstructed_markdown !== 'string') ||
      (data.text_blocks != null && !Array.isArray(data.text_blocks)) ||
      (data.references != null && !Array.isArray(data.references))) {
    throw new Error('SerpAPI AI Mode invalid response shape');
  }

  const reconstructed = data.reconstructed_markdown?.trim() ?? '';
  if (reconstructed.length > MAX_SERPAPI_ANSWER_TEXT_LENGTH) {
    throw new Error('SerpAPI answer exceeds structured-text size limit');
  }
  const text = reconstructed.length > 0
    ? reconstructed
    : flattenSerpApiAnswer(data.text_blocks);
  const citations = flattenSerpApiReferences(data.references);
  // References without an answer cannot establish an AI visibility result.
  if (text.length === 0) {
    throw new Error('SerpAPI AI Mode returned no usable content');
  }
  return { text, citations };
}

function normalizeHost(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    let host = u.hostname.toLowerCase();
    if (host.startsWith('www.')) host = host.slice(4);
    return host || null;
  } catch {
    return null;
  }
}

function mergeUrls(extracted: string[], engineCitations: string[]): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const url of [...extracted, ...engineCitations]) {
    const host = normalizeHost(url) ?? url.toLowerCase();
    if (seen.has(host)) continue;
    seen.add(host);
    merged.push(host);
    if (merged.length >= 30) break;
  }
  return merged;
}

function truncateError(msg: string): string {
  return msg.length > 500 ? msg.slice(0, 500) : msg;
}

function buildSkippedResult(prompt: Prompt, reason: string): EnginePromptResult {
  return {
    prompt_id: prompt.id,
    raw_response: '',
    brand_mentioned: 0,
    brand_cited_with_link: 0,
    cited_urls: [],
    competitors_mentioned: [],
    status: 'skipped',
    error_message: reason,
  };
}

function buildFailedResult(prompt: Prompt, err: unknown, apiKey?: string): EnginePromptResult {
  const message = redactSerpApiError(err, apiKey);
  console.error('runLive[ai_mode]: prompt failed', {
    prompt_id: prompt.id,
    message,
  });
  return {
    prompt_id: prompt.id,
    raw_response: '',
    brand_mentioned: 0,
    brand_cited_with_link: 0,
    cited_urls: [],
    competitors_mentioned: [],
    status: 'failed',
    error_message: truncateError(message),
  };
}

function buildResultFromPayload(
  brand: Brand,
  prompt: Prompt,
  payload: AiModeCompletion,
): EnginePromptResult {
  const citations = extractCitations(brand, payload.text);
  const mergedCited = mergeUrls(citations.cited_urls, payload.citations);
  const brandCitedWithLink =
    citations.brand_cited_with_link === 1 ||
    hasBrandInEngineCitations(brand.domain, payload.citations)
      ? 1
      : 0;
  return {
    prompt_id: prompt.id,
    raw_response: payload.text,
    brand_mentioned: citations.brand_mentioned,
    brand_cited_with_link: brandCitedWithLink,
    cited_urls: mergedCited,
    competitors_mentioned: citations.competitors_mentioned,
    engine_citations: payload.citations,
    status: 'ok',
  };
}

export async function runLive(
  env: AiModeEnv,
  brand: Brand,
  prompts: Prompt[],
  runId: string,
): Promise<void> {
  const CONCURRENCY = 5;
  const aiModeEnabled = /^(1|true|yes|on)$/i.test(
    env.SERPAPI_AI_MODE_ENABLED?.trim() ?? '',
  );
  if (!env.SERPAPI_API_KEY || !aiModeEnabled) {
    const reason = !env.SERPAPI_API_KEY
      ? 'no API key configured'
      : 'SERPAPI_AI_MODE_ENABLED is not enabled';
    await env.db.persistEngineRun(
      runId,
      ENGINE,
      MODEL,
      LIVE_CACHE_TTL_SECONDS,
      prompts.map((prompt) => buildSkippedResult(prompt, reason)),
    );
    return;
  }

  const results: EnginePromptResult[] = new Array(prompts.length);
  for (let i = 0; i < prompts.length; i += CONCURRENCY) {
    const chunkStart = i;
    const chunk = prompts.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (prompt, j) => {
        const idx = chunkStart + j;
        try {
          const payload = await chatCompletion(requireSerpApiKey(env), prompt.text);
          results[idx] = buildResultFromPayload(brand, prompt, payload);
        } catch (err) {
          results[idx] = buildFailedResult(prompt, err, env.SERPAPI_API_KEY);
        }
      }),
    );
  }

  try {
    await env.db.persistEngineRun(
      runId,
      ENGINE,
      MODEL,
      LIVE_CACHE_TTL_SECONDS,
      results,
    );
  } catch (err) {
    const message = redactSerpApiError(err, env.SERPAPI_API_KEY);
    console.error('runLive[ai_mode]: persistEngineRun failed', {
      run_id: runId,
      message,
    });
    await env.db.updateRun(runId, {
      status: 'failed',
      error: message,
      completed_at: Date.now(),
    }).catch(() => {});
  }
}

