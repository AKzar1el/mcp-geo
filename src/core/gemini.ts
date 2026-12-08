// Google Gemini runner. Live mode only — Gemini doesn't have a comparable
// batch API for chat completions. Uses the public Generative Language API
// (API key in the x-goog-api-key header).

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

// Google restricts Gemini 2.5 access for some new projects. Keep the
// default on the current cost-efficient Flash-Lite generation instead.
export const MODEL = 'gemini-3.1-flash-lite';
export const ENGINE = 'gemini';

const LIVE_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const GEMINI_BASE =
  'https://generativelanguage.googleapis.com/v1beta/models';

export interface GeminiEnv {
  db: Db;
  GEMINI_API_KEY?: string;
}

function requireGeminiKey(env: GeminiEnv): string {
  if (!env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY not set');
  }
  return env.GEMINI_API_KEY;
}

function redactGeminiError(error: unknown, apiKey?: string): string {
  let message = error instanceof Error ? error.message : String(error);
  if (apiKey) {
    const formEncoded = new URLSearchParams({ key: apiKey }).toString().slice('key='.length);
    for (const value of new Set([apiKey, encodeURIComponent(apiKey), formEncoded])) {
      if (value) message = message.split(value).join('[REDACTED]');
    }
  }
  // Keep redacting credential-bearing URLs echoed by upstream diagnostics.
  return message.replace(/(\bkey=)[^\s&;"'<>]+/gi, '$1[REDACTED]');
}

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateResponseShape(data: unknown): asserts data is GeminiResponse {
  if (!isRecord(data) ||
      (data.promptFeedback != null && (!isRecord(data.promptFeedback) ||
        (data.promptFeedback.blockReason != null && typeof data.promptFeedback.blockReason !== 'string'))) ||
      (data.candidates != null && !Array.isArray(data.candidates))) {
    throw new Error('Gemini invalid response shape');
  }
  const candidate: unknown = Array.isArray(data.candidates) ? data.candidates[0] : undefined;
  if (candidate === undefined) return;
  if (!isRecord(candidate) ||
      (candidate.finishReason != null && typeof candidate.finishReason !== 'string') ||
      (candidate.content != null && (!isRecord(candidate.content) ||
        (candidate.content.parts != null && (!Array.isArray(candidate.content.parts) ||
          candidate.content.parts.some((part: unknown) => !isRecord(part) ||
            ('text' in part && typeof part.text !== 'string') ||
            ('thought' in part && typeof part.thought !== 'boolean'))))))) {
    throw new Error('Gemini invalid response shape');
  }
}

export async function chatCompletion(
  apiKey: string,
  userText: string,
  systemPrompt: string,
): Promise<string> {
  const url = `${GEMINI_BASE}/${MODEL}:generateContent`;
  const resp = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userText }] }],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 600,
      },
    }),
  }).catch((error: unknown) => { throw new Error(redactGeminiError(error, apiKey)); });
  if (!resp.ok) {
    const text = await resp.text().catch(() => {
      throw new Error(`Gemini completion failed: ${resp.status} (unable to read error response)`);
    });
    throw new Error(`Gemini completion failed: ${resp.status} ${redactGeminiError(text, apiKey)}`);
  }
  const data: unknown = await resp.json().catch(() => {
    throw new Error('Gemini invalid JSON response');
  });
  // Reject malformed answer parts before filtering; partial text must not be scored.
  validateResponseShape(data);
  if (data.promptFeedback?.blockReason) {
    throw new Error(
      `Gemini blocked prompt: ${redactGeminiError(data.promptFeedback.blockReason, apiKey)}`,
    );
  }
  const candidate = data.candidates?.[0];
  if (!candidate) {
    throw new Error('Gemini response missing candidates[0]');
  }
  // Missing termination metadata is not evidence of a complete answer.
  if (candidate.finishReason !== 'STOP') {
    throw new Error(
      `Gemini response incomplete: ${redactGeminiError(candidate.finishReason ?? 'missing finishReason', apiKey)}`,
    );
  }
  const text = candidate.content?.parts
    ?.filter((part) => part.thought !== true && typeof part.text === 'string')
    .map((part) => part.text)
    .join('');
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new Error('Gemini response missing usable non-thinking text parts');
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
  const msg = redactGeminiError(err, apiKey);
  console.error('runLive[gemini]: prompt failed', {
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
  env: GeminiEnv,
  brand: Brand,
  prompts: Prompt[],
  runId: string,
): Promise<void> {
  // Bulk pattern — see src/openai.ts:runLive. Gemini's free-tier
  // daily quota is very low (a handful of req/min); rate-limited
  // failures now produce status='failed' rows instead of being
  // silently dropped.
  const CONCURRENCY = 5;

  if (!env.GEMINI_API_KEY) {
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
            requireGeminiKey(env),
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
          results[idx] = buildFailedResult(prompt, err, env.GEMINI_API_KEY);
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
    const message = redactGeminiError(err, env.GEMINI_API_KEY);
    console.error('runLive[gemini]: persistEngineRun failed', {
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
