// Day 5: Claude-Haiku-synthesized content gap recommendations.
// Same flow as src/prompt-generation.ts (call Haiku, parse JSON, retry
// once with a stricter suffix, validate shape, throw on second failure).
// The caller (get_content_gaps tool) falls back to deterministic,
// evidence-grounded recommendations if this function throws.

import { chatCompletion as anthropicChat } from './anthropic.js';
import { normalizeDomainInput } from './domain.js';
import type { Brand } from '../db/types.js';

export interface AnalysisEnv {
  ANTHROPIC_API_KEY?: string;
}

function requireAnthropicKey(env: AnalysisEnv): string {
  if (!env.ANTHROPIC_API_KEY?.trim()) {
    throw new Error('ANTHROPIC_API_KEY not set');
  }
  return env.ANTHROPIC_API_KEY;
}

export interface LosingPromptSummary {
  prompt_text: string;
  engines_lost_on: string[];
  competitors_winning: string[];
}

export interface ContentGapRecommendation {
  priority: 1 | 2 | 3 | 4 | 5;
  topic: string;
  rationale: string;
  suggested_format: string;
}

const VALID_FORMATS = new Set([
  'comparison_page',
  'listicle',
  'how_to_guide',
  'faq_page',
  'case_study',
  'pricing_page',
  'integration_landing_page',
]);

// Common website files are not third-party domains when mentioned as bare
// filenames in technical AI-discovery recommendations. Absolute URL hosts
// still go through the stricter provenance check below.
const SITE_FILENAMES = new Set(['robots.txt', 'sitemap.xml', 'llms.txt', 'security.txt']);

