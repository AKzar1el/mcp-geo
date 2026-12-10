// OpenAI runners: live (synchronous loop) and batch (Files + Batch API).
// We call the HTTP API directly via fetch() so the worker bundle stays small
// and we keep Workers runtime compatibility without the openai npm package.

import type {
  Brand,
  Db,
  EnginePromptResult,
  Prompt,
  Run,
} from '../db/types.js';
import { fetchWithTimeout } from './fetch.js';
import { hasExplicitWebUrlAuthority, normalizeDomainInput } from './domain.js';
import { redactProviderError } from './provider-error.js';

export const MODEL = 'gpt-5-search-api';
const BATCH_MODEL = 'gpt-4o-mini';
const BATCH_ENDPOINT = '/v1/chat/completions';
const ENGINE = 'chatgpt';

const LIVE_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const BATCH_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;

const OPENAI_BASE = 'https://api.openai.com/v1';

// TODO: when input/output volume grows we can route JSONL through an R2
// bucket (env.OPENAI_BATCH_BUCKET) instead of holding it in memory. v1
// uploads straight to OpenAI's Files API, so no R2 is needed today.

export interface OpenAiEnv {
  db: Db;
  OPENAI_API_KEY?: string;
}

function requireOpenAiKey(env: OpenAiEnv): string {
  if (!env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY not set');
  }
  return env.OPENAI_API_KEY;
}

export function buildSystemPrompt(): string {
  return [
    'You are answering a search query that a real buyer might ask an AI assistant when researching products in a category.',
    'Answer concisely, naming 3-7 specific tools/brands when relevant.',
    'Include short URLs (homepages) for tools you recommend, in the form `[Tool Name](https://tool.com)`.',
    "If you don't know, say so.",
    "Don't say you're an AI.",
  ].join(' ');
}

const HASH_FIELD_SEP = '\x1f'; // ASCII unit separator. NOT NUL — a NUL delimiter makes git treat this file as binary.

