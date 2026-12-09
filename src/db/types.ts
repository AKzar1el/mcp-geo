// Runtime-agnostic database contract shared by the Cloudflare Worker
// (D1, src/db/d1.ts) and the local stdio CLI (node:sqlite,
// src/db/sqlite.ts). All timestamps are unix-ms (Date.now()). JSON
// columns are parsed at the boundary so callers never deal with raw
// TEXT. This file must stay free of Workers and Node-specific imports.

export interface Brand {
  id: string;
  user_id: string;
  domain: string;
  name: string;
  category: string | null;
  competitors: string[];
  // Extra terms that always count as a brand mention (word-boundary
  // matched), e.g. product names or common abbreviations.
  aliases: string[];
  // Terms suppressed from the bare-word match on the brand name and
  // domain root — for homograph brands ("Monday" the brand vs "monday"
  // the weekday). The full domain and aliases still match.
  exclude_terms: string[];
  refresh_frequency: string;
  created_at: number;
  updated_at: number;
  // NULL for unchanged brands and for pre-migration changes, which are unknown.
  // Set only on name/domain/aliases/exclusion edits, never cadence edits.
  identity_changed_at?: number | null;
  category_prompt_review_pending?: boolean;
}

export interface Prompt {
  id: string;
  brand_id: string;
  text: string;
  intent_stage: string | null;
  shape: string | null;
  active: number;
  created_at: number;
}

export interface Run {
  id: string;
  brand_id: string;
  engine: string;
  mode: 'live' | 'batch';
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  batch_id: string | null;
  prompts_total: number;
  prompts_completed: number;
  cost_eur_estimate: number | null;
  error: string | null;
  started_at: number;
  completed_at: number | null;
}

// Long enough for normal live dispatch to finish, bounded so a canceled
// Worker invocation cannot block future refreshes indefinitely.
export const LIVE_RUN_STALE_AFTER_MS = 15 * 60 * 1000;

export interface LiveRunReservation {
  run: Run;
  started: boolean;
}

export type ResponseStatus = 'ok' | 'failed' | 'skipped';

export interface PromptResponse {
  id: string;
  run_id: string;
  prompt_id: string;
  prompt_text: string;
  engine: string;
  raw_response: string;
  brand_mentioned: number;
  brand_cited_with_link: number;
  cited_urls: string[];
  competitors_mentioned: string[];
  engine_citations: string[];
  status: ResponseStatus;
  error_message: string | null;
  captured_at: number;
}

export interface CachedResponse {
  prompt_hash: string;
  engine: string;
  model: string;
  raw_response: string;
  captured_at: number;
  expires_at: number;
}

export interface InsertPromptResponseInput {
  run_id: string;
  prompt_id: string;
  engine: string;
  raw_response: string;
  brand_mentioned: number;
  brand_cited_with_link: number;
  cited_urls: string[];
  competitors_mentioned: string[];
  engine_citations?: string[];
  status: ResponseStatus;
  error_message?: string | null;
}

// Per-prompt result produced by an engine's runLive. Collected into an
// array and flushed in a single batched write at the end of the run —
// see Db.persistEngineRun.
export interface EnginePromptResult {
  prompt_id: string;
  raw_response: string;
  brand_mentioned: number;
  brand_cited_with_link: number;
  cited_urls: string[];
  competitors_mentioned: string[];
  engine_citations?: string[];
  status: ResponseStatus;
  error_message?: string | null;
  cache_to_put?: { prompt_hash: string; raw_response: string };
}

export interface PersistEngineRunOptions {
  replaceExisting?: boolean;
}

export interface NewPromptInput {
  text: string;
  intent_stage: string | null;
  shape: string | null;
}

export type InitialPromptInput = NewPromptInput & { id?: string };

// Input for Db.createBrand. competitors/aliases/exclude_terms are
// serialized to their *_json columns at the adapter boundary, like
// everywhere else.
export interface CreateBrandInput {
  id: string;
  user_id: string;
  domain: string;
  name: string;
  category: string | null;
  competitors: string[];
  aliases: string[];
  exclude_terms: string[];
  refresh_frequency: string;
}

// Mutable brand metadata. Brand ids, ownership and historical runs/prompts
// are intentionally immutable; updating these fields changes only how future
// scans identify and compare the tracked brand.
export interface UpdateBrandFields {
  domain: string;
  name: string;
  category: string | null;
  competitors: string[];
  aliases: string[];
  exclude_terms: string[];
  refresh_frequency: string;
  // Internal update signal, not user input or a directly stored field.
  identity_changed?: boolean;
  category_changed?: boolean;
}

// Row shape behind the list_brands tool: every brand plus how many
// prompts are currently active for it.
export interface BrandSummary extends Brand {
  active_prompts: number;
}