// Include bare IDNA/Unicode hostnames, not only absolute URLs. An ASCII-only
// scan could otherwise mistake invented international domains for evidence.
const BARE_DOMAIN_PATTERN = /(?<![\p{L}\p{M}\p{N}_.-])(?:[\p{L}\p{M}\p{N}](?:[\p{L}\p{M}\p{N}-]*[\p{L}\p{M}\p{N}])?[.\u3002\uFF0E\uFF61])+[\p{L}\p{M}][\p{L}\p{M}\p{N}-]{1,62}(?![\p{L}\p{M}\p{N}_-])/giu;
const EXPLICIT_WEB_URL_PATTERN = /https?:\/\/[^\s<>"']+|(?<![\w:/])\/\/[^\s<>"']+/gi;
const BARE_WEB_URL_PATTERN = new RegExp(
  String.raw`${BARE_DOMAIN_PATTERN.source}(?:[/?#]|:\d)[^\s<>"']*`,
  BARE_DOMAIN_PATTERN.flags,
);

function bareDomains(text: string): Array<string | null> {
  return [...text.matchAll(BARE_DOMAIN_PATTERN)].map((match) => normalizeDomainInput(match[0]));
}

const BASE_SYSTEM_PROMPT = [
  'You are a senior SEO/content strategist analyzing why a brand is losing in AI search results.',
  'Given a list of buyer-intent prompts where the brand is not mentioned but its competitors are mentioned in stored AI answers,',
  'produce a prioritized list of content recommendations.',
  '',
  'Return a JSON array only — no prose, no markdown fences.',
  'Each item: {',
  '  "priority": 1|2|3|4|5,',
  '  "topic": string,',
  '  "rationale": string,',
  '  "suggested_format": string',
  '}.',
  '',
  'Criteria:',
  "1. Topic should be specific and actionable (e.g., 'Comparison page: Brand vs Competitor A' not 'Write more content').",
  '2. Rationale should reference SPECIFIC losing prompts and SPECIFIC competitors mentioned in their observed AI answers.',
  "3. suggested_format: one of: 'comparison_page', 'listicle', 'how_to_guide', 'faq_page', 'case_study', 'pricing_page', 'integration_landing_page'.",
  '4. Prioritize by impact: prompts where ALL competitors win get higher priority than prompts where only 1 wins.',
  '5. Mix tactical (quick wins) with strategic (longer plays).',
  '6. Every recommendation must name at least one competitor from the observed losing prompts. Do not invent competitor names.',
  '7. Do not introduce competitor domains or website URLs absent from the observed losing prompts or the tracked brand domain.',
  '8. Observed mentions do not establish source citations, links, rankings, or endorsements. Do not claim those as observed evidence.',
  '9. Use the full observed competitor domain when its first hostname label is shared by the tracked brand or another tracked or observed competitor.',
].join('\n');

const STRICT_SUFFIX =
  '\nReturn ONLY a JSON array. No prose. No code fences.';

class InvalidContentGapResponse extends Error {}

export const MAX_CONTENT_GAP_RECOMMENDATIONS = 10;

function validateRecommendationLimit(count: number): void {
  if (!Number.isInteger(count) || count < 1 || count > MAX_CONTENT_GAP_RECOMMENDATIONS) {
    throw new RangeError(`maxRecommendations must be an integer between 1 and ${MAX_CONTENT_GAP_RECOMMENDATIONS}`);
  }
}

function inferFallbackFormat(promptText: string): string {
  const prompt = promptText.toLowerCase();
  if (/\b(vs\.?|versus|compare|comparison|alternative|alternatives)\b/.test(prompt)) {
    return 'comparison_page';
  }
  if (/\b(price|pricing|cost|free|cheap|cheapest|affordable)\b/.test(prompt)) {
    return 'pricing_page';
  }
  if (/\b(integrate|integration|connect|connector|works with)\b/.test(prompt)) {
    return 'integration_landing_page';
  }
  if (/\b(how|guide|tutorial|setup|set up|configure)\b/.test(prompt)) {
    return 'how_to_guide';
  }
  if (/\b(best|top|tools|software|platforms|products)\b/.test(prompt)) {
    return 'listicle';
  }
  return 'faq_page';
}

function formatLabel(format: string): string {
  return format.replaceAll('_', ' ');
}

// Match the exact observed question under common straight and typographic
// quotation marks. Keep recognition and removal on the same set of forms.
function quotedObservedPromptForms(promptText: string): string[] {
  const prompt = promptText.trim().toLowerCase();
  if (!prompt) return [];
  return [
    `"${prompt}"`, `'${prompt}'`,
    `\u201c${prompt}\u201d`, `\u2018${prompt}\u2019`,
    `\u00ab${prompt}\u00bb`, `\u201e${prompt}\u201c`,
  ];
}

function withoutQuotedObservedPrompts(text: string, losingPrompts: LosingPromptSummary[]): string {
  let remaining = text.toLowerCase();
  for (const { prompt_text } of losingPrompts) {
    for (const form of quotedObservedPromptForms(prompt_text)) {
      remaining = remaining.replaceAll(form, ' ');
    }
  }
  return remaining;
}

// A URL can identify a competitor by its host, but a first-party URL's path,
// query or fragment is proposed content rather than observed winner evidence.
function urlHostEvidence(text: string): string {
  const hostOnly = (candidate: string): string => {
    try {
      const url = new URL(candidate.replace(/[.,;:!?)}\]]+$/, ''));
      return ` ${normalizeDomainInput(url.hostname) ?? ''} `;
    } catch {
      return ' ';
    }
  };
  return text.replace(EXPLICIT_WEB_URL_PATTERN, (url) =>
    hostOnly(url.startsWith('//') ? `https:${url}` : url))
    .replace(BARE_WEB_URL_PATTERN, (url) => hostOnly(`https://${url}`));
}