export async function hashPrompt(
  promptText: string,
  engine: string,
  model: string,
): Promise<string> {
  const input = `${promptText}${HASH_FIELD_SEP}${engine}${HASH_FIELD_SEP}${model}`;
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function isResponseRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

interface OpenAiCompletion {
  text: string;
  citations: string[];
}

export async function chatCompletion(
  apiKey: string,
  userText: string,
): Promise<OpenAiCompletion> {
  const resp = await fetchWithTimeout(`${OPENAI_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      web_search_options: { search_context_size: 'medium' },
      messages: [
        { role: 'system', content: buildSystemPrompt() },
        { role: 'user', content: userText },
      ],
    }),
  }).catch((error: unknown) => { throw new Error(redactProviderError(error, apiKey)); });
  if (!resp.ok) {
    const text = await resp.text().catch(() => {
      throw new Error(`OpenAI chat completion failed: ${resp.status} (unable to read error response)`);
    });
    throw new Error(`OpenAI chat completion failed: ${resp.status} ${redactProviderError(text, apiKey)}`);
  }
  const data: unknown = await resp.json().catch(() => {
    throw new Error('OpenAI invalid JSON response');
  });
  if (!isResponseRecord(data) || !Array.isArray(data.choices)) {
    throw new Error('OpenAI invalid response shape');
  }
  const choice: unknown = data.choices[0];
  if (!isResponseRecord(choice) ||
      (choice.finish_reason != null && typeof choice.finish_reason !== 'string')) {
    throw new Error('OpenAI invalid response shape');
  }
  const finishReason = choice.finish_reason;
  // Only a normally finished, non-streaming answer is scoreable. Missing
  // metadata or tool handoff can contain partial text.
  if (finishReason !== 'stop') {
    throw new Error(`OpenAI response incomplete: ${redactProviderError(finishReason ?? 'missing finish_reason', apiKey)}`);
  }
  const message = choice.message;
  if (!isResponseRecord(message) ||
      (message.annotations != null && !Array.isArray(message.annotations))) {
    throw new Error('OpenAI invalid response shape');
  }
  const content = message.content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error('OpenAI response missing choices[0].message.content');
  }
  const annotations: unknown[] = Array.isArray(message.annotations) ? message.annotations : [];
  const citations = annotations
    .flatMap((annotation) => isResponseRecord(annotation) && annotation.type === 'url_citation' &&
      isResponseRecord(annotation.url_citation) ? [annotation.url_citation.url] : [])
    .filter((url): url is string => typeof url === 'string' && normalizeHost(url) !== null);
  return { text: content, citations };
}

export interface CitationExtraction {
  brand_mentioned: 0 | 1;
  brand_cited_with_link: 0 | 1;
  cited_urls: string[];
  competitors_mentioned: string[];
}

// These common two-label public suffixes need the label immediately before
// the suffix, not the entire host minus its final label. This deliberately
// avoids guessing that every two-letter TLD has the same registry structure.
const COMMON_TWO_LABEL_PUBLIC_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'net.uk', 'ac.uk', 'gov.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'org.nz', 'govt.nz',
  'co.jp', 'or.jp', 'ne.jp',
  'com.br', 'com.mx', 'com.tr', 'com.sg', 'com.hk', 'com.tw',
  'co.kr', 'co.za', 'co.in', 'com.cn', 'com.ar',
  'co.id', 'com.ph', 'com.my',
  'com.co', 'co.il', 'com.vn',
  'com.pk', 'co.th', 'com.sa', 'com.eg',
  'co.ke', 'com.ng', 'co.ug', 'com.bd', 'co.bd',
]);

// The PSL's private section also assigns separate registrable names to
// hosting tenants. Provider names must not stand in for tenant brands.
const COMMON_TWO_LABEL_PRIVATE_SUFFIXES = new Set([
  'github.io', 'pages.dev', 'vercel.app', 'netlify.app', 'blogspot.com',
]);

function rootTermFromDomain(domain: string): string {
  // 'example.com' -> 'example', 'monday.com' -> 'monday', 'notion.so' -> 'notion'
  const noProto = domain.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
  const host = noProto.split('/')[0] ?? noProto;
  const parts = host.split('.');
  if (parts.length <= 1) return host.toLowerCase();
  const suffix = parts.slice(-2).join('.').toLowerCase();
  if (parts.length >= 3 &&
      (COMMON_TWO_LABEL_PUBLIC_SUFFIXES.has(suffix) || COMMON_TWO_LABEL_PRIVATE_SUFFIXES.has(suffix))) {
    return parts[parts.length - 3]!.toLowerCase();
  }
  // A tracked subdomain (e.g. shop.rival.com) still names the parent brand
  // in prose. The whole host-minus-TLD (shop.rival) is not a usable word.
  return parts[parts.length - 2]!.toLowerCase();
}

// Decode a single canonical Punycode label without Node-only modules; the
// same mention matcher is bundled into both the Worker and the stdio CLI.
function unicodeRootFromPunycode(asciiRoot: string): string | null {
  if (!asciiRoot.startsWith('xn--') || asciiRoot.length > 63) return null;
  const input = asciiRoot.slice(4);
  const delimiter = input.lastIndexOf('-');
  const output = delimiter >= 0 ? [...input.slice(0, delimiter)] : [];
  let offset = delimiter >= 0 ? delimiter + 1 : 0;
  let codePoint = 128;
  let index = 0;
  let bias = 72;

  while (offset < input.length) {
    const previousIndex = index;
    let weight = 1;
    for (let k = 36; ; k += 36) {
      if (offset >= input.length) return null;
      const char = input.charCodeAt(offset++);
      const digit = char >= 97 && char <= 122 ? char - 97
        : char >= 48 && char <= 57 ? char - 22 : -1;
      if (digit < 0 || digit > Math.floor((Number.MAX_SAFE_INTEGER - index) / weight)) return null;
      index += digit * weight;
      const threshold = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
      if (digit < threshold) break;
      if (weight > Number.MAX_SAFE_INTEGER / (36 - threshold)) return null;
      weight *= 36 - threshold;
    }
    const size = output.length + 1;
    let delta = previousIndex === 0 ? Math.floor((index - previousIndex) / 700)
      : Math.floor((index - previousIndex) / 2);
    delta += Math.floor(delta / size);
    let adjustment = 0;
    while (delta > 455) {
      delta = Math.floor(delta / 35);
      adjustment += 36;
    }
    bias = adjustment + Math.floor((36 * delta) / (delta + 38));
    codePoint += Math.floor(index / size);
    index %= size;
    if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return null;
    output.splice(index++, 0, String.fromCodePoint(codePoint));
  }

  const decoded = output.join('');
  try {
    // WHATWG's IDNA-to-ASCII pass also rejects invalid or noncanonical labels.
    return new URL(`http://${decoded}`).hostname === asciiRoot ? decoded.normalize('NFC') : null;
  } catch {
    return null;
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Matches `term` only as a standalone token — not buried inside a larger
// word. Combining marks belong to words too; a decomposed accent is not a boundary.
function termMatchIndex(text: string, term: string): number {
  const t = term.trim();
  if (t.length === 0) return -1;
  const re = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${escapeRegExp(t)}(?![\\p{L}\\p{N}\\p{M}])`, 'iu');
  return re.exec(text)?.index ?? -1;
}

export interface MatchTerms {
  domain: string;
  name?: string;
  aliases?: string[];
  excludeTerms?: string[];
}

function domainMatchIndex(text: string, domain: string): number {
  const fullDomain =
    domain.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0]?.toLowerCase() ?? '';
  if (fullDomain.length === 0) return -1;

  const variants = [fullDomain];
  if (fullDomain.includes('xn--')) {
    // Answer text can spell a tracked IDN host in Unicode even though its
    // stored canonical domain is Punycode. Decode only validated labels.
    const unicodeDomain = fullDomain.split('.')
      .map((label) => unicodeRootFromPunycode(label) ?? label).join('.');
    if (unicodeDomain !== fullDomain) variants.push(unicodeDomain);
  }

  for (const variant of variants) {
    // Require the exact domain or a subdomain, never a lookalike suffix,
    // prefix, or repeated-dot pseudo-host. Preserve original text offsets.
    const re = new RegExp(
      `(?:^|[^\\p{L}\\p{N}\\p{M}-])((?:[a-z0-9-]+\\.)*${escapeRegExp(variant)})(?!\\.+[\\p{L}\\p{N}\\p{M}-])(?=$|[^\\p{L}\\p{N}\\p{M}.-]|\\.(?![\\p{L}\\p{N}\\p{M}-]))`,
      'iu',
    );
    const match = re.exec(text);
    if (match?.[1]) return match.index + match[0].indexOf(match[1]);
  }
  return -1;
}

function rootTermMatchIndexOutsideHostname(text: string, term: string): number {
  const t = term.trim();
  if (t.length === 0) return -1;
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}\\p{M}.])${escapeRegExp(t)}(?![\\p{L}\\p{N}\\p{M}]|\\.(?=[\\p{L}\\p{N}\\p{M}-]))`,
    'iu',
  );
  return re.exec(text)?.index ?? -1;
}

function findCanonicalTermSetMatchIndex(text: string, terms: MatchTerms): number {
  // 1. Exact domain/subdomain reference - highest confidence, never suppressed.
  const domainIndex = domainMatchIndex(text, terms.domain);
  if (domainIndex !== -1) return domainIndex;
  // 2. Explicit aliases — user-declared, count as word matches, never suppressed.
  for (const a of terms.aliases ?? []) {
    const aliasIndex = termMatchIndex(text, a);
    if (aliasIndex !== -1) return aliasIndex;
  }
  const excluded = new Set((terms.excludeTerms ?? []).map((e) => e.trim().toLowerCase()));
  // 3. Brand name as a standalone word — unless excluded.
  if (terms.name && !excluded.has(terms.name.trim().toLowerCase())) {
    const nameIndex = termMatchIndex(text, terms.name);
    if (nameIndex !== -1) return nameIndex;
  }
  // 4. Bare domain root as a standalone word — unless excluded.
  const root = rootTermFromDomain(terms.domain);
  if (root.length > 0 && !excluded.has(root)) {
    const rootIndex = rootTermMatchIndexOutsideHostname(text, root);
    if (rootIndex !== -1) return rootIndex;
  }
  // IDN domains are stored as Punycode, but an answer may name the brand
  // using its human-readable label. Require a lossless round-trip so an
  // invalid encoded label cannot silently become an unrelated word.
  if (root.startsWith('xn--') && !excluded.has(root)) {
    const decodedRoot = unicodeRootFromPunycode(root)?.toLowerCase();
    if (decodedRoot && decodedRoot !== root && !excluded.has(decodedRoot)) {
      const unicodeIndex = rootTermMatchIndexOutsideHostname(text, decodedRoot);
      if (unicodeIndex !== -1) return unicodeIndex;
    }
  }
  return -1;
}

export function findTermSetMatchIndex(text: string, terms: MatchTerms): number {
  // NFC equates precomposed and decomposed Unicode without folding accents.
  // Report the original UTF-16 offset for excerpt slicing, not the NFC offset.
  const canonicalText = text.normalize('NFC');
  const canonicalTerms: MatchTerms = {
    domain: terms.domain.normalize('NFC'),
    name: terms.name?.normalize('NFC'),
    aliases: terms.aliases?.map((alias) => alias.normalize('NFC')),
    excludeTerms: terms.excludeTerms?.map((term) => term.normalize('NFC')),
  };
  const index = findCanonicalTermSetMatchIndex(canonicalText, canonicalTerms);
  if (index === -1 || canonicalText === text) return index;

  // A composed character may cover several original code units. Find the
  // first source offset contributing to the matched canonical character.
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (text.slice(0, mid + 1).normalize('NFC').length > index) high = mid;
    else low = mid + 1;
  }
  return low;
}

function mentionsTermSet(text: string, terms: MatchTerms): boolean {
  return findTermSetMatchIndex(text, terms) !== -1;
}

// True when host IS the domain or a subdomain of it. A substring check
// would also match lookalike domains that merely end with the brand
// domain — "notacme.com".includes("acme.com") is true.
export function hostMatchesDomain(host: string, domain: string): boolean {
  let d = domain
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0]
    .toLowerCase();
  let h = host.toLowerCase();
  // A single terminal DNS root dot is valid; repeated dots are not.
  if (d.endsWith('.')) d = d.slice(0, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (!d || !h) return false;
  if ([d, h].some((value) => value.startsWith('.') || value.includes('..') || value.endsWith('.'))) {
    return false;
  }
  return h === d || h.endsWith(`.${d}`);
}

function normalizeHost(rawUrl: string, prose = false): string | null {
  // WHATWG URL trims outer whitespace and strips tabs/newlines; raw provider
  // annotations containing those bytes are not reliable citation evidence.
  if (/[\u0000-\u001f\u007f]/.test(rawUrl) || rawUrl !== rawUrl.trim()) return null;
  if (!prose && !hasExplicitWebUrlAuthority(rawUrl)) return null;
  try {
    const u = new URL(rawUrl);
    // Native source metadata is link evidence only when it points to a web URL.
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    // Userinfo can disguise the actual destination and is not reliable source evidence.
    if (u.username || u.password) return null;
    let host = u.hostname.toLowerCase();
    // Strip terminal prose punctuation from a bare URL's hostname.
    // DNS names cannot end in commas, semicolons or exclamation marks.
    if (prose) host = host.replace(/[;,!]+$/, '');
    if (host.endsWith('.')) host = host.slice(0, -1);
    if (host.endsWith('.')) return null; // Do not turn repeated root dots into brand evidence.
    // Reuse the brand-domain gate, then exclude internal/special-use names.
    // A syntactically valid hostname is not necessarily a public citation.
    const normalized = normalizeDomainInput(host);
    if (!normalized) return null;
    if (normalized === 'home.arpa' ||
        ['.local', '.localhost', '.internal', '.test', '.invalid', '.example', '.home.arpa']
          .some((suffix) => normalized.endsWith(suffix))) return null;
    return normalized;
  } catch {
    return null;
  }
}

// Text extraction already returns canonical public hosts; provider metadata
// must pass the same URL gate before it can enter the persisted evidence list.
export function mergeCitationHosts(
  extractedHosts: readonly string[],
  engineCitations: readonly string[],
): string[] {
  const hosts = new Set(extractedHosts);
  for (const url of engineCitations) {
    if (hosts.size >= 30) break;
    const host = normalizeHost(url);
    if (host) hosts.add(host);
  }
  return [...hosts].slice(0, 30);
}

// Keep linked-brand scoring independent of the bounded citation evidence list.
export function hasBrandInEngineCitations(
  brandDomain: string,
  urls: readonly string[],
): boolean {
  return urls.some((url) => {
    const host = normalizeHost(url);
    return host !== null && hostMatchesDomain(host, brandDomain);
  });
}

function omitMarkdownCodeExamples(text: string): string {
  // Example commands and JSON snippets are not sources cited by the answer.
  // Treat an unterminated fence as code through the end of the response.
  let fence: { char: string; length: number; quoted: boolean } | null = null;
  let indentedCode = false;
  let paragraphOpen = false;
  let listContentIndent = 0;
  let blankLines = 0;
  return text.split(/\r?\n/).map((line) => {
    // A fenced block may be nested in a Markdown quote. The quote markers
    // are containers, not part of the code fence itself.
    const quotePrefix = /^(?:[ \t]{0,3}>[ \t]?)+/.exec(line);
    const fenceLine = quotePrefix && (!fence || fence.quoted)
      ? line.slice(quotePrefix[0].length) : line;
    if (fence?.quoted && !quotePrefix) fence = null;
    const marker = /^[ \t]{0,3}(`+|~+)/.exec(fenceLine);
    if (fence) {
      if (
        marker && marker[1][0] === fence.char &&
        marker[1].length >= fence.length &&
        fenceLine.slice(marker[0].length).trim() === ''
      ) fence = null;
      paragraphOpen = false;
      return '';
    }
    if (marker && marker[1].length >= 3) {
      fence = { char: marker[1][0], length: marker[1].length, quoted: Boolean(quotePrefix) };
      paragraphOpen = false;
      return '';
    }
    if (!line.trim()) {
      paragraphOpen = false;
      if (++blankLines > 1) listContentIndent = 0;
      return '';
    }
    blankLines = 0;
    // CommonMark thematic breaks interrupt paragraphs, and a setext
    // underline ends its heading. Indented code can start on the next line
    // without an intervening blank line in either case.
    const thematicBreak = /^[ \t]{0,3}(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})$/.test(line);
    const setextUnderline = paragraphOpen && /^[ \t]{0,3}(?:=+|-+)[ \t]*$/.test(line);
    if (thematicBreak || setextUnderline) {
      indentedCode = false;
      paragraphOpen = false;
      listContentIndent = 0;
      return '';
    }
    const leading = /^[ \t]*/.exec(line)?.[0] ?? '';
    let indent = 0;
    for (const char of leading) indent += char === '\t' ? 4 - (indent % 4) : 1;
    const listMarker = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+(?=\S)/.exec(line);
    if (listMarker) listContentIndent = listMarker[0].length;
    else if (indent < listContentIndent) listContentIndent = 0;
    // CommonMark code indentation cannot interrupt a paragraph (including a
    // list-item paragraph); list code requires four additional columns.
    const codeIndent = listContentIndent ? listContentIndent + 4 : 4;
    if (indent >= codeIndent && (indentedCode || !paragraphOpen)) {
      indentedCode = true;
      return '';
    }
    indentedCode = false;
    paragraphOpen = !/^[ \t]{0,3}#{1,6}(?:\s|$)/.test(line);
    return line.replace(/(`+)[^`\r\n]*?\1/g, ' ');
  }).join('\n');
}

function omitHiddenHtmlSubtrees(text: string): string {
  // Non-rendered HTML is not observable citation or mention evidence. Track
  // nested elements rather than stopping at the first same-name closing tag.
  // Unlike display:none or opacity:0, visibility:hidden can be overridden by
  // visibility:visible on a descendant, so preserve its inherited state.
  const tagRe = /<\/?(?!https?:\/\/)[a-z][^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/gi;
  const voidTags = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
    'meta', 'param', 'source', 'track', 'wbr',
  ]);
  const stack: {
    name: string;
    hidden: boolean;
    visibility: 'visible' | 'hidden';
    contentVisible: boolean;
    detailsOpen: boolean;
    summarySeen: boolean;
  }[] = [];
  let hiddenDepth = 0;
  const isVisible = () => !hiddenDepth &&
    (stack.length === 0 || (
      stack[stack.length - 1]!.visibility === 'visible' &&
      stack[stack.length - 1]!.contentVisible
    ));
  let cursor = 0;
  let visible = '';
  for (const match of text.matchAll(tagRe)) {
    const index = match.index ?? 0;
    if (isVisible()) visible += text.slice(cursor, index);
    const tag = match[0];
    const name = /^<\/?([a-z][a-z0-9:-]*)/i.exec(tag)?.[1]?.toLowerCase();
    if (name) {
      if (tag.startsWith('</')) {
        const wasVisible = isVisible();
        let indexOfOpening = stack.length - 1;
        while (indexOfOpening >= 0 && stack[indexOfOpening]!.name !== name) indexOfOpening--;
        if (indexOfOpening !== -1) {
          for (const entry of stack.splice(indexOfOpening)) {
            if (entry.hidden) hiddenDepth--;
          }
        }
        if (wasVisible || isVisible()) visible += ' ';
      } else {
        const attrs = tag.slice(1 + name.length, -1);
        let hidden = false;
        let visibility: 'visible' | 'hidden' = stack.length
          ? stack[stack.length - 1]!.visibility : 'visible';
        let visibilityImportant = false;
        let hasOpenAttribute = false;
        const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
        for (const attr of attrs.matchAll(attrRe)) {
          const key = attr[1]!.toLowerCase();
          const value = attr[2] ?? attr[3] ?? attr[4] ?? '';
          if ((name === 'details' || name === 'dialog') && key === 'open') {
            hasOpenAttribute = true;
          }
          if (key === 'hidden' || (key === 'style' && (
            /(?:^|;)\s*display\s*:\s*none\s*(?:!important)?\s*(?:;|$)/i.test(value) ||
            /(?:^|;)\s*content-visibility\s*:\s*hidden\s*(?:!important)?\s*(?:;|$)/i.test(value) ||
            /(?:^|;)\s*opacity\s*:\s*(?:0+(?:\.0+)?|\.0+)%?\s*(?:!important)?\s*(?:;|$)/i.test(value)
          ))) {
            hidden = true;
          }
          if (key === 'style') {
            for (const declaration of value.matchAll(
              /(?:^|;)\s*visibility\s*:\s*(visible|hidden|collapse)\s*(!important)?\s*(?=;|$)/gi
            )) {
              const important = !!declaration[2];
              if (!visibilityImportant || important) {
                visibility = declaration[1]!.toLowerCase() === 'visible' ? 'visible' : 'hidden';
                visibilityImportant = important;
              }
            }
          }
        }
        const selfClosing = /\/\s*>$/.test(tag) || voidTags.has(name);
        const wasVisible = isVisible();
        if (!selfClosing) {
          const parent = stack[stack.length - 1];
          let contentVisible = parent?.contentVisible ?? true;
          if (name === 'summary' && parent?.name === 'details' &&
              !parent.detailsOpen && !parent.summarySeen) {
            // A closed disclosure displays only its first direct summary.
            parent.summarySeen = true;
            contentVisible = stack.length > 1 ? stack[stack.length - 2]!.contentVisible : true;
          }
          if ((name === 'details' || name === 'dialog') && !hasOpenAttribute) {
            contentVisible = false;
          }
          stack.push({
            name, hidden, visibility, contentVisible,
            detailsOpen: name === 'details' && hasOpenAttribute,
            summarySeen: false,
          });
          if (hidden) hiddenDepth++;
        }
        if ((selfClosing ? wasVisible && visibility === 'visible' : isVisible()) && !hidden) {
          visible += tag;
        } else if (wasVisible) {
          visible += ' ';
        }
      }
    }
    cursor = index + tag.length;
  }
  if (isVisible()) visible += text.slice(cursor);
  return visible;
}

function omitHtmlCodeExamples(text: string): string {
  // Comments, document-head metadata, inert templates, scripts, styles, and
  // code samples are not visible evidence. Exclude unclosed blocks to the end.
  return omitHiddenHtmlSubtrees(text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<(pre|code|script|style|head|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(pre|code|script|style|head|template)\b[^>]*>[\s\S]*$/gi, ' '));
}

function omitHtmlTags(text: string): string {
  // Attribute values (including alt/title/data-*) are metadata, not answer prose.
  // Keep visible anchor labels and Markdown <https://...> autolinks; only
  // remove actual tags while handling quoted '>' inside HTML attributes.
  return text.replace(/<\/?(?!https?:\/\/)[a-z][^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/gi, ' ');
}

function omitMarkdownImageAssets(text: string): string {
  // Image alt labels describe assets, not AI recommendations or source links.
  // This includes one-level bracketed alt text, relative and embedded targets.
  return text.replace(
    /!\[(?:[^\[\]\r\n]|\[[^\[\]\r\n]*\])*\]\(\s*(?:\([^()\s]*\)|[^\s()])+(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?\s*\)/gi,
    ' ',
  ).replace(/!\[(?:[^\[\]\r\n]|\[[^\[\]\r\n]*\])*\](?:\[[^\]\r\n]*\])?/g, ' ');
}

function omitMarkdownLinkTitles(text: string): string {
  // Inline link titles are tooltip metadata, not visible answer prose or cited
  // URLs. Retain the linked label and destination as actual evidence.
  return text.replace(
    /(?<!!)(\[[^\]\r\n]+\]\(\s*(?:<[^<>\s\r\n]+>|(?:\([^()\s]*\)|[^\s()])+))\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^()\r\n]*\))\s*\)/g,
    '$1)',
  );
}

function omitMarkdownLinkDestinations(text: string, keepWebDestinations = false): string {
  // A link destination is not displayed prose. Only actual HTTP(S) targets
  // are source evidence; embedded URLs inside relative or non-web targets are not.
  return text.replace(
    /(?<![!\\])(\[[^\]\r\n]+\])\(\s*(<[^<>\r\n]*>|(?:\([^()\s]*\)|[^\s()])+)?\s*\)/g,
    (full, label: string, destination: string | undefined) => {
      if (!keepWebDestinations) return label;
      if (/^<?https?:\/\//i.test(destination ?? '')) return full;
      // Do not turn a non-web inline link into a shortcut reference link.
      return ` ${label.slice(1, -1)} `;
    },
  );
}

function parseMarkdownReferenceLinks(text: string): { visibleText: string; urls: string[] } {
  // Definitions are not rendered. Only a non-image reference that uses a
  // definition makes its URL evidence of an actual linked source. A destination
  // and its optional title may each start on the next non-blank line.
  const normalizeLabel = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase();
  const definitions = new Map<string, string>();
  const visibleText = text.replace(
    /^[ \t]{0,3}\[([^\]\r\n]+)\]:[ \t]*(?:\r?\n[ \t]*)?(?:<([^<>\r\n]+)>|([^\s\r\n]+))(?:(?:[ \t]+|[ \t]*\r?\n[ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^()\r\n]*\)))?[ \t]*$/gm,
    (_full, label: string, angled: string | undefined, bare: string | undefined) => {
      const key = normalizeLabel(label);
      if (!definitions.has(key)) definitions.set(key, angled ?? bare ?? '');
      return ' ';
    },
  );
  const urls: string[] = [];
  const addReference = (label: string) => {
    const url = definitions.get(normalizeLabel(label));
    if (url && /^https?:\/\//i.test(url)) urls.push(url);
  };
  const explicit = /(?<!!)\[([^\]\r\n]+)\]\[([^\]\r\n]*)\]/g;
  for (const match of visibleText.matchAll(explicit)) {
    addReference(match[2] || match[1]);
  }
  // Shortcut references [label] are links only when a matching definition
  // exists. Ignore labels already consumed by explicit or inline links.
  const withoutExplicit = visibleText.replace(explicit, ' ');
  for (const match of withoutExplicit.matchAll(/(?<!!)\[([^\]\r\n]+)\](?!\s*[\[(])/g)) {
    addReference(match[1]);
  }
  // An explicit reference ID is not visible in rendered Markdown. Preserve
  // only the displayed label once its reference definition is resolved.
  const renderedText = visibleText.replace(explicit, (full, label: string, id: string) =>
    definitions.has(normalizeLabel(id || label)) ? label : full);
  return { visibleText: renderedText, urls };
}

export function decodeHtmlCharacterReferences(text: string): string {
  // Decode only rendered labels and actual HTML anchor href attributes.
  // Encoded URL text elsewhere is not independent source-link evidence.
  const named: Record<string, string> = {
    amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ',
  };
  return text.replace(/&(?:#[xX][0-9a-fA-F]+|#[0-9]+|amp|quot|apos|lt|gt|nbsp);/gi, (raw) => {
    const entity = raw.slice(1, -1).toLowerCase();
    if (!entity.startsWith('#')) return named[entity] ?? raw;
    const hex = entity.startsWith('#x');
    const codePoint = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (!Number.isSafeInteger(codePoint) || codePoint < 32 || codePoint > 0x10ffff ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff)) return raw;
    return codePoint === 160 ? ' ' : String.fromCodePoint(codePoint);
  });
}

function extractHtmlAnchorHrefs(text: string): string[] {
  const urls: string[] = [];
  // Only explicit HTML anchors cite a source. Other tag attributes are
  // metadata, assets or internal data, even if they contain URLs or markup.
  // Scan whole tags first so an anchor inside a quoted attribute is not a link.
  const tagRe = /<\/?(?!https?:\/\/)[a-z][^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>/gi;
  for (const tag of text.matchAll(tagRe)) {
    if (!/^<a\b/i.test(tag[0])) continue;
    const attrs = tag[0].slice(2, -1);
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    for (const attr of attrs.matchAll(attrRe)) {
      if (attr[1].toLowerCase() === 'href') {
        const href = attr[2] ?? attr[3] ?? attr[4];
        if (href) urls.push(decodeHtmlCharacterReferences(href));
        break;
      }
    }
  }
  return urls;
}

export function extractUrls(text: string): string[] {
  // HTML and Markdown image targets are assets, not cited sources. Remove
  // them and non-citation code examples before scanning plain URLs.
  const htmlSource = omitMarkdownLinkTitles(omitMarkdownImageAssets(omitHtmlCodeExamples(omitMarkdownCodeExamples(text))
    .replace(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, ' ')));
  const { visibleText: sourceText, urls: referenceUrls } =
    parseMarkdownReferenceLinks(omitMarkdownLinkDestinations(omitHtmlTags(htmlSource), true));
  // The same URL scanner covers Markdown link targets and plain source URLs.
  // Balanced path punctuation belongs to the URL, but an unmatched closing
  // bracket/parenthesis terminates a surrounding Markdown wrapper.
  const plainRe = /https?:\/\/[^\s\}'"`<>]+/gi;
  const urls = [...extractHtmlAnchorHrefs(htmlSource), ...referenceUrls];
  let m: RegExpExecArray | null;
  while ((m = plainRe.exec(sourceText)) !== null) {
    let parentheses = 0;
    let brackets = 0;
    let end = m[0].length;
    for (let i = 0; i < m[0].length; i++) {
      const char = m[0][i];
      if (char === '(') parentheses++;
      else if (char === '[') brackets++;
      else if (char === ')') {
        if (parentheses === 0) { end = i; break; }
        parentheses--;
      } else if (char === ']') {
        if (brackets === 0) { end = i; break; }
        brackets--;
      }
    }
    urls.push(m[0].slice(0, end));
  }
  return urls;
}

export function visibleAnswerProse(responseText: string): string {
  // Source markers in examples, hidden markup and reference definitions are
  // not citations made by the rendered answer.
  return decodeHtmlCharacterReferences(
    omitMarkdownLinkDestinations(parseMarkdownReferenceLinks(omitMarkdownLinkTitles(omitMarkdownImageAssets(
      omitHtmlTags(omitHtmlCodeExamples(omitMarkdownCodeExamples(responseText)))))).visibleText));
}

export function maskAnswerUrlMentions(text: string, preserveOffsets = false): string {
  // URL paths are source data, not answer prose. Preserve the original length
  // when locating an excerpt so a scored mention maps to its actual position.
  return text.replace(
    /https?:\/\/(?:\([^()\s]*\)|\[[^\[\]\s]*\]|[^\s()\]\}'"\x60<>])+/gi,
    (url) => preserveOffsets ? ' '.repeat(url.length) : ' ',
  );
}


export function extractCitations(
  brand: Brand,
  responseText: string,
): CitationExtraction {
  const urls = extractUrls(responseText);
  // URL hosts and path fragments are link evidence, not answer prose. Consume
  // balanced parentheses inside URLs, but leave an unmatched ')' in place so
  // visible text after a Markdown link target remains scoreable. Hidden HTML
  // and sample code must not inflate brand or competitor answer mentions.
  const answerProse = visibleAnswerProse(responseText);
  const mentionText = maskAnswerUrlMentions(answerProse);
  let brandMentioned = mentionsTermSet(mentionText, {
    domain: brand.domain,
    name: brand.name,
    aliases: brand.aliases,
    excludeTerms: brand.exclude_terms,
  });
  const hosts: string[] = [];
  const seen = new Set<string>();
  // Keep the evidence list bounded without missing later brand links.
  let brandCitedWithLink = false;
  for (const url of urls) {
    const host = normalizeHost(url, true);
    if (!host) continue;
    if (hostMatchesDomain(host, brand.domain)) {
      brandCitedWithLink = true;
    }
    if (hosts.length >= 20 || seen.has(host)) continue;
    seen.add(host);
    hosts.push(host);
  }

  const competitorsMentioned: string[] = [];
  for (const competitor of brand.competitors) {
    if (mentionsTermSet(mentionText, { domain: competitor })) {
      competitorsMentioned.push(competitor);
    }
  }

  return {
    brand_mentioned: brandMentioned ? 1 : 0,
    brand_cited_with_link: brandCitedWithLink ? 1 : 0,
    cited_urls: hosts,
    competitors_mentioned: competitorsMentioned,
  };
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
  console.error('runLive: prompt failed', {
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
  env: OpenAiEnv,
  brand: Brand,
  prompts: Prompt[],
  runId: string,
): Promise<void> {
  // Keep provider calls bounded while writing every response in one final
  // batch. A live refresh always obtains a new response for every prompt.
  const CONCURRENCY = 5;

  if (!env.OPENAI_API_KEY) {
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
          const completion = await chatCompletion(
            requireOpenAiKey(env),
            prompt.text,
          );
          const citations = extractCitations(brand, completion.text);
          const citedUrls = mergeCitationHosts(citations.cited_urls, completion.citations);
          results[idx] = {
            prompt_id: prompt.id,
            raw_response: completion.text,
            brand_mentioned: citations.brand_mentioned,
            brand_cited_with_link:
              citations.brand_cited_with_link === 1 ||
              hasBrandInEngineCitations(brand.domain, completion.citations)
                ? 1
                : 0,
            cited_urls: citedUrls,
            competitors_mentioned: citations.competitors_mentioned,
            engine_citations: completion.citations,
            status: 'ok',
          };
        } catch (err) {
          results[idx] = buildFailedResult(prompt, err, env.OPENAI_API_KEY);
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
    const message = redactProviderError(err, env.OPENAI_API_KEY);
    console.error('runLive: persistEngineRun failed', {
      run_id: runId,
      message,
    });
    // Best-effort: mark the run failed so it's not stuck in
    // 'in_progress' forever. If updateRun also throws (e.g. the
    // subrequest cap was already hit), there's nothing left to do —
    // getLatestCompletedRun anchors on EXISTS(ok rows), not
    // status='completed', so the data we wrote still surfaces.
    await env.db.updateRun(runId, {
      status: 'failed',
      error: message,
      completed_at: Date.now(),
    }).catch(() => {});
  }
}

interface OpenAiBatchStatus {
  id: string;
  status: string;
  output_file_id?: string | null;
  error_file_id?: string | null;
  request_counts?: { total?: number; completed?: number; failed?: number } | null;
}

const BATCH_STATUSES = new Set([
  'validating', 'in_progress', 'finalizing', 'completed',
  'failed', 'expired', 'cancelling', 'cancelled',
]);

// Resource IDs are interpolated as single URL path segments. Reject reserved
// characters and dot segments rather than allowing a malformed ID to alter the URL.
function isBatchResourceId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 &&
    value !== '.' && value !== '..' && !/[^A-Za-z0-9._~-]/.test(value);
}

function isBatchStatusResponse(value: unknown, expectedBatchId: string): value is OpenAiBatchStatus {
  // Prompt IDs can overlap across batches of the same brand. Bind status and
  // result-file references to this exact batch before any download or write.
  if (!isResponseRecord(value) || value.id !== expectedBatchId ||
      typeof value.status !== 'string' || !BATCH_STATUSES.has(value.status)) {
    return false;
  }
  if (value.endpoint !== undefined && value.endpoint !== BATCH_ENDPOINT) return false;
  // The input, output and error files have distinct roles. Never download an
  // aliased result file twice or accept the submitted input as result evidence.
  const fileIds = new Set<string>();
  for (const field of ['input_file_id', 'output_file_id', 'error_file_id']) {
    const id = value[field];
    if (id === undefined || (id === null && field !== 'input_file_id')) continue;
    if (!isBatchResourceId(id) || fileIds.has(id)) return false;
    fileIds.add(id);
  }
  const counts = value.request_counts;
  if (counts == null) return true;
  if (!isResponseRecord(counts)) return false;
  return ['total', 'completed', 'failed'].every((field) => {
    const count = counts[field];
    return count === undefined || (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0);
  });
}

function buildBatchLine(prompt: Prompt): string {
  const body = {
    model: BATCH_MODEL,
    messages: [
      { role: 'system', content: buildSystemPrompt() },
      { role: 'user', content: prompt.text },
    ],
    temperature: 0.3,
    max_tokens: 600,
  };
  return JSON.stringify({
    custom_id: prompt.id,
    method: 'POST',
    url: BATCH_ENDPOINT,
    body,
  });
}

export interface SubmitBatchResult {
  batch_id: string;
  input_file_id: string;
}

async function batchHttpError(response: Response, operation: string, apiKey?: string): Promise<Error> {
  const prefix = `OpenAI ${operation} failed: ${response.status}`;
  try {
    const text = await response.text();
    return new Error(`${prefix} ${redactProviderError(text, apiKey)}`);
  } catch {
    return new Error(`${prefix} (unable to read error response)`);
  }
}

export async function submitBatch(
  env: OpenAiEnv,
  _brand: Brand,
  prompts: Prompt[],
  runId: string,
): Promise<SubmitBatchResult> {
  const jsonl = prompts.map(buildBatchLine).join('\n') + '\n';

  const form = new FormData();
  form.append('purpose', 'batch');
  form.append(
    'file',
    new Blob([jsonl], { type: 'application/jsonl' }),
    `geo-mcp-run-${runId}.jsonl`,
  );

  let fileId: string;
  let batchId: string;
  try {
    const uploadResp = await fetchWithTimeout(`${OPENAI_BASE}/files`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${requireOpenAiKey(env)}` },
      body: form,
    });
    if (!uploadResp.ok) {
      throw await batchHttpError(uploadResp, 'file upload', env.OPENAI_API_KEY);
    }
    const file: unknown = await uploadResp.json().catch(() => {
      throw new Error('OpenAI invalid file upload JSON response');
    });
    if (!isResponseRecord(file) || !isBatchResourceId(file.id)) {
      throw new Error('OpenAI file upload returned no file id or an invalid file id');
    }
    fileId = file.id;

    const createResp = await fetchWithTimeout(`${OPENAI_BASE}/batches`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${requireOpenAiKey(env)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        input_file_id: fileId,
        endpoint: BATCH_ENDPOINT,
        completion_window: '24h',
      }),
    });
    if (!createResp.ok) {
      throw await batchHttpError(createResp, 'batch create', env.OPENAI_API_KEY);
    }
    const batch: unknown = await createResp.json().catch(() => {
      throw new Error('OpenAI invalid batch create JSON response');
    });
    if (!isResponseRecord(batch) || !isBatchResourceId(batch.id)) {
      throw new Error('OpenAI batch create returned no batch id or an invalid batch id');
    }
    if (batch.input_file_id !== fileId || batch.endpoint !== BATCH_ENDPOINT) {
      throw new Error('OpenAI batch create returned a mismatched input file or endpoint');
    }
    batchId = batch.id;
  } catch (error) {
    const message = redactProviderError(error, env.OPENAI_API_KEY);
    try {
      await env.db.updateRun(runId, {
        status: 'failed',
        error: message.slice(0, 500),
        completed_at: Date.now(),
      });
    } catch (persistError) {
      console.error('submitBatch: failed to mark rejected batch submission terminal', {
        run_id: runId,
        message: redactProviderError(persistError, env.OPENAI_API_KEY),
      });
    }
    throw new Error(message);
  }

  await env.db.updateRun(runId, { batch_id: batchId, status: 'in_progress' });

  return { batch_id: batchId, input_file_id: fileId };
}

export interface CollectBatchResult {
  ready: boolean;
  status: string;
  completed?: number;
  failed?: number;
}

interface BatchOutputLine {
  custom_id: string;
  response?: {
    status_code?: number;
    body?: {
      choices?: Array<{ finish_reason?: string | null; message?: { content?: string } }>;
      error?: { message?: string };
    };
  };
  error?: { message?: string };
}

function parseBatchOutputLines(
  body: string,
  source: 'output' | 'error',
): BatchOutputLine[] {
  const output: BatchOutputLine[] = [];
  for (const rawLine of body.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(
        `OpenAI batch integrity error: invalid JSON ${source} file line`,
      );
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof (parsed as { custom_id?: unknown }).custom_id !== 'string' ||
      (parsed as { custom_id: string }).custom_id.length === 0
    ) {
      throw new Error(
        `OpenAI batch integrity error: ${source} file line missing custom_id`,
      );
    }
    output.push(parsed as BatchOutputLine);
  }
  return output;
}

async function downloadBatchFile(
  env: OpenAiEnv,
  fileId: string,
  source: 'output' | 'error',
): Promise<string> {
  const response = await fetchWithTimeout(`${OPENAI_BASE}/files/${fileId}/content`, {
    headers: { Authorization: `Bearer ${requireOpenAiKey(env)}` },
  }).catch((error: unknown) => {
    throw new Error(redactProviderError(error, env.OPENAI_API_KEY));
  });
  if (!response.ok) {
    throw await batchHttpError(response, `batch ${source} file`, env.OPENAI_API_KEY);
  }
  return response.text().catch(() => {
    // An interrupted download is retryable, unlike a complete but malformed file.
    throw new Error(`OpenAI batch ${source} file: unable to read response`);
  });
}

// Custom IDs from provider files are untrusted diagnostic input. Redact before
// truncating, and retain the integrity prefix used to classify terminal errors.
function batchIntegrityError(message: string, apiKey?: string): Error {
  return new Error(truncateError(`OpenAI batch integrity error: ${redactProviderError(message, apiKey)}`));
}

function assertUniqueBatchCustomIds(
  outputLines: BatchOutputLine[],
  errorLines: BatchOutputLine[],
  apiKey?: string,
): void {
  const outputIds = new Set<string>();
  for (const line of outputLines) {
    if (outputIds.has(line.custom_id)) {
      throw batchIntegrityError(
        `duplicate custom_id ${line.custom_id} in output file`, apiKey,
      );
    }
    outputIds.add(line.custom_id);
  }
  const errorIds = new Set<string>();
  for (const line of errorLines) {
    if (errorIds.has(line.custom_id)) {
      throw batchIntegrityError(
        `duplicate custom_id ${line.custom_id} in error file`, apiKey,
      );
    }
    if (outputIds.has(line.custom_id)) {
      throw batchIntegrityError(
        `custom_id ${line.custom_id} appears in both output and error files`, apiKey,
      );
    }
    errorIds.add(line.custom_id);
  }
}

function batchErrorMessage(line: BatchOutputLine, apiKey?: string): string {
  const message =
    line.error?.message ?? line.response?.body?.error?.message;
  if (typeof message === 'string' && message.length > 0) {
    return truncateError(redactProviderError(message, apiKey));
  }
  if (typeof line.response?.status_code === 'number') {
    return `OpenAI batch request failed with status ${line.response.status_code}`;
  }
  return 'no content in batch response';
}

function readBatchOutput(line: BatchOutputLine, apiKey?: string): { content: string } | { error: string } {
  const invalid = { error: 'OpenAI invalid batch output response shape' };
  const response: unknown = line.response;
  if (line.error != null) return { error: batchErrorMessage(line, apiKey) };
  if (!isResponseRecord(response)) return invalid;
  const status = response.status_code;
  // Older stored result files may omit status_code, but an explicitly supplied
  // status must be an HTTP status integer, not a coerced string or object.
  if (status !== undefined) {
    if (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599) return invalid;
    if (status < 200 || status >= 300) return { error: batchErrorMessage(line, apiKey) };
  }
  const body = response.body;
  if (!isResponseRecord(body)) return invalid;
  if (body.error != null) return { error: batchErrorMessage(line, apiKey) };
  if (!Array.isArray(body.choices)) return invalid;
  const choice: unknown = body.choices[0];
  if (!isResponseRecord(choice)) return invalid;
  const finishReason = choice.finish_reason;
  if (finishReason != null && typeof finishReason !== 'string') return invalid;
  if (finishReason !== 'stop') {
    return { error: truncateError(`OpenAI batch response incomplete: ${redactProviderError(finishReason ?? 'missing finish_reason', apiKey)}`) };
  }
  if (!isResponseRecord(choice.message)) return invalid;
  const content = choice.message.content;
  if (typeof content !== 'string' || content.trim().length === 0) {
    return { error: 'OpenAI batch response missing non-empty content' };
  }
  return { content };
}

export async function collectBatch(
  env: OpenAiEnv,
  run: Run,
  brand: Brand,
): Promise<CollectBatchResult> {
  if (!run.batch_id) {
    throw new Error(`run ${run.id} has no batch_id`);
  }
  if (!isBatchResourceId(run.batch_id)) {
    throw new Error('OpenAI invalid stored batch id');
  }
  const statusResp = await fetchWithTimeout(`${OPENAI_BASE}/batches/${run.batch_id}`, {
    headers: { Authorization: `Bearer ${requireOpenAiKey(env)}` },
  }).catch((error: unknown) => {
    throw new Error(redactProviderError(error, env.OPENAI_API_KEY));
  });
  if (!statusResp.ok) {
    throw await batchHttpError(statusResp, 'batch status', env.OPENAI_API_KEY);
  }
  // An invalid status payload is retryable, not proof of either a terminal
  // batch or a pending one. Never echo the provider's raw response in errors.
  const batch: unknown = await statusResp.json().catch(() => {
    throw new Error('OpenAI invalid batch status JSON response');
  });
  if (!isBatchStatusResponse(batch, run.batch_id)) {
    throw new Error('OpenAI invalid batch status response shape');
  }

  // OpenAI can terminate a Batch without ever entering "completed".
  // Expired/cancelled batches may still expose useful partial result files.
  const terminalFailure = batch.status === 'failed'
    || batch.status === 'expired'
    || batch.status === 'cancelled';
  if (batch.status !== 'completed' && !terminalFailure) {
    await env.db.updateRun(run.id, { status: 'in_progress' });
    return { ready: false, status: batch.status };
  }
  if (batch.status === 'completed') {
    // Reject contradictory status metadata before downloading result files.
    const counts = batch.request_counts;
    let discrepancy: string | null = null;
    if (counts?.total !== undefined && counts.total !== run.prompts_total) {
      discrepancy = `provider request_counts.total is ${counts.total} for ${run.prompts_total} submitted prompts`;
    } else if (counts?.completed !== undefined && counts.completed > run.prompts_total) {
      discrepancy = `provider request_counts.completed is ${counts.completed} for ${run.prompts_total} submitted prompts`;
    } else if (counts?.failed !== undefined && counts.failed > run.prompts_total) {
      discrepancy = `provider request_counts.failed is ${counts.failed} for ${run.prompts_total} submitted prompts`;
    } else if (
      counts?.completed !== undefined && counts.failed !== undefined &&
      counts.completed + counts.failed !== run.prompts_total
    ) {
      discrepancy = `provider request_counts completed+failed is ${counts.completed + counts.failed} for ${run.prompts_total} submitted prompts`;
    }
    if (discrepancy) {
      const error = batchIntegrityError(discrepancy, env.OPENAI_API_KEY);
      await env.db.updateRun(run.id, {
        status: 'failed', error: error.message, completed_at: Date.now(),
      });
      throw error;
    }
  }
  if (terminalFailure && batch.request_counts) {
    // Partial terminal results may omit requests, but their counters cannot
    // exceed the submitted population or the provider's own declared total.
    // Check before downloading or scoring; an omitted total is not zero.
    const { total, completed = 0, failed = 0 } = batch.request_counts;
    if ((total !== undefined && total > run.prompts_total) || completed > run.prompts_total ||
        failed > run.prompts_total || completed > run.prompts_total - failed) {
      const error = batchIntegrityError(
        'terminal batch request_counts exceed submitted prompt count', env.OPENAI_API_KEY,
      );
      await env.db.updateRun(run.id, {
        status: 'failed', error: error.message, completed_at: Date.now(),
      });
      throw error;
    }
    if (total !== undefined && completed > total - failed) {
      const error = batchIntegrityError(
        'terminal batch request_counts exceed declared total', env.OPENAI_API_KEY,
      );
      await env.db.updateRun(run.id, {
        status: 'failed', error: error.message, completed_at: Date.now(),
      });
      throw error;
    }
  }
  if (!batch.output_file_id && !batch.error_file_id) {
    const error = batch.status === 'completed'
      ? 'batch completed without output_file_id or error_file_id'
      : 'OpenAI batch ' + batch.status + ' without output or error files';
    await env.db.updateRun(run.id, {
      status: 'failed',
      error,
      completed_at: Date.now(),
    });
    if (terminalFailure) {
      return { ready: true, status: batch.status, completed: 0, failed: run.prompts_total };
    }
    throw new Error(error);
  }

  let outputLines: BatchOutputLine[];
  let errorLines: BatchOutputLine[];
  try {
    outputLines = batch.output_file_id
      ? parseBatchOutputLines(
        await downloadBatchFile(env, batch.output_file_id, 'output'),
        'output',
      )
      : [];
    errorLines = batch.error_file_id
      ? parseBatchOutputLines(
        await downloadBatchFile(env, batch.error_file_id, 'error'),
        'error',
      )
      : [];
    assertUniqueBatchCustomIds(outputLines, errorLines, env.OPENAI_API_KEY);
    // Failed terminal batches may return fewer results, but can never return
    // more unique requests than were submitted. Reject before storing evidence.
    const rowCount = outputLines.length + errorLines.length;
    if (batch.status === 'completed' && rowCount !== run.prompts_total) {
      throw batchIntegrityError(
        `completed batch returned ${rowCount} result row(s) for ${run.prompts_total} submitted prompts`,
        env.OPENAI_API_KEY,
      );
    }
    if (terminalFailure && rowCount > run.prompts_total) {
      throw batchIntegrityError(
        `${batch.status} batch returned ${rowCount} result row(s) for ${run.prompts_total} submitted prompts`,
        env.OPENAI_API_KEY,
      );
    }
    const declaredTotal = batch.request_counts?.total;
    if (terminalFailure && declaredTotal !== undefined && rowCount > declaredTotal) {
      throw batchIntegrityError(
        `${batch.status} batch returned ${rowCount} result row(s), exceeding provider-declared total ${declaredTotal}`,
        env.OPENAI_API_KEY,
      );
    }
  } catch (error) {
    // Corrupt provider output is permanent; a failed download may be transient.
    // Do not close the run for transport failures that a later poll can retry.
    if (error instanceof Error && error.message.startsWith('OpenAI batch integrity error:')) {
      await env.db.updateRun(run.id, {
        status: 'failed',
        error: truncateError(error.message),
        completed_at: Date.now(),
      });
    }
    throw error;
  }

  const promptIds = [
    ...outputLines.map((line) => line.custom_id),
    ...errorLines.map((line) => line.custom_id),
  ];
  const prompts = await env.db.getPromptsByIds(promptIds);
  const promptById = new Map(prompts.map((prompt) => [prompt.id, prompt]));
  const unresolved = promptIds.filter((id) => {
    const prompt = promptById.get(id);
    return !prompt || prompt.brand_id !== brand.id;
  });
  if (unresolved.length > 0) {
    const error = batchIntegrityError(
      `batch custom_id(s) do not match stored prompts for brand ${brand.id}: ${unresolved.join(', ')}`,
      env.OPENAI_API_KEY,
    );
    await env.db.updateRun(run.id, {
      status: 'failed',
      error: error.message,
      completed_at: Date.now(),
    });
    throw error;
  }

  const results: EnginePromptResult[] = [];
  for (const parsed of outputLines) {
    const prompt = promptById.get(parsed.custom_id);
    if (!prompt) {
      throw batchIntegrityError(
        `unresolved custom_id ${parsed.custom_id}`, env.OPENAI_API_KEY,
      );
    }
    // A provider file can contain malformed, partial or failed answers.
    // Never score or cache these as successful visibility evidence.
    const output = readBatchOutput(parsed, env.OPENAI_API_KEY);
    if ('error' in output) {
      results.push({
        prompt_id: prompt.id,
        raw_response: '',
        brand_mentioned: 0,
        brand_cited_with_link: 0,
        cited_urls: [],
        competitors_mentioned: [],
        status: 'failed',
        error_message: output.error,
      });
      continue;
    }
    const content = output.content;
    const hash = await hashPrompt(prompt.text, ENGINE, BATCH_MODEL);
    const citations = extractCitations(brand, content);
    results.push({
      prompt_id: prompt.id,
      raw_response: content,
      brand_mentioned: citations.brand_mentioned,
      brand_cited_with_link: citations.brand_cited_with_link,
      cited_urls: citations.cited_urls,
      competitors_mentioned: citations.competitors_mentioned,
      status: 'ok',
      cache_to_put: { prompt_hash: hash, raw_response: content },
    });
  }
  for (const parsed of errorLines) {
    const prompt = promptById.get(parsed.custom_id);
    if (!prompt) {
      throw batchIntegrityError(
        `unresolved custom_id ${parsed.custom_id}`, env.OPENAI_API_KEY,
      );
    }
    results.push({
      prompt_id: prompt.id,
      raw_response: '',
      brand_mentioned: 0,
      brand_cited_with_link: 0,
      cited_urls: [],
      competitors_mentioned: [],
      status: 'failed',
      error_message: batchErrorMessage(parsed, env.OPENAI_API_KEY),
    });
  }

  await env.db.persistEngineRun(
    run.id,
    ENGINE,
    BATCH_MODEL,
    BATCH_CACHE_TTL_SECONDS,
    results,
    { replaceExisting: true },
  );
  const completed = results.filter((result) => result.status === 'ok').length;
  const explicitFailures = results.filter((result) => result.status === 'failed').length;
  // A terminally unsuccessful batch cannot produce the remaining prompt rows.
  const failed = terminalFailure
    ? Math.max(explicitFailures, run.prompts_total - completed)
    : explicitFailures;
  if (terminalFailure) {
    // persistEngineRun stores available partial responses and closes the run.
    // Preserve those responses but expose the provider's terminal failure.
    await env.db.updateRun(run.id, {
      status: 'failed',
      error: 'OpenAI batch ' + batch.status + '; ' + results.length + '/' + run.prompts_total + ' prompt results available',
      completed_at: Date.now(),
    });
  }
  return { ready: true, status: batch.status, completed, failed };
}
