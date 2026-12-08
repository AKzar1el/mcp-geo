// Google AI Overviews via SerpAPI. Mirrors perplexity.ts (engine-native
// citations alongside the answer text). No system prompt — SerpAPI is
// not an LLM; we're just reading Google's AI Overview block for the query.
//
// Many queries don't trigger an AI Overview at all. In that case we still
// write a prompt_response row (so the run is structurally complete) with
// raw_response='[NO_AI_OVERVIEW]'. extractCitations finds nothing useful in
// that sentinel and brand_mentioned stays 0; scoring naturally reflects
// "AI Overview rarely shows for this category" as a lower per-engine score.
//
// Cost: each SerpAPI call costs ~€0.005 on the lowest plan, ~€0.0015 on
// volume. 20 prompts × 1 brand = ~€0.10 per full multi-engine run.

import {
  extractCitations,
  hasBrandInEngineCitations,
} from './openai.js';
import type {
  Brand,
  Db,
  EnginePromptResult,
  Prompt,
} from '../db/types.js';
import { fetchWithTimeout } from './fetch.js';
import { redactSerpApiError } from './serpapi-error.js';
import {
  flattenSerpApiAnswer,
  flattenSerpApiReferences,
  type SerpApiAnswerBlock,
} from './serpapi-answer.js';

export const MODEL = 'serpapi-google-ai-overview';
export const ENGINE = 'ai_overviews';
export const NO_AI_OVERVIEW = '[NO_AI_OVERVIEW]';

const LIVE_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const SERPAPI_URL = 'https://serpapi.com/search.json';

export interface AiOverviewsEnv {
  db: Db;
  SERPAPI_API_KEY?: string;
}

function requireSerpApiKey(env: AiOverviewsEnv): string {
  if (!env.SERPAPI_API_KEY) {
    throw new Error('SERPAPI_API_KEY not set');
  }
  return env.SERPAPI_API_KEY;
}

export interface AiOverviewCompletion {
  text: string;
  citations: string[];
}

interface SerpApiReference {
  link?: string;
  source?: string;
  title?: string;
}

interface SerpApiAiOverview {
  text_blocks?: SerpApiAnswerBlock[];
  references?: SerpApiReference[];
  page_token?: string;
  serpapi_link?: string;
}

interface SerpApiResponse {
  ai_overview?: SerpApiAiOverview;
  error?: string;
}

function completionFromOverview(
  overview: SerpApiAiOverview,
): AiOverviewCompletion {
  const text = flattenSerpApiAnswer(overview.text_blocks, '•');
  const citations = flattenSerpApiReferences(overview.references);
  return { text: text.length > 0 ? text : NO_AI_OVERVIEW, citations };
}

function hasOverviewContent(completion: AiOverviewCompletion): boolean {
  // Reference metadata alone is not an AI-generated answer to score.
  return completion.text !== NO_AI_OVERVIEW;
}

async function fetchSerpApi(
  params: URLSearchParams,
): Promise<SerpApiResponse> {
  const resp = await fetchWithTimeout(`${SERPAPI_URL}?${params.toString()}`, {
    method: 'GET',
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => {
      throw new Error(`SerpAPI search failed: ${resp.status} (unable to read error response)`);
    });
    throw new Error(`SerpAPI search failed: ${resp.status} ${text}`);
  }
  const payload: unknown = await resp.json().catch(() => {
    throw new Error('SerpAPI AI Overview invalid JSON response');
  });
  // A malformed provider response is a failure, not evidence that no AI Overview appeared.
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('SerpAPI AI Overview invalid response shape');
  }
  const data = payload as SerpApiResponse;
  if (typeof data.error === 'string' && data.error.length > 0) {
    throw new Error(`SerpAPI error: ${data.error}`);
  }
  const overview = data.ai_overview;
  if ((data.error != null && typeof data.error !== 'string') ||
      (overview != null && (
        typeof overview !== 'object' || Array.isArray(overview) ||
        (overview.text_blocks != null && !Array.isArray(overview.text_blocks)) ||
        (overview.references != null && !Array.isArray(overview.references)) ||
        (overview.page_token != null && typeof overview.page_token !== 'string')
      ))) {
    throw new Error('SerpAPI AI Overview invalid response shape');
  }
  return data;
}

