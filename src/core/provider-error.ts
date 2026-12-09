// Provider error bodies and transport failures can echo request credentials.
// Keep diagnostics useful without exposing the configured key or URL-encoded forms.
export function redactProviderError(error: unknown, apiKey?: string): string {
  try {
    let message = error instanceof Error ? error.message : String(error);
    if (typeof message !== 'string') return 'Provider error details unavailable';
    if (!apiKey) return message;

    const formEncoded = new URLSearchParams({ key: apiKey }).toString().slice('key='.length);
    for (const value of new Set([apiKey, encodeURIComponent(apiKey), formEncoded])) {
      if (value) message = message.split(value).join('[REDACTED]');
    }
    return message;
  } catch {
    // Error accessors and coercion can themselves throw. Never let a diagnostic
    // failure replace the original failure or reveal an unredacted exception.
    return 'Provider error details unavailable';
  }
}
