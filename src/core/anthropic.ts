// Anthropic Claude runner. Mirrors src/openai.ts. Live mode only; the
// Anthropic Batch API is not used here.

import {
  buildSystemPrompt,
  extractCitations,
} from './openai.js';
import type {
  Brand,
  Db,
  EnginePromptResult,
  Prompt,
} from '../db/types.js';
import { fetchWithTimeout } from './fetch.js';
import { redactProviderError } from './provider-error.js';

export const MODEL = 'claude-haiku-4-5';
export const ENGINE = 'claude';

const LIVE_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';

export interface AnthropicEnv {
  db: Db;
  ANTHROPIC_API_KEY?: string;
}

function requireAnthropicKey(env: AnthropicEnv): string {
  if (!env.ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY not set');
  }
  return env.ANTHROPIC_API_KEY;
}

interface AnthropicMessageResponse {
  stop_reason?: string | null;
  content?: Array<{ type: string; text?: string }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateResponseShape(data: unknown): asserts data is AnthropicMessageResponse {
  if (!isRecord(data) ||
      (data.stop_reason != null && typeof data.stop_reason !== 'string') ||
      (data.content != null && (!Array.isArray(data.content) ||
        data.content.some((block: unknown) => !isRecord(block) ||
          typeof block.type !== 'string' || block.type.length === 0 ||
          (block.type === 'text' && typeof block.text !== 'string'))))) {
    throw new Error('Anthropic invalid response shape');
  }
}

export async function chatCompletion(
  apiKey: string,
  userText: string,
  systemPrompt: string,
  maxTokens: number = 600,
): Promise<string> {
  const resp = await fetchWithTimeout(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens,
      system: systemPrompt,
      messages: [{ role: 'user', content: userText }],
    }),
  }).catch((error: unknown) => { throw new Error(redactProviderError(error, apiKey)); });
  if (!resp.ok) {
    const text = await resp.text().catch(() => {
      // Body consumption can fail after fetch resolves; do not expose the
      // stream exception or its cause to callers and diagnostic logs.
      throw new Error(`Anthropic completion failed: ${resp.status} (unable to read error response)`);
    });
    throw new Error(`Anthropic completion failed: ${resp.status} ${redactProviderError(text, apiKey)}`);
  }
  const data: unknown = await resp.json().catch(() => {
    throw new Error('Anthropic invalid JSON response');
  });
  // Validate every content block before extracting text to avoid scoring a partial answer.
  validateResponseShape(data);
  // Non-streaming responses have a terminal stop_reason. Never score text
  // from a paused, refused, tool-use or metadata-incomplete response.
  if (data.stop_reason !== 'end_turn' && data.stop_reason !== 'stop_sequence') {
    throw new Error(`Anthropic response incomplete: ${redactProviderError(data.stop_reason ?? 'missing stop_reason', apiKey)}`);
  }
  const text = (data.content ?? [])
    .flatMap((block) =>
      block.type === 'text' && typeof block.text === 'string' && block.text.length > 0
        ? [block.text]
        : [],
    )
    .join('\n');
  if (text.trim().length === 0) {
    throw new Error('Anthropic response missing text content block');
  }
  return text;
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
  console.error('runLive[claude]: prompt failed', {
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

export async function runLive(
  env: AnthropicEnv,
  brand: Brand,
  prompts: Prompt[],
  runId: string,
): Promise<void> {
  // Bulk pattern — see src/openai.ts:runLive for the rationale.
  const CONCURRENCY = 5;

  if (!env.ANTHROPIC_API_KEY) {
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
          const responseText = await chatCompletion(
            requireAnthropicKey(env),
            prompt.text,
            buildSystemPrompt(),
          );
          const citations = extractCitations(brand, responseText);
          results[idx] = {
            prompt_id: prompt.id,
            raw_response: responseText,
            brand_mentioned: citations.brand_mentioned,
            brand_cited_with_link: citations.brand_cited_with_link,
            cited_urls: citations.cited_urls,
            competitors_mentioned: citations.competitors_mentioned,
            status: 'ok',
          };
        } catch (err) {
          results[idx] = buildFailedResult(prompt, err, env.ANTHROPIC_API_KEY);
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
    const message = redactProviderError(err, env.ANTHROPIC_API_KEY);
    console.error('runLive[claude]: persistEngineRun failed', {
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
