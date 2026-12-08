// Perplexity Agent API runner. Live mode only; uses the managed `fast` preset.
// Captures Agent API search-result source URLs alongside the answer text.
// Where inline citation IDs exist, only the referenced results qualify as
// answer citations; otherwise retain the provider's search-result fallback.

import {
  buildSystemPrompt,
  decodeHtmlCharacterReferences,
  extractCitations,
  hasBrandInEngineCitations,
  maskAnswerUrlMentions,
  visibleAnswerProse,
} from './openai.js';
import type {
  Brand,
  Db,
  EnginePromptResult,
  Prompt,
} from '../db/types.js';
import { fetchWithTimeout } from './fetch.js';
import { normalizeDomainInput } from './domain.js';
import { redactProviderError } from './provider-error.js';

// Perplexity is retiring fixed Sonar tiers on 2026-09-27. The Agent API
// maps legacy Sonar to the `fast` preset, which Perplexity may retune over
// time. Persist the preset identity instead of pretending it is one fixed
// underlying model.
export const PRESET = 'fast';
export const MODEL = 'preset:fast';
export const ENGINE = 'perplexity';

const LIVE_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const PERPLEXITY_URL = 'https://api.perplexity.ai/v1/agent';

export interface PerplexityEnv {
  db: Db;
  PERPLEXITY_API_KEY?: string;
}

function requirePerplexityKey(env: PerplexityEnv): string {
  if (!env.PERPLEXITY_API_KEY) {
    throw new Error('PERPLEXITY_API_KEY not set');
  }
  return env.PERPLEXITY_API_KEY;
}

interface PerplexityMessageOutput {
  type: 'message';
  content?: Array<{ type?: string; text?: unknown }>;
}

interface PerplexitySearchResultsOutput {
  type: 'search_results';
  results?: Array<{ id?: unknown; url?: unknown }>;
}

type PerplexityOutput =
  | PerplexityMessageOutput
  | PerplexitySearchResultsOutput
  | { type?: string; [key: string]: unknown };

interface PerplexityResponse {
  status?: string;
  error?: unknown;
  output?: PerplexityOutput[];
}

export interface PerplexityCompletion {
  text: string;
  citations: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateAgentOutput(output: unknown): void {
  // An incomplete evidence envelope must not turn a partial answer into a
  // successful visibility observation. Unknown output types remain supported.
  if (!Array.isArray(output) || output.some((item: unknown) => {
    if (!isRecord(item) || typeof item.type !== 'string') return true;
    if (item.type === 'message') {
      return !Array.isArray(item.content) || item.content.some((part: unknown) =>
        !isRecord(part) || typeof part.type !== 'string' ||
        (part.type === 'output_text' && typeof part.text !== 'string'));
    }
    if (item.type === 'search_results') {
      return !Array.isArray(item.results) || item.results.some((result: unknown) => !isRecord(result));
    }
    return false;
  })) {
    throw new Error('Perplexity Agent API invalid response shape');
  }
}

function extractAgentText(data: PerplexityResponse): string {
  const chunks: string[] = [];
  for (const item of data.output ?? []) {
    if (item.type !== 'message' || !('content' in item) || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (part.type === 'output_text' && typeof part.text === 'string') {
        chunks.push(part.text);
      }
    }
  }
  return chunks.join('');
}

function extractAgentCitations(data: PerplexityResponse, text: string): string[] {
  const citedIds = new Set<number>();
  // Markers in code, hidden markup or URL paths cannot cite a source, but
  // their presence (including encoded brackets) disables the broad fallback.
  const hasInlineMarkers = /\[(?:web:)?\d+\]/.test(decodeHtmlCharacterReferences(text));
  const prose = maskAnswerUrlMentions(visibleAnswerProse(text));
  for (const match of prose.matchAll(/(?<!\\)\[(?:web:)?(\d+)\]/g)) {
    const id = Number(match[1]);
    if (Number.isSafeInteger(id)) citedIds.add(id);
  }
  const matchingSources = new Map<number, string | null>();
  const urls: string[] = [];
  for (const item of data.output ?? []) {
    if (
      item.type !== 'search_results' ||
      !('results' in item) ||
      !Array.isArray(item.results)
    ) continue;
    for (const result of item.results) {
      if (typeof result.url !== 'string') continue;
      // WHATWG URL parsing silently strips raw control bytes and outer space.
      if (/[\u0000-\u001f\u007f]/.test(result.url) || result.url.trim() !== result.url) continue;
      try {
        const parsed = new URL(result.url);
        // Search-result metadata must point to a domain-shaped web host,
        // not a loopback, IP literal, or malformed DNS spelling.
        if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
            normalizeDomainInput(parsed.hostname) && !parsed.username && !parsed.password) {
          if (!hasInlineMarkers) {
            urls.push(result.url);
          } else if (typeof result.id === 'number' && citedIds.has(result.id)) {
            // Conflicting URLs for the same provider ID are ambiguous: fail closed.
            const previous = matchingSources.get(result.id);
            matchingSources.set(result.id, previous === undefined || previous === result.url
              ? result.url : null);
          }
        }
      } catch {
        // Bare hosts and malformed provider metadata are not source links.
      }
    }
  }
  return !hasInlineMarkers
    ? urls
    : [...matchingSources.values()].filter((url): url is string => url !== null);
}