// SerpAPI doesn't take a system prompt — we're asking Google for an AI
// Overview, not asking an LLM to generate one.
export async function chatCompletion(
  apiKey: string,
  userText: string,
): Promise<AiOverviewCompletion> {
  return fetchCompletion(apiKey, userText).catch((error: unknown) => {
    throw new Error(redactSerpApiError(error, apiKey));
  });
}

async function fetchCompletion(
  apiKey: string,
  userText: string,
): Promise<AiOverviewCompletion> {
  const params = new URLSearchParams({
    api_key: apiKey,
    engine: 'google',
    q: userText,
    google_domain: 'google.com',
    gl: 'us',
    hl: 'en',
    no_cache: 'true',
  });
  const data = await fetchSerpApi(params);
  const overview = data.ai_overview;
  if (!overview) {
    return { text: NO_AI_OVERVIEW, citations: [] };
  }

  const direct = completionFromOverview(overview);
  if (hasOverviewContent(direct)) {
    return direct;
  }

  if (typeof overview.page_token === 'string' && overview.page_token.length > 0) {
    const followUp = await fetchSerpApi(
      new URLSearchParams({
        api_key: apiKey,
        engine: 'google_ai_overview',
        page_token: overview.page_token,
        no_cache: 'true',
      }),
    );
    if (!followUp.ai_overview) {
      throw new Error('SerpAPI AI Overview follow-up returned no overview');
    }
    const resolved = completionFromOverview(followUp.ai_overview);
    if (!hasOverviewContent(resolved)) {
      throw new Error('SerpAPI AI Overview follow-up returned no usable content');
    }
    return resolved;
  }

  return { text: NO_AI_OVERVIEW, citations: [] };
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

function buildSkippedResult(prompt: Prompt): EnginePromptResult {
  return {
    prompt_id: prompt.id,
    raw_response: '',
    brand_mentioned: 0,
    brand_cited_with_link: 0,
    cited_urls: [],
    competitors_mentioned: [],
    status: 'skipped',
    error_message: 'no API key configured',
  };
}

function buildFailedResult(prompt: Prompt, err: unknown, apiKey?: string): EnginePromptResult {
  const msg = redactSerpApiError(err, apiKey);
  console.error('runLive[ai_overviews]: prompt failed', {
    prompt_id: prompt.id,
    message: msg,
  });
  return {
    prompt_id: prompt.id,
    raw_response: '',
    brand_mentioned: 0,
    brand_cited_with_link: 0,
    cited_urls: [],
    competitors_mentioned: [],
    status: 'failed',
    error_message: truncateError(msg),
  };
}

function buildResultFromPayload(
  brand: Brand,
  prompt: Prompt,
  payload: AiOverviewCompletion,
): EnginePromptResult {
  // No-overview sentinel: "Google's AI Overview didn't trigger for this
  // prompt" is a legitimate signal, not an error. status stays 'ok' so
  // the row counts toward the per-engine total, but brand_mentioned=0
  // naturally drags the AI Overviews score down — accurate.
  if (payload.text === NO_AI_OVERVIEW && payload.citations.length === 0) {
    return {
      prompt_id: prompt.id,
      raw_response: NO_AI_OVERVIEW,
      brand_mentioned: 0,
      brand_cited_with_link: 0,
      cited_urls: [],
      competitors_mentioned: [],
      status: 'ok',
    };
  }
  const citations = extractCitations(brand, payload.text);
  const merged_cited = mergeUrls(citations.cited_urls, payload.citations);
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
    cited_urls: merged_cited,
    competitors_mentioned: citations.competitors_mentioned,
    engine_citations: payload.citations,
    status: 'ok',
  };
}

export async function runLive(
  env: AiOverviewsEnv,
  brand: Brand,
  prompts: Prompt[],
  runId: string,
): Promise<void> {
  // Bound provider calls while writing every fresh response in one final
  // batch. AI Overview citations are persisted alongside each response.
  const CONCURRENCY = 5;

  if (!env.SERPAPI_API_KEY) {
    const results = prompts.map(buildSkippedResult);
    await env.db.persistEngineRun(
      runId,
      ENGINE,
      MODEL,
      LIVE_CACHE_TTL_SECONDS,
      results,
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
          const payload = await chatCompletion(
            requireSerpApiKey(env),
            prompt.text,
          );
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
    console.error('runLive[ai_overviews]: persistEngineRun failed', {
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