export type UpdateRunFields = Partial<
  Pick<
    Run,
    | 'status'
    | 'batch_id'
    | 'prompts_completed'
    | 'cost_eur_estimate'
    | 'error'
    | 'completed_at'
  >
>;

// Row shape behind the get_visibility_history tool: one row per run
// that produced status='ok' prompt_responses, with COUNT/SUM aggregates
// over the latest successful observation per run/prompt. completed_at
// uses COALESCE(completed_at, started_at) so partially-finished runs
// (stuck at in_progress) still count toward
// history; runs with zero ok rows are excluded entirely rather than
// charting as a fake score of 0.
export interface VisibilityHistoryRow {
  run_id: string;
  engine: string;
  // Production SQL selects runs.mode; optional for older in-memory test fixtures.
  mode?: 'live' | 'batch';
  // The scan's actual identity boundary. A scan finishing after a metadata
  // edit can still contain observations made under the previous identity.
  // Optional only for legacy in-memory fixtures.
  started_at?: number;
  completed_at: number;
  // Latest successful, retry-deduplicated observation capture in this run;
  // optional for legacy fixtures. Active capture excludes retired prompts.
  last_captured_at?: number | null;
  active_last_captured_at?: number | null;
  total: number | null;
  hits: number | null;
  // Current buyer-prompt cohort counts from the same deduplicated source rows.
  // Optional for older in-memory fixtures; production adapters always return them.
  active_total?: number | null;
  active_hits?: number | null;
  // Roster coverage includes all response statuses, not just successful
  // responses used in scoring. Missing/incomplete rosters cannot establish
  // that two historical runs used the same set of prompts.
  roster_expected?: number | null;
  roster_observed?: number | null;
  roster_ids_csv?: string | null;
}

// Row shape behind the get_citations tool: every status='ok',
// brand_mentioned=1 response joined to its run + prompt, newest first.
export interface CitationRow {
  response_id: string;
  engine: string;
  mode?: Run['mode'] | null;
  run_started_at?: number | null;
  prompt: string;
  raw_response: string;
  brand_mentioned: number;
  brand_cited_with_link: number;
  cited_urls_json: string | null;
  engine_citations_json: string | null;
  captured_at: number;
  run_id: string;
  prompt_id: string;
}

// Full-window source aggregation needs the provider's native citation URLs,
// not the potentially large AI answer body or prompt text.
export interface CitationSourceRow {
  id: string;
  run_id: string;
  prompt_id: string;
  engine: string;
  mode?: Run['mode'] | null;
  run_started_at?: number | null;
  engine_citations: string[];
  captured_at: number;
}

// Comparison needs stable retry identity and timing, not full AI answer bodies.
export type ComparisonEvidenceRow = Pick<PromptResponse,
  'id' | 'run_id' | 'prompt_id' | 'prompt_text' | 'engine' |
  'brand_mentioned' | 'competitors_mentioned' | 'status' | 'captured_at'> & {
    // Run start, not response capture, determines identity-version attribution.
    run_started_at?: number;
    // Stored live/batch request mode, not inferred from the response body.
    mode?: Run['mode'] | null;
  };

export interface CitationPageOptions {
  limit?: number;
  until?: number;
  // Request mode must be selected in SQL before keyset pagination.
  measurementMode?: 'model_only' | 'search_requested';
  // Apply identity provenance in SQL before page LIMIT/keyset selection.
  minRunStartedAt?: number;
  // Filter retired buyer questions before page LIMIT/keyset selection.
  activePromptsOnly?: boolean;
  // response_id breaks ties between repeated observations of one run/prompt.
  // Optional for cursors issued before response-level pagination existed.
  before?: Pick<CitationRow, 'captured_at' | 'run_id' | 'prompt_id'> & {
    response_id?: string;
  };
}

