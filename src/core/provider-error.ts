function escapePattern(value: string): string {
  return value.replace(/[.*+?^\$\{\}()|[\]\\]/g, '\\$&');
}

function encodedKeyPattern(value: string): string {
  // Percent escapes are case-insensitive, but the key itself is not.
  return escapePattern(value).replace(/%[0-9A-F]{2}/g, (escape) =>
    escape.replace(/[A-F]/g, (hex) => '[' + hex + hex.toLowerCase() + ']'),
  );
}

function urlKeyPattern(value: string): string {
  return Array.from(value, (character) => {
    const encoded = encodeURIComponent(character);
    // URL encoders may also escape otherwise literal ASCII characters.
    // Match each UTF-8 percent spelling independently, including mixed forms.
    const percent = encoded === character
      ? '%' + character.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()
      : encoded;
    const escaped = encodedKeyPattern(percent);
    if (encoded === character) return `(?:${escaped}|${escapePattern(character)})`;
    // URI components can retain reserved delimiters while escaping others.
    // Do not require every delimiter in an echoed credential to be encoded.
    if (":/?#[]@!$&'()*+,;=".includes(character)) {
      return `(?:${escaped}|${escapePattern(character)})`;
    }
    // application/x-www-form-urlencoded also represents a space as '+'.
    if (character === ' ') return `(?:${escaped}|\\+)`;
    return escaped;
  }).join('');
}

function jsonKeyPattern(value: string): string {
  return Array.from(value, (character) => {
    const literal = JSON.stringify(character).slice(1, -1);
    // JSON can escape any UTF-16 code unit, including both halves of a
    // surrogate pair. Only hex digits, not literal key characters, ignore case.
    const unicode = character.split('').map((unit) =>
      '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0'),
    ).join('');
    const escaped = escapePattern(unicode).replace(/[a-f]/g, (hex) =>
      '[' + hex + hex.toUpperCase() + ']',
    );
    const alternatives = [escaped];
    if (literal !== unicode) alternatives.push(escapePattern(literal));
    if (character === '/') alternatives.unshift(escapePattern('\\/'));
    return alternatives.length === 1 ? escaped : `(?:${alternatives.join('|')})`;
  }).join('');
}

// Provider error bodies and transport failures can echo request credentials.
// Keep diagnostics useful without exposing the configured key or its encoded forms.
export function redactProviderError(error: unknown, apiKey?: string): string {
  try {
    let message = error instanceof Error ? error.message : String(error);
    if (typeof message !== 'string') return 'Provider error details unavailable';
    if (!apiKey) return message;

    // Try URL encodings before the JSON pattern, which also matches literal
    // characters, and the raw spelling last. Replace in one pass so markers
    // are not processed again.
    const patterns = [urlKeyPattern(apiKey), jsonKeyPattern(apiKey), escapePattern(apiKey)];
    return message.replace(new RegExp(patterns.join('|'), 'g'), '[REDACTED]');
  } catch {
    // Error accessors and coercion can themselves throw. Never let a diagnostic
    // failure replace the original failure or reveal an unredacted exception.
    return 'Provider error details unavailable';
  }
}
