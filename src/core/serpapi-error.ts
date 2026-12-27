import { redactProviderError } from './provider-error.js';

// SerpAPI uses an API key in its request URL. Network errors and upstream
// bodies can echo that URL, so never persist or log those errors verbatim.
export function redactSerpApiError(error: unknown, apiKey?: string): string {
  // Also cover an unknown key in query strings, URL-encoded query strings (%3F/%26), or JSON bodies.
  return redactProviderError(error, apiKey)
    .replace(/((?:^|[^a-z0-9_]|%[0-9a-f]{2})api_key(?:=|%3d))(?:(?!%26)[^\s&;"'<>])+/gi, '$1[REDACTED]')
    .replace(/("api_key"\s*:\s*")([^"]*)(")/gi, '$1[REDACTED]$3');
}