// Every query helper the Worker and CLI need. Mirrors the helper
// functions that previously lived in src/db.ts, plus the two raw
// queries the visibility tools used to issue inline (visibility
// history, citations).
export interface Db {
  getBrand(brandId: string): Promise<Brand | null>;
  getActivePrompts(brandId: string): Promise<Prompt[]>;
  // Batch output custom_ids reference submitted prompt rows, which may have
  // been soft-deactivated by later prompt regeneration.
  getPromptsByIds(promptIds: string[]): Promise<Prompt[]>;
  // Seeding (core/seed.ts): INSERT OR IGNORE semantics on both — a
  // pre-existing user/brand row is left untouched, never clobbered.
  upsertUser(id: string, email: string): Promise<void>;
  // True only when this call inserted the brand row. Optional initial prompts
  // are inserted atomically with that row, never for an existing brand.
  createBrand(input: CreateBrandInput, initialPrompts?: InitialPromptInput[]): Promise<boolean>;
  // Compare-and-swap against the metadata snapshot; false means it changed.
  updateBrand(brandId: string, fields: UpdateBrandFields, expectedUpdatedAt: number): Promise<boolean>;
  // Optional for lightweight test doubles; production adapters implement it.
  confirmCategoryPromptReview?(brandId: string, expectedActiveIds: readonly string[], reviewedCategory: string | null): Promise<boolean>;
  listBrands(): Promise<BrandSummary[]>;
  createRun(
    brand: Brand,
    engine: string,
    mode: 'live' | 'batch',
    promptsTotal: number,
  ): Promise<Run>;
  // Atomically reserve a live provider dispatch across concurrent requests.
  // An existing active run is returned without dispatch ownership; null means
  // it finished while the reservation was being read back.
  reserveLiveRun(
    brand: Brand,
    engine: string,
    promptsTotal: number,
  ): Promise<LiveRunReservation | null>;
  // Only the first service-binding invocation can transition an assigned
  // pending run into active provider dispatch. A retry cannot claim it twice.
  claimPendingLiveRun(runId: string): Promise<boolean>;
  // A pre-dispatch snapshot failure may close only the matching, unclaimed
  // reservation. It must not overwrite an active or terminal run.
  failUnclaimedLiveRun(runId: string, brandId: string, engine: string, promptsTotal: number, error: string): Promise<boolean>;
  updateRun(runId: string, fields: UpdateRunFields): Promise<void>;
  // Close transport-level failures on pending/active runs only; preserve
  // completed runs and any partial response evidence.
  failRunIfInProgress(runId: string, error: string): Promise<boolean>;
  getLatestRun(brandId: string, engine: string): Promise<Run | null>;
  // "Latest run that produced any usable data for this (brand, engine)"
  // — anchors on EXISTS(ok rows), NOT run.status='completed', so
  // partially-finished runs still surface their data.
  // Optional stored dispatch mode; omitted retains the latest usable run
  // regardless of whether it came from live requests or a batch.
  getLatestCompletedRun(brandId: string, engine: string, mode?: Run['mode']): Promise<Run | null>;
  getRunById(runId: string): Promise<Run | null>;
  getBrandsDueForRefresh(engines?: string[]): Promise<Brand[]>;
  insertPromptResponse(input: InsertPromptResponseInput): Promise<void>;
  // Idempotency for re-running an engine against an existing run row:
  // wipe any prompt_responses already written for that run first.
  deleteResponsesForRun(runId: string): Promise<void>;
  // One batched write covering every prompt's row, every cache entry to
  // back-fill, and the final run status.
  persistEngineRun(
    runId: string,
    engine: string,
    model: string,
    cacheTtlSeconds: number,
    results: EnginePromptResult[],
    options?: PersistEngineRunOptions,
  ): Promise<void>;
  // Only returns status='ok' rows — failed/skipped rows must never
  // reach scoring.
  getResponsesForRun(runId: string): Promise<PromptResponse[]>;
  // Latest successful response per run/engine/prompt in the comparison window;
  // preserve tie-break identity/timestamps without fetching provider bodies.
  getResponsesSince(brandId: string, since: number): Promise<ComparisonEvidenceRow[]>;
  // All successful observations in the fixed citation window, including
  // unmentioned brand responses. Never restrict this to the current cursor page.
  getCitationSourceRows(
    brandId: string,
    since: number,
    until: number,
    engine?: string | string[],
    minRunStartedAt?: number,
    activePromptsOnly?: boolean,
    measurementMode?: 'model_only' | 'search_requested',
  ): Promise<CitationSourceRow[]>;
  // Optional roster (including an empty roster) guards against concurrent edits.
  // With a roster guard, return zero without writing if the IDs or supplied category no longer match.
  // A generated set can replace and review only the category it was generated for.
  replacePrompts(brandId: string, prompts: NewPromptInput[], expectedActiveIds?: readonly string[], reviewedCategory?: string | null): Promise<number>;
  cacheGet(
    promptHash: string,
    engine: string,
    model: string,
  ): Promise<CachedResponse | null>;
  bulkCacheGet(
    promptHashes: string[],
    engine: string,
    model: string,
  ): Promise<Map<string, string>>;
  cachePut(
    promptHash: string,
    engine: string,
    model: string,
    rawResponse: string,
    ttlSeconds: number,
  ): Promise<void>;
  getVisibilityHistoryRows(
    brandId: string,
    since: number,
  ): Promise<VisibilityHistoryRow[]>;
  getCitationRows(
    brandId: string,
    since: number,
    engine?: string | string[],
    page?: CitationPageOptions,
  ): Promise<CitationRow[]>;
  // Full-window count before the cursor anchor/limit; historical retries remain distinct.
  countCitationRows(
    brandId: string,
    since: number,
    engine?: string | string[],
    page?: CitationPageOptions,
  ): Promise<number>;
}
