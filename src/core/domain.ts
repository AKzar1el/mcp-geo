// Canonical host form used for stored brand and competitor domains. It
// matches citation host comparison: lowercase, without scheme, port, path,
// query, fragment, or a leading www.

export class DomainInputError extends Error {}

const DOMAIN_HOST_CHARACTERS = /^[\p{L}\p{M}\p{N}.\-\u3002\uFF0E\uFF61]+$/u;

// Native citation metadata must contain an explicit, unambiguous web URL.
// WHATWG URL would otherwise repair missing/extra slashes, backslashes,
// whitespace, invisible host characters and empty ports. Percent-encoded
// DNS characters remain valid if their decoded spelling is domain-shaped.
export function hasExplicitWebUrlAuthority(raw: string): boolean {
  const authority = /^https?:\/\/([^/?#\\@:]+)(?::(\d+))?(?:[/?#]|$)/i.exec(raw);
  if (!authority || /[\s\\\u0000-\u001f\u007f]/u.test(raw)) return false;
  try {
    const host = decodeURIComponent(authority[1]);
    if (!DOMAIN_HOST_CHARACTERS.test(host)) return false;
    const port = authority[2];
    return normalizeDomainInput(port === undefined ? host : `${host}:${port}`) !== null;
  } catch {
    return false;
  }
}

// Bound untrusted diagnostic text before sanitizing it. Replace control,
// formatting, and line-separator characters, plus the diagnostic's quote
// delimiter and backslashes, so the preview stays on one readable line.
function domainInputPreview(raw: string): string {
  // A rejected URL-like value may carry userinfo, access tokens or query/path
  // data. Redact the entire value before truncation, including delimiters
  // outside the preview and compatibility-equivalent Unicode punctuation.
  // Bare-domain diagnostic previews remain useful; this is not a general
  // detector for secrets embedded in arbitrary domain-like text.
  if (/[@:\/\\?#%=&;]/u.test(raw.normalize('NFKC'))) return '[redacted]';
  const limit = 80;
  const preview = raw.slice(0, limit).replace(/[\p{C}\p{Zl}\p{Zp}'\\]/gu, '?');
  return raw.length > limit ? `${preview}...` : preview;
}

// 'https://www.Acme.com/pricing?x=1' -> 'acme.com'. Returns null when the
// input doesn't reduce to something domain-shaped.
export function normalizeDomainInput(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//.exec(s)?.[0];
  if (scheme) {
    // Brand citations and scans are web-only; do not reinterpret FTP,
    // file or custom-protocol URLs as unrelated HTTP brand domains.
    if (scheme !== 'http://' && scheme !== 'https://') return null;
    s = s.slice(scheme.length);
  }
  s = s.split('/')[0] ?? s; // path
  s = s.split('?')[0] ?? s; // query without a path
  s = s.split('#')[0] ?? s; // fragment without a path
  const port = /:(\d+)$/.exec(s);
  if (port) {
    // Validate the URL port before discarding it from the stored host.
    if (Number(port[1]) > 65_535) return null;
    s = s.slice(0, port.index);
  }
  // WHATWG URL applies IDNA normalization consistently in Node and Workers.
  // Check the original host first: URL parsing also accepts encoded or
  // authority-like syntax that should never be treated as a domain input.
  // IDNA also treats the ideographic, fullwidth, and halfwidth full stop as dots.
  if (!DOMAIN_HOST_CHARACTERS.test(s)) return null;
  try {
    s = new URL(`http://${s}`).hostname;
  } catch {
    return null;
  }
  // A single DNS root dot is a valid fully qualified spelling of the host.
  if (s.endsWith('.')) s = s.slice(0, -1);
  // WHATWG URL also canonicalizes hex/octal IPv4 spellings. These are hosts,
  // not brand domains, and would waste paid visibility scans.
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(s)) return null;
  // Validate the full DNS name before removing its www alias; the alias
  // itself must fit the DNS wire limit after IDNA conversion.
  if (s.length === 0 || s.length > 253) return null;
  // Remove www after IDNA folds Unicode compatibility equivalents of its letters.
  if (s.startsWith('www.')) s = s.slice(4);
  // The whole hostname may fit while an individual ASCII/IDNA DNS label
  // exceeds the 63-octet wire limit. Validate after URL's IDNA conversion.
  if (s.split('.').some((label) => label.length > 63)) return null;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(s)) {
    return null;
  }
  return s;
}

export function normalizeRequiredDomain(raw: string): string {
  const domain = normalizeDomainInput(raw);
  if (!domain) {
    throw new DomainInputError(
      `'${domainInputPreview(raw)}' does not look like a domain. Pass a bare domain like 'acme.com' (no scheme or path needed).`,
    );
  }
  return domain;
}

export function normalizeCompetitorDomains(
  rawCompetitors: string[],
  primaryDomain: string,
): string[] {
  const competitors: string[] = [];
  for (const raw of rawCompetitors) {
    const domain = normalizeDomainInput(raw);
    if (!domain) {
      throw new DomainInputError(
        `Competitor '${domainInputPreview(raw)}' does not look like a domain. Pass bare domains like 'asana.com'.`,
      );
    }
    if (domain !== primaryDomain && !competitors.includes(domain)) {
      competitors.push(domain);
    }
  }
  return competitors;
}
