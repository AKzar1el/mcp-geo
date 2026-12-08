// xAI Grok runner. Live mode only. Uses the Responses API with required
// Web Search so visibility checks are grounded in current public web results.

import {
  buildSystemPrompt,
  extractCitations,
  extractUrls,
  hasBrandInEngineCitations,
} from './openai.js';
import type {
  Brand,
  Db,
  EnginePromptResult,
  Prompt,
} from '../db/types.js';
import { fetchWithTimeout } from './fetch.js';
import { redactProviderError } from './provider-error.js';
import { normalizeDomainInput } from './domain.js';

export const MODEL = 'grok-4.7';
export const ENGINE = 'grok';

const LIVE_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const XAI_RESPONSES_URL = 'https://api.x.ai/v1/responses';

export interface XAiEnv {
  db: Db;
  XAI_API_KEY?: string;
}

function requireXAiKey(env: XAiEnv): string {
  if (!env.XAI_API_KEY) {
    throw new Error('XAI_API_KEY not set');
  }
  return env.XAI_API_KEY;
}

interface XAiOutputText {
  type?: string;
  text?: unknown;
  annotations?: Array<{
    type?: string;
    url?: unknown;
    url_citation?: { url?: unknown };
    start_index?: number;
    end_index?: number;
  }>;
}

interface XAiOutputItem {
  type?: string;
  content?: XAiOutputText[];
}

interface XAiResponse {
  status?: string;
  output?: XAiOutputItem[];
}

export interface XAiCompletion {
  text: string;
  citations: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateResponseOutput(output: unknown): void {
  // Do not score a partial answer when another message block is malformed.
  // Unknown tool output types remain forward compatible.
  if (!Array.isArray(output) || output.some((item: unknown) => {
    if (!isRecord(item) || typeof item.type !== 'string') return true;
    if (item.type !== 'message') return false;
    return !Array.isArray(item.content) || item.content.some((part: unknown) => {
      if (!isRecord(part) || typeof part.type !== 'string') return true;
      if (part.type !== 'output_text') return false;
      // Annotation-only blocks carry no answer text or usable citation span.
      const annotationOnly = part.text === undefined && Array.isArray(part.annotations);
      return (!annotationOnly && typeof part.text !== 'string') || (part.annotations != null &&
        (!Array.isArray(part.annotations) || part.annotations.some((annotation: unknown) => !isRecord(annotation))));
    });
  })) {
    throw new Error('xAI Responses API invalid response shape');
  }
}

function extractResponseText(data: XAiResponse): string {
  const chunks: string[] = [];
  for (const item of data.output ?? []) {
    if (item.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (part.type === 'output_text' && typeof part.text === 'string') {
        chunks.push(part.text);
      }
    }
  }
  return chunks.join('');
}

function matchesInlineCitation(text: string, start: number, end: number, expectedUrl: unknown): boolean {
  if (typeof expectedUrl !== 'string') return false;
  // Reject raw provider metadata that URL parsing would silently repair.
  if (/[\u0000-\u001f\u007f]/.test(expectedUrl) || expectedUrl.trim() !== expectedUrl) return false;
  let canonicalUrl: string;
  try {
    canonicalUrl = new URL(expectedUrl).href;
  } catch {
    return false;
  }
  const matches = (span: string): boolean => {
    const match = /^\[\[\d+\]\]\((https?:\/\/.+)\)$/i.exec(span);
    if (!match) return false;
    try {
      return new URL(match[1]).href === canonicalUrl;
    } catch {
      return false;
    }
  };
  // xAI documents character (Python-style) offsets. Handle both code points
  // and JS UTF-16 offsets to avoid losing citations after emoji in the answer.
  return matches(text.slice(start, end)) ||
    matches(Array.from(text).slice(start, end).join(''));
}

function extractResponseCitations(data: XAiResponse, text: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  // The provider's offsets address individual blocks, but code fences and
  // hidden markup can span blocks. Require visible link evidence in the
  // assembled answer as well as a matching positioned annotation.
  const visibleUrls = new Set(extractUrls(text).flatMap((value) => {
    try { return [new URL(value).href]; } catch { return []; }
  }));
  const add = (value: unknown) => {
    if (typeof value !== 'string') return;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return;
    }
    // Model metadata must refer to a domain-shaped web host, not loopback,
    // IP literals, repeated-dot DNS names, or disguised userinfo.
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') ||
        !normalizeDomainInput(url.hostname) || url.username || url.password ||
        !visibleUrls.has(url.href) || seen.has(url.href)) return;
    seen.add(url.href);
    urls.push(url.href);
  };

  // xAI's top-level `citations` lists *every source visited* by web search,
  // including pages never referenced in the answer. Only positioned inline
  // URL citations can substantiate an answer-linked brand/source observation.
  for (const item of data.output ?? []) {
    if (item.type !== 'message' || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (part.type !== 'output_text' || typeof part.text !== 'string') continue;
      for (const annotation of part.annotations ?? []) {
        // Without offsets, annotations can also describe merely encountered
        // sources when inline citations are disabled.
        const citationUrl = annotation.url ?? annotation.url_citation?.url;
        if (annotation.type !== 'url_citation' ||
            !Number.isInteger(annotation.start_index) ||
            !Number.isInteger(annotation.end_index) ||
            (annotation.start_index ?? -1) < 0 ||
            (annotation.end_index ?? 0) <= (annotation.start_index ?? 0) ||
            (annotation.end_index ?? Infinity) > part.text.length ||
            !matchesInlineCitation(part.text, annotation.start_index!, annotation.end_index!, citationUrl)) continue;
        add(citationUrl);
      }
    }
  }
  return urls;
}

