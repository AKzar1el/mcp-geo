import { redactProviderError } from './provider-error.js';

// SerpAPI uses an API key in its request URL. Network errors and upstream
// bodies can echo that URL, so never persist or log those errors verbatim.
// A diagnostic may percent-encode some or all of the parameter name.
const apiKeyName = '(?:a|%61|%41)(?:p|%70|%50)(?:i|%69|%49)(?:_|%5f)(?:k|%6b|%4b)(?:e|%65|%45)(?:y|%79|%59)';
const parameterStart = '(?:^|[^a-z0-9_]|%[0-9a-f]{2})';
const rawQueryKey = new RegExp(`(${parameterStart}${apiKeyName}=)[^\\s&;"'<>]+`, 'gi');
// For an encoded nested URL, %26 separates query parameters. For a raw URL,
// it is part of the value instead, so redact it with the rest of the value.
const encodedQueryKey = new RegExp(`(${parameterStart}${apiKeyName}%3d)(?:(?!%26)[^\\s&;"'<>])+`, 'gi');
const jsonKey = /("api_key"\s*:\s*")(?:\\[\s\S]|[^"\\])*(")/gi;

export function redactSerpApiError(error: unknown, apiKey?: string): string {
  // Also cover an unknown key in raw or encoded query strings and JSON.
  return redactProviderError(error, apiKey)
    .replace(rawQueryKey, '$1[REDACTED]')
    .replace(encodedQueryKey, '$1[REDACTED]')
    .replace(jsonKey, '$1[REDACTED]$2');
}
