import {
  ALL_ENGINES,
  isEngineName,
  uniqueEngineNames,
  type EngineName,
} from './engines.js';

export function hasRequiredIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

// Reject malformed snapshots before a request can touch a pending run.
export function hasValidDispatchPromptIds(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  const seen = new Set<string>();
  for (const id of value) {
    if (!hasRequiredIdentifier(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

// Only omission selects the default asynchronous behavior. Reject malformed
// explicit values rather than starting a billable scan in the wrong mode.
export function parseAdminRunWaitForCompletion(value: unknown): boolean | null {
  if (value === undefined) return false;
  return typeof value === 'boolean' ? value : null;
}

export function selectAdminDispatchEngine(
  requested: unknown,
): { engineName: EngineName; error?: never } | { engineName?: never; error: string } {
  if (typeof requested !== 'string' || !isEngineName(requested)) {
    // Never coerce or echo untrusted engine values in responses or logs.
    return { error: `Unknown engine. Allowed: ${ALL_ENGINES.join(', ')}` };
  }
  return { engineName: requested };
}

export function selectAdminRunEngines(
  requested: unknown,
  available: readonly EngineName[],
): { engineNames: EngineName[]; error?: never } | { engineNames?: never; error: string } {
  // Only omission opts into running every configured (potentially paid) engine.
  if (requested === undefined) {
    return { engineNames: [...available] };
  }
  if (!Array.isArray(requested)) {
    return { error: 'engines must be an array of engine names' };
  }
  if (requested.length === 0) {
    return { error: 'engines must contain at least one engine; omit engines to run all configured' };
  }
  if (requested.some((engine) => typeof engine !== 'string')) {
    return { error: `Unknown engines: entries must be strings. Allowed: ${ALL_ENGINES.join(', ')}` };
  }
  if (requested.some((engine) => !isEngineName(engine))) {
    return { error: `Unknown engines. Allowed: ${ALL_ENGINES.join(', ')}` };
  }
  const engineNames = uniqueEngineNames(requested as EngineName[]);
  const unconfigured = engineNames.filter((engine) => !available.includes(engine));
  if (unconfigured.length > 0) {
    return { error: `Requested engines not configured: ${unconfigured.join(', ')}. Available: ${available.join(', ') || 'none'}` };
  }
  return { engineNames };
}
