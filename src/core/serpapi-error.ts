import { redactProviderError } from './provider-error.js';

// SerpAPI uses an API key in its request URL. Network errors and upstream
// bodies can echo that URL, so never persist or log those errors verbatim.
export function redactSerpApiError(error: unknown, apiKey?: string): string {
  // Also cover an unknown key in an upstream error body.
  return redactProviderError(error, apiKey).replace(/(\bapi_key=)[^\s&;"'<>]+/gi, '$1[REDACTED]');
}
