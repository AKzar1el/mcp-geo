function escapePattern(value: string): string {
  return value.replace(/[.*+?^\$\{\}()|[\]\\]/g, '\\$&');
}

function encodedKeyPattern(value: string): string {
  // Percent escapes are case-insensitive, but the key itself is not.
  return escapePattern(value).replace(/%[0-9A-F]{2}/g, (escape) =>
    escape.replace(/[A-F]/g, (hex) => '[' + hex + hex.toLowerCase() + ']'),
  );
}

// Provider error bodies and transport failures can echo request credentials.
// Keep diagnostics useful without exposing the configured key or its encoded forms.
export function redactProviderError(error: unknown, apiKey?: string): string {
  try {
    let message = error instanceof Error ? error.message : String(error);
    if (typeof message !== 'string') return 'Provider error details unavailable';
    if (!apiKey) return message;

    const formEncoded = new URLSearchParams({ key: apiKey }).toString().slice('key='.length);
    const jsonEncoded = JSON.stringify(apiKey).slice(1, -1);
    // Match longer encodings first so a raw key cannot partially mask its
    // encoded form; replace in one pass so markers are not processed again.
    const patterns = [
      { length: apiKey.length, pattern: escapePattern(apiKey) },
      // JSON permits either literal or escaped slashes inside strings.
      {
        length: jsonEncoded.replace(/\//g, '\\/').length,
        pattern: escapePattern(jsonEncoded).replace(/\//g, '(?:\\\\)?/'),
      },
      ...[encodeURIComponent(apiKey), formEncoded].map((value) => ({
        length: value.length, pattern: encodedKeyPattern(value),
      })),
    ].sort((a, b) => b.length - a.length);
    return message.replace(new RegExp(patterns.map(({ pattern }) => pattern).join('|'), 'g'), '[REDACTED]');
  } catch {
    // Error accessors and coercion can themselves throw. Never let a diagnostic
    // failure replace the original failure or reveal an unredacted exception.
    return 'Provider error details unavailable';
  }
}
