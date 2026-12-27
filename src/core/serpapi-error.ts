import { redactProviderError } from './provider-error.js';

// SerpAPI uses an API key in its request URL. Network errors and upstream
// bodies can echo that URL, so never persist or log those errors verbatim.
export function redactSerpApiError(error: unknown, apiKey?: string): string {
  // Also cover an unknown key in query strings, URL-encoded query strings, or JSON bodies.
  return redactProviderError(error, apiKey)
    .replace(/(\bapi_key(?:=|%3d))(?:(?!%26)[^\s&;"'<>])+/gi, '$1[REDACTED]')
    .replace(/("api_key"\s*:\s*")([^"]*)(")/gi, '$1[REDACTED]$3');
}