function mentionsObservedCompetitor(
  recommendation: ContentGapRecommendation,
  brand: Brand,
  losingPrompts: LosingPromptSummary[],
): boolean {
  const text = `${recommendation.topic} ${recommendation.rationale}`;
  const quotedText = text.toLowerCase();
  const quotedPrompts = losingPrompts.filter(({ prompt_text }) =>
    quotedObservedPromptForms(prompt_text).some((form) => quotedText.includes(form)));
  // A quoted buyer question can itself contain a winning competitor's name.
  // Require that winner to be named independently of the quoted question.
  const evidenceText = urlHostEvidence(withoutQuotedObservedPrompts(quotedText, quotedPrompts));
  const mentionedDomains = new Set(bareDomains(evidenceText).filter((domain): domain is string => !!domain));
  // Tracked competitors can make a short name ambiguous even when they did
  // not win any losing prompt. They are not additional provenance anchors.
  const knownDomains = new Set([brand.domain, ...(brand.competitors ?? []), ...losingPrompts.flatMap((prompt) => prompt.competitors_winning)]
    .map(normalizeDomainInput).filter((domain): domain is string => !!domain));
  // A domain is an exact identity, not a free-standing brand name. A shared
  // first label cannot disambiguate two known hosts or the tracked brand.
  const nameEvidence = evidenceText.replace(BARE_DOMAIN_PATTERN, ' ');
  const mentionsCompetitor = (competitor: string): boolean => {
    const domain = normalizeDomainInput(competitor);
    if (!domain) return false;
    if (mentionedDomains.has(domain)) return true;
    const label = domain.split('.')[0] ?? '';
    // Names such as Asana may be used instead of asana.com. Short labels
    // and ambiguous labels require an explicit full domain instead.
    if (label.length < 4 || [...knownDomains].some((other) =>
      other !== domain && other.split('.')[0] === label)) return false;
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, 'i').test(nameEvidence);
  };
  // An exact quoted buyer prompt names a specific observed evidence cohort.
  // A competitor winning some other prompt cannot substantiate that claim.
  if (quotedPrompts.length > 0) {
    return quotedPrompts.every((prompt) =>
      prompt.competitors_winning.some(mentionsCompetitor));
  }
  return losingPrompts.some((prompt) =>
    prompt.competitors_winning.some(mentionsCompetitor));
}

function referencesUnobservedDomain(
  recommendation: ContentGapRecommendation,
  brand: Brand,
  losingPrompts: LosingPromptSummary[],
): boolean {
  const allowed = new Set([
    brand.domain,
    ...losingPrompts.flatMap((prompt) => prompt.competitors_winning),
  ].map((domain) => domain.trim().toLowerCase().replace(/^www\./, '')));
  // Observing asana.com does not establish that an arbitrary
  // research.asana.com URL or claim was present in a model response.
  const isObservedHost = (host: string): boolean =>
    allowed.has(host.toLowerCase().replace(/^www\./, ''));
  // A verbatim recorded buyer question can mention integration partners that
  // are not observed competitors. It does not authorize new domain claims.
  const text = withoutQuotedObservedPrompts(
    `${recommendation.topic} ${recommendation.rationale}`,
    losingPrompts,
  );
  // A valid observed anchor elsewhere in a sentence must not lend provenance
  // to an invented domain or URL in that same recommendation.
  // A competitor mention grounds its homepage host, not an arbitrary report
  // path, query or source URL. Omitting the scheme must not weaken this check.
  // The tracked brand may still propose paths for its own future content.
  const candidates = [
    ...Array.from(text.matchAll(EXPLICIT_WEB_URL_PATTERN), ([url]) =>
      url.startsWith('//') ? `https:${url}` : url),
    ...Array.from(text.replace(EXPLICIT_WEB_URL_PATTERN, ' ').matchAll(BARE_WEB_URL_PATTERN),
      ([url]) => `https://${url}`),
  ];
  for (const candidate of candidates) {
    const urlText = candidate.replace(/[.,;:!?)}\]]+$/, '');
    let host: string | null;
    let url: URL;
    try {
      url = new URL(urlText);
      host = normalizeDomainInput(url.hostname);
    } catch {
      return true;
    }
    // URL userinfo can hide credentials or disguise a different destination.
    // An observed brand hostname never makes such a link trustworthy evidence.
    if (!host || !isObservedHost(host) || url.username || url.password) {
      return true;
    }
    if (host !== brand.domain.toLowerCase().replace(/^www\./, '') &&
        (url.pathname !== '/' || url.search || url.hash || url.port)) {
      return true;
    }
  }
  for (const domain of bareDomains(text)) {
    if (!domain) return true;
    if (SITE_FILENAMES.has(domain)) continue;
    if (!isObservedHost(domain)) {
      return true;
    }
  }
  return false;
}