function describeAgentError(data: PerplexityResponse): string {
  if (typeof data.error === 'string') return data.error;
  if (data.error && typeof data.error === 'object') {
    try {
      return JSON.stringify(data.error);
    } catch {}
  }
  return 'unknown error';
}

export async function chatCompletion(
  apiKey: string,
  userText: string,
  systemPrompt: string,
): Promise<PerplexityCompletion> {
  const resp = await fetchWithTimeout(PERPLEXITY_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      preset: PRESET,
      // Independent scans need no later response retrieval. This is not ZDR.
      store: false,
      input: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userText },
      ],
      tools: [{ type: 'web_search' }],
      tool_choice: { type: 'web_search' },
      temperature: 0.3,
      max_output_tokens: 600,
    }),
  }).catch((error: unknown) => { throw new Error(redactProviderError(error, apiKey)); });
  if (!resp.ok) {
    const text = await resp.text().catch(() => {
      throw new Error(`Perplexity Agent API failed: ${resp.status} (unable to read error response)`);
    });
    throw new Error(`Perplexity Agent API failed: ${resp.status} ${redactProviderError(text, apiKey)}`);
  }
  const payload: unknown = await resp.json().catch(() => {
    throw new Error('Perplexity invalid JSON response');
  });
  if (!isRecord(payload)) {
    throw new Error('Perplexity Agent API invalid response shape');
  }
  const data = payload as PerplexityResponse;
  if (data.status !== 'completed') {
    const status = typeof data.status === 'string'
      ? redactProviderError(data.status, apiKey)
      : 'unknown';
    throw new Error(
      'Perplexity Agent API status ' +
        status +
        ': ' +
        redactProviderError(describeAgentError(data), apiKey),
    );
  }
  validateAgentOutput(data.output);
  const text = extractAgentText(data);
  if (text.trim().length === 0) {
    throw new Error('Perplexity Agent API response missing output_text');
  }
  const citations = extractAgentCitations(data, text);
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
  const msg = redactProviderError(err, apiKey);
  console.error('runLive[perplexity]: prompt failed', {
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

function buildOkResult(
  brand: Brand,
  prompt: Prompt,
  payload: PerplexityCompletion,
): EnginePromptResult {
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
  env: PerplexityEnv,
  brand: Brand,
  prompts: Prompt[],
  runId: string,
): Promise<void> {
  // Bound provider calls while writing every fresh response in one final
  // batch. Perplexity citations are persisted alongside each response.
  const CONCURRENCY = 5;

  if (!env.PERPLEXITY_API_KEY) {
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
            requirePerplexityKey(env),
            prompt.text,
            buildSystemPrompt(),
          );
          results[idx] = buildOkResult(brand, prompt, payload);
        } catch (err) {
          results[idx] = buildFailedResult(prompt, err, env.PERPLEXITY_API_KEY);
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
    const message = redactProviderError(err, env.PERPLEXITY_API_KEY);
    console.error('runLive[perplexity]: persistEngineRun failed', {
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