export async function chatCompletion(
  apiKey: string,
  userText: string,
  systemPrompt = buildSystemPrompt(),
): Promise<XAiCompletion> {
  const resp = await fetchWithTimeout(XAI_RESPONSES_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      // Each visibility scan is independent; no server-side response continuation is needed.
      store: false,
      input: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userText },
      ],
      tools: [{ type: 'web_search' }],
      tool_choice: 'required',
    }),
  }).catch((error: unknown) => { throw new Error(redactProviderError(error, apiKey)); });
  if (!resp.ok) {
    const text = await resp.text().catch(() => {
      throw new Error(`xAI Responses API failed: ${resp.status} (unable to read error response)`);
    });
    throw new Error(`xAI Responses API failed: ${resp.status} ${redactProviderError(text, apiKey)}`);
  }
  const payload: unknown = await resp.json().catch(() => {
    throw new Error('xAI invalid JSON response');
  });
  if (!isRecord(payload)) throw new Error('xAI Responses API invalid response shape');
  const data = payload as XAiResponse;
  if (data.status !== 'completed') {
    throw new Error(`xAI response incomplete: ${redactProviderError(data.status ?? 'missing status', apiKey)}`);
  }
  validateResponseOutput(data.output);
  const text = extractResponseText(data);
  if (text.trim().length === 0) {
    throw new Error('xAI response missing output_text');
  }
  return { text, citations: extractResponseCitations(data, text) };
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

function truncateError(message: string): string {
  return message.length > 500 ? message.slice(0, 500) : message;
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
  const message = redactProviderError(err, apiKey);
  console.error('runLive[grok]: prompt failed', {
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

function buildOkResult(
  brand: Brand,
  prompt: Prompt,
  payload: XAiCompletion,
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
  env: XAiEnv,
  brand: Brand,
  prompts: Prompt[],
  runId: string,
): Promise<void> {
  const CONCURRENCY = 5;

  if (!env.XAI_API_KEY) {
    await env.db.persistEngineRun(
      runId,
      ENGINE,
      MODEL,
      LIVE_CACHE_TTL_SECONDS,
      prompts.map(buildSkippedResult),
    );
    return;
  }

  const results: EnginePromptResult[] = new Array(prompts.length);
  for (let i = 0; i < prompts.length; i += CONCURRENCY) {
    const chunkStart = i;
    const chunk = prompts.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (prompt, j) => {
        const index = chunkStart + j;
        try {
          const payload = await chatCompletion(requireXAiKey(env), prompt.text);
          results[index] = buildOkResult(brand, prompt, payload);
        } catch (err) {
          results[index] = buildFailedResult(prompt, err, env.XAI_API_KEY);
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
    const message = redactProviderError(err, env.XAI_API_KEY);
    console.error('runLive[grok]: persistEngineRun failed', {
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