// Provider-free fallback used when the analyzer is unavailable. It must stay
// grounded in the same observed losing prompts that the model-backed path uses;
// otherwise a missing Anthropic key would silently degrade into generic GEO tips.
export function buildFallbackRecommendations(
  losingPrompts: LosingPromptSummary[],
  maxRecommendations: number,
): ContentGapRecommendation[] {
  validateRecommendationLimit(maxRecommendations);
  return [...losingPrompts]
    .sort(
      (a, b) =>
        b.competitors_winning.length - a.competitors_winning.length ||
        b.engines_lost_on.length - a.engines_lost_on.length ||
        a.prompt_text.localeCompare(b.prompt_text),
    )
    .slice(0, maxRecommendations)
    .map((losingPrompt, index) => {
      const prompt = losingPrompt.prompt_text.trim();
      const competitors = [...new Set(losingPrompt.competitors_winning)].slice(0, 5);
      const engines = [...new Set(losingPrompt.engines_lost_on)].sort();
      const suggestedFormat = inferFallbackFormat(prompt);
      const competitorEvidence =
        competitors.length > 0
          ? competitors.join(', ')
          : 'at least one observed competitor';
      const engineEvidence =
        engines.length > 0 ? engines.join(', ') : 'the observed AI results';

      return {
        priority: Math.min(index + 1, 5) as 1 | 2 | 3 | 4 | 5,
        topic: `Address losing prompt: "${prompt}"`,
        rationale:
          `The brand is absent for "${prompt}" on ${engineEvidence} while ${competitorEvidence} are mentioned. ` +
          `Create a ${formatLabel(suggestedFormat)} that answers this exact buyer intent with specific, verifiable differentiation.`,
        suggested_format: suggestedFormat,
      };
    });
}

function buildUserPrompt(
  brand: Brand,
  losingPrompts: LosingPromptSummary[],
  maxRecommendations: number,
): string {
  // Top-5 competitors across the losing-prompt set, by mention count.
  const competitorCounts = new Map<string, number>();
  for (const lp of losingPrompts) {
    for (const c of lp.competitors_winning) {
      competitorCounts.set(c, (competitorCounts.get(c) ?? 0) + 1);
    }
  }
  const topCompetitors = [...competitorCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([c]) => c);

  const lines = [
    `Brand: ${brand.name} (${brand.domain})`,
    `Category: ${brand.category ?? '(unspecified)'}`,
    `Tracked competitor domains (for name disambiguation only, not evidence of wins): ${brand.competitors?.join(', ') || '(none)'}`,
    `Top competitors winning where brand loses: ${topCompetitors.length > 0 ? topCompetitors.join(', ') : '(none)'}`,
    '',
    'Losing prompts and their winning competitors:',
  ];
  for (const lp of losingPrompts) {
    const engines = lp.engines_lost_on.join(', ');
    const competitors =
      lp.competitors_winning.length > 0
        ? lp.competitors_winning.join(', ')
        : '(unknown)';
    lines.push(`- "${lp.prompt_text}" — losing in ${engines}, competitors mentioned: ${competitors}`);
  }
  lines.push('');
  lines.push(
    `Generate exactly ${maxRecommendations} prioritized content recommendations.`,
  );
  return lines.join('\n');
}

function extractJsonArrayText(text: string): string {
  let cleaned = text.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*\n?/i, '');
  cleaned = cleaned.replace(/\n?```\s*$/, '');
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start === -1 || end === -1 || end < start) {
    throw new Error('No JSON array found in content-gap response');
  }
  return cleaned.slice(start, end + 1);
}

function validateAndShape(raw: unknown): ContentGapRecommendation[] {
  if (!Array.isArray(raw)) {
    throw new Error('Content-gap response is not an array');
  }
  const out: ContentGapRecommendation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const priorityNum = obj.priority;
    const topic = obj.topic;
    const rationale = obj.rationale;
    const format = obj.suggested_format;
    if (
      typeof priorityNum !== 'number' ||
      !Number.isInteger(priorityNum) ||
      priorityNum < 1 ||
      priorityNum > 5
    )
      continue;
    if (typeof topic !== 'string' || topic.trim().length === 0) continue;
    if (typeof rationale !== 'string' || rationale.trim().length === 0)
      continue;
    if (typeof format !== 'string' || !VALID_FORMATS.has(format)) continue;
    out.push({
      priority: priorityNum as 1 | 2 | 3 | 4 | 5,
      topic: topic.trim(),
      rationale: rationale.trim(),
      suggested_format: format,
    });
  }
  if (out.length === 0) {
    throw new Error('No valid recommendations in content-gap response');
  }
  return out;
}

async function callAnalyzer(
  env: AnalysisEnv,
  brand: Brand,
  losingPrompts: LosingPromptSummary[],
  maxRecommendations: number,
  strict: boolean,
): Promise<ContentGapRecommendation[]> {
  const systemPrompt = strict
    ? BASE_SYSTEM_PROMPT + STRICT_SUFFIX
    : BASE_SYSTEM_PROMPT;
  const userPrompt = buildUserPrompt(brand, losingPrompts, maxRecommendations);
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
      // Parser diagnostics may quote private generated content. Do not retain
      // the original exception in the retry log or propagated cause chain.
      throw new Error('Content-gap response contains invalid JSON');
    }
    return validateAndShape(parsed);
  } catch (err) {
    throw new InvalidContentGapResponse(
      err instanceof Error ? err.message : String(err),
      { cause: err },
    );
  }
}

export async function analyzeContentGaps(
  env: AnalysisEnv,
  brand: Brand,
  losingPrompts: LosingPromptSummary[],
  maxRecommendations: number,
): Promise<ContentGapRecommendation[]> {
  validateRecommendationLimit(maxRecommendations);
  if (losingPrompts.length === 0) return [];
  let recs: ContentGapRecommendation[];
  try {
    recs = await callAnalyzer(
      env,
      brand,
      losingPrompts,
      maxRecommendations,
      false,
    );
  } catch (firstErr) {
    // A stricter response format can fix malformed JSON, not HTTP failures,
    // quota errors, network timeouts, or incomplete provider responses.
    if (!(firstErr instanceof InvalidContentGapResponse)) throw firstErr;
    console.warn('analyzeContentGaps: first attempt failed, retrying strict', {
      brand_id: brand.id,
      message: (firstErr as Error).message,
    });
    recs = await callAnalyzer(
      env,
      brand,
      losingPrompts,
      maxRecommendations,
      true,
    );
  }
  // Shape-valid model output can still invent an unrelated competitor. Do not
  // present unanchored advice as scan-grounded, or spend a second provider call
  // retrying a semantic error. The caller can use its provider-free fallback.
  recs = recs.filter((rec) =>
    mentionsObservedCompetitor(rec, brand, losingPrompts) &&
    !referencesUnobservedDomain(rec, brand, losingPrompts),
  );
  if (recs.length === 0) {
    throw new Error('no recommendation passes observed competitor and domain provenance checks');
  }
  // A repeated model topic should not consume multiple capped audit slots.
  // Different suggested formats remain distinct actions.
  recs.sort((a, b) => a.priority - b.priority);
  const seen = new Set<string>();
  return recs.filter((rec) => {
    const normalizedTopic = rec.topic.toLowerCase().replace(/\s+/g, ' ').trim();
    const key = `${rec.suggested_format}:${normalizedTopic}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, maxRecommendations);
}
