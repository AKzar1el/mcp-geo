// node:sqlite implementation of the Db contract (src/db/types.ts)
// for the local stdio CLI. D1 speaks SQLite dialect, so every query is
// a 1:1 port of src/db/d1.ts — only the driver call shapes differ.
//
// On open:
//   - resolves the database path (explicit arg → DIGESTSEO_DB_PATH env
//     var → ~/.digestseo/digestseo.sqlite) and creates the parent dir
//   - applies migrations/*.sql in filename order, tracked in a
//     _migrations table so re-opening never re-applies one
//
// Node-only file: excluded from the Worker tsconfig, compiled by
// tsconfig.node.json.

import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIVE_RUN_STALE_AFTER_MS } from './types.js';
import type {
  Brand,
  BrandSummary,
  CachedResponse,
  CitationPageOptions,
  CitationRow,
  CitationSourceRow,
  ComparisonEvidenceRow,
  CreateBrandInput,
  Db,
  EnginePromptResult,
  InitialPromptInput,
  InsertPromptResponseInput,
  LiveRunReservation,
  NewPromptInput,
  Prompt,
  PromptResponse,
  ResponseStatus,
  Run,
  UpdateBrandFields,
  UpdateRunFields,
  VisibilityHistoryRow,
} from './types.js';

export interface SqliteDb extends Db {
  // Escape hatch for tests and power users (e.g. seeding a brand row —
  // the Db contract only mirrors the query helpers the tools use).
  raw: DatabaseSync;
  close(): void;
}

export function defaultDbPath(): string {
  return (
    process.env.DIGESTSEO_DB_PATH ??
    join(homedir(), '.digestseo', 'digestseo.sqlite')
  );
}

// src/db/sqlite.ts and the compiled dist/db/sqlite.js both sit two
// levels below the package root, where migrations/ lives (it ships in
// the npm tarball via package.json "files").
function migrationsDir(): string {
  return fileURLToPath(new URL('../../migrations/', import.meta.url));
}

function inTransaction(db: DatabaseSync, fn: () => void): void {
  db.exec('BEGIN');
  try {
    fn();
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Preserve the original database error if rollback itself fails.
    }
    throw error;
  }
}

function applyMigrations(db: DatabaseSync): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS _migrations (
       name       TEXT PRIMARY KEY,
       applied_at INTEGER NOT NULL
     )`,
  );
  const dir = migrationsDir();
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const applied = new Set(
    (db.prepare('SELECT name FROM _migrations').all() as Array<{
      name: string;
    }>).map((r) => r.name),
  );
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(dir, file), 'utf8');
    inTransaction(db, () => {
      db.exec(sql);
      db.prepare(
        'INSERT INTO _migrations (name, applied_at) VALUES (?, ?)',
      ).run(file, Date.now());
    });
  }
}

interface BrandRow {
  id: string;
  user_id: string;
  domain: string;
  name: string;
  category: string | null;
  competitors_json: string | null;
  aliases_json: string | null;
  exclude_terms_json: string | null;
  refresh_frequency: string;
  created_at: number;
  updated_at: number;
  identity_changed_at: number | null;
  category_prompt_review_pending: number;
}

function rowToBrand(row: BrandRow): Brand {
  let competitors: string[] = [];
  if (row.competitors_json) {
    try {
      const parsed = JSON.parse(row.competitors_json);
      if (Array.isArray(parsed)) {
        competitors = parsed.filter((c): c is string => typeof c === 'string');
      }
    } catch {
      // malformed JSON — treat as no competitors rather than crashing
    }
  }
  return {
    id: row.id,
    user_id: row.user_id,
    domain: row.domain,
    name: row.name,
    category: row.category,
    competitors,
    aliases: parseJsonArray(row.aliases_json),
    exclude_terms: parseJsonArray(row.exclude_terms_json),
    refresh_frequency: row.refresh_frequency,
    created_at: row.created_at,
    updated_at: row.updated_at,
    identity_changed_at: row.identity_changed_at,
    category_prompt_review_pending: row.category_prompt_review_pending === 1,
  };
}

interface ResponseJoinRow {
  id: string;
  run_id: string;
  prompt_id: string;
  prompt_text: string;
  engine: string;
  raw_response: string;
  brand_mentioned: number;
  brand_cited_with_link: number;
  cited_urls_json: string | null;
  competitors_mentioned_json: string | null;
  engine_citations_json: string | null;
  status: string;
  error_message: string | null;
  captured_at: number;
}

function parseJsonArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is string => typeof s === 'string');
  } catch {
    return [];
  }
}

export function openSqliteDb(path?: string, options: { readOnly?: boolean } = {}): SqliteDb {
  const dbPath = path ?? defaultDbPath();
  if (!options.readOnly) mkdirSync(dirname(dbPath), { recursive: true });
  const sqlite = new DatabaseSync(dbPath, { readOnly: options.readOnly ?? false });
  try {
    sqlite.exec('PRAGMA foreign_keys = ON');
    if (options.readOnly) {
      // Exports must never create a database, migrate it, or change its journal mode.
      const applied = new Set((sqlite.prepare('SELECT name FROM _migrations').all() as Array<{ name: string }>).map((row) => row.name));
      if (readdirSync(migrationsDir()).some((file) => file.endsWith('.sql') && !applied.has(file))) {
        throw new Error('Stored audit export requires an up-to-date database; migrate it through normal server startup first.');
      }
    } else {
      // WAL keeps reads cheap while an engine run is writing.
      sqlite.exec('PRAGMA journal_mode = WAL');
      applyMigrations(sqlite);
    }
  } catch (error) {
    sqlite.close();
    throw error;
  }

  return {
    raw: sqlite,
    close(): void {
      sqlite.close();
    },

    async getBrand(brandId: string): Promise<Brand | null> {
      const row = sqlite
        .prepare(
          'SELECT id, user_id, domain, name, category, competitors_json, aliases_json, exclude_terms_json, refresh_frequency, created_at, updated_at, identity_changed_at, category_prompt_review_pending FROM brands WHERE id = ?',
        )
        .get(brandId) as BrandRow | undefined;
      if (!row) return null;
      return rowToBrand(row);
    },

    async getActivePrompts(brandId: string): Promise<Prompt[]> {
      return sqlite
        .prepare(
          'SELECT id, brand_id, text, intent_stage, shape, active, created_at FROM prompts WHERE brand_id = ? AND active = 1 ORDER BY created_at ASC',
        )
        .all(brandId) as unknown as Prompt[];
    },

    async getPromptsByIds(promptIds: string[]): Promise<Prompt[]> {
      if (promptIds.length === 0) return [];
      const placeholders = promptIds.map(() => '?').join(', ');
      const rows = sqlite
        .prepare(
          `SELECT id, brand_id, text, intent_stage, shape, active, created_at
             FROM prompts
            WHERE id IN (${placeholders})`,
        )
        .all(...promptIds) as unknown as Prompt[];
      const byId = new Map(rows.map((prompt) => [prompt.id, prompt]));
      return promptIds.flatMap((id) => {
        const prompt = byId.get(id);
        return prompt ? [prompt] : [];
      });
    },

    async upsertUser(id: string, email: string): Promise<void> {
      const now = Date.now();
      sqlite
        .prepare(
          `INSERT OR IGNORE INTO users (id, email, plan, created_at, updated_at)
           VALUES (?, ?, 'free', ?, ?)`,
        )
        .run(id, email, now, now);
    },

    async createBrand(input: CreateBrandInput, initialPrompts: InitialPromptInput[] = []): Promise<boolean> {
      const now = Date.now();
      const insertBrand = () => sqlite
        .prepare(
          `INSERT OR IGNORE INTO brands
             (id, user_id, domain, name, category, competitors_json,
              aliases_json, exclude_terms_json,
              refresh_frequency, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          input.user_id,
          input.domain,
          input.name,
          input.category,
          JSON.stringify(input.competitors),
          JSON.stringify(input.aliases ?? []),
          JSON.stringify(input.exclude_terms ?? []),
          input.refresh_frequency,
          now,
          now,
        );
      if (!initialPrompts.length) return insertBrand().changes > 0;

      let inserted = false;
      inTransaction(sqlite, () => {
        inserted = insertBrand().changes > 0;
        if (!inserted) return;
        const insert = sqlite.prepare(
          `INSERT INTO prompts (id, brand_id, text, intent_stage, shape, active, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)`,
        );
        for (const p of initialPrompts) {
          insert.run(p.id ?? randomUUID(), input.id, p.text, p.intent_stage, p.shape, now);
        }
      });
      return inserted;
    },

    async updateBrand(brandId: string, fields: UpdateBrandFields, expectedUpdatedAt: number): Promise<boolean> {
      const now = Date.now();
      const result = sqlite
        .prepare(
          `UPDATE brands
              SET domain = ?, name = ?, category = ?, competitors_json = ?,
                  aliases_json = ?, exclude_terms_json = ?, refresh_frequency = ?,
                  updated_at = MAX(?, updated_at + 1),
                  identity_changed_at = CASE WHEN ? = 1 THEN ? ELSE identity_changed_at END,
                  category_prompt_review_pending = CASE WHEN ? = 1 THEN 1 ELSE category_prompt_review_pending END
            WHERE id = ? AND updated_at = ?`,
        )
        .run(
          fields.domain,
          fields.name,
          fields.category,
          JSON.stringify(fields.competitors),
          JSON.stringify(fields.aliases),
          JSON.stringify(fields.exclude_terms),
          fields.refresh_frequency,
          now,
          fields.identity_changed ? 1 : 0,
          now,
          fields.category_changed ? 1 : 0,
          brandId,
          expectedUpdatedAt,
        );
      return result.changes > 0;
    },

    async listBrands(): Promise<BrandSummary[]> {
      const rows = sqlite
        .prepare(
          `SELECT b.id, b.user_id, b.domain, b.name, b.category,
                  b.competitors_json, b.aliases_json, b.exclude_terms_json,
                  b.refresh_frequency, b.created_at, b.updated_at, b.identity_changed_at,
                  b.category_prompt_review_pending,
                  COUNT(p.id) AS active_prompts
             FROM brands b
             LEFT JOIN prompts p ON p.brand_id = b.id AND p.active = 1
            GROUP BY b.id
            ORDER BY b.created_at ASC`,
        )
        .all() as unknown as Array<BrandRow & { active_prompts: number }>;
      return rows.map((row) => ({
        ...rowToBrand(row),
        active_prompts: Number(row.active_prompts ?? 0),
      }));
    },

    async createRun(
      brand: Brand,
      engine: string,
      mode: 'live' | 'batch',
      promptsTotal: number,
    ): Promise<Run> {
      const now = Date.now();
      const run: Run = {
        id: randomUUID(),
        brand_id: brand.id,
        engine,
        mode,
        status: 'in_progress',
        batch_id: null,
        prompts_total: promptsTotal,
        prompts_completed: 0,
        cost_eur_estimate: null,
        error: null,
        started_at: now,
        completed_at: null,
      };
      sqlite
        .prepare(
          `INSERT INTO runs
             (id, brand_id, engine, mode, status, batch_id, prompts_total,
              prompts_completed, cost_eur_estimate, error, started_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, NULL)`,
        )
        .run(
          run.id,
          run.brand_id,
          run.engine,
          run.mode,
          run.status,
          run.batch_id,
          run.prompts_total,
          run.started_at,
        );
      return run;
    },

    async reserveLiveRun(
      brand: Brand,
      engine: string,
      promptsTotal: number,
    ): Promise<LiveRunReservation | null> {
      const now = Date.now();
      const cutoff = now - LIVE_RUN_STALE_AFTER_MS;
      const run: Run = {
        id: randomUUID(),
        brand_id: brand.id,
        engine,
        mode: 'live',
        status: 'pending',
        batch_id: null,
        prompts_total: promptsTotal,
        prompts_completed: 0,
        cost_eur_estimate: null,
        error: null,
        started_at: now,
        completed_at: null,
      };
      // A single INSERT ... WHERE NOT EXISTS is serialized by SQLite's
      // writer lock. A separate SELECT followed by INSERT would race.
      const result = sqlite
        .prepare(
          `INSERT INTO runs
           (id, brand_id, engine, mode, status, batch_id, prompts_total,
            prompts_completed, cost_eur_estimate, error, started_at, completed_at)
         SELECT ?, ?, ?, 'live', 'pending', NULL, ?, 0, NULL, NULL, ?, NULL
          WHERE NOT EXISTS (
            SELECT 1 FROM runs WHERE brand_id = ? AND engine = ?
              AND mode = 'live' AND status IN ('pending', 'in_progress')
              AND started_at > ?
          )`,
        )
        .run(run.id, brand.id, engine, promptsTotal, now, brand.id, engine, cutoff);
      if (result.changes > 0) return { run, started: true };
      const active = sqlite
        .prepare(
          `SELECT * FROM runs WHERE brand_id = ? AND engine = ?
           AND mode = 'live' AND status IN ('pending', 'in_progress')
           AND started_at > ? ORDER BY started_at DESC LIMIT 1`,
        )
        .get(brand.id, engine, cutoff) as Run | undefined;
      return active ? { run: active, started: false } : null;
    },

    async claimPendingLiveRun(runId: string): Promise<boolean> {
      const result = sqlite.prepare(
        "UPDATE runs SET status = 'in_progress' WHERE id = ? AND mode = 'live' AND status = 'pending'",
      ).run(runId);
      return result.changes > 0;
    },

    async failUnclaimedLiveRun(runId, brandId, engine, promptsTotal, error): Promise<boolean> {
      const result = sqlite.prepare(
        `UPDATE runs SET status = 'failed', error = ?, completed_at = ?
         WHERE id = ? AND brand_id = ? AND engine = ? AND prompts_total = ?
           AND mode = 'live' AND status = 'pending'`,
      ).run(error.slice(0, 500), Date.now(), runId, brandId, engine, promptsTotal);
      return result.changes > 0;
    },

    async updateRun(runId: string, fields: UpdateRunFields): Promise<void> {
      const setClauses: string[] = [];
      const values: unknown[] = [];
      for (const [key, value] of Object.entries(fields)) {
        setClauses.push(`${key} = ?`);
        values.push(value);
      }
      if (setClauses.length === 0) return;
      values.push(runId);
      sqlite
        .prepare(`UPDATE runs SET ${setClauses.join(', ')} WHERE id = ?`)
        .run(...(values as never[]));
    },

    async failRunIfInProgress(runId: string, error: string): Promise<boolean> {
      const result = sqlite
        .prepare(
          `UPDATE runs
              SET status = 'failed', error = ?, completed_at = ?
             WHERE id = ? AND status IN ('pending', 'in_progress')`,
        )
        .run(error.slice(0, 500), Date.now(), runId);
      return result.changes > 0;
    },

    async getLatestRun(brandId: string, engine: string): Promise<Run | null> {
      const row = sqlite
        .prepare(
          `SELECT id, brand_id, engine, mode, status, batch_id, prompts_total,
                  prompts_completed, cost_eur_estimate, error, started_at, completed_at
             FROM runs
            WHERE brand_id = ? AND engine = ?
            ORDER BY started_at DESC
            LIMIT 1`,
        )
        .get(brandId, engine) as Run | undefined;
      return row ?? null;
    },

    // Anchors on EXISTS(ok rows), NOT run.status='completed' — see
    // src/db/d1.ts for the incident rationale.
    async getLatestCompletedRun(
      brandId: string,
      engine: string,
      mode?: Run['mode'],
    ): Promise<Run | null> {
      const modeClause = mode ? ' AND r.mode = ?' : '';
      const row = sqlite
        .prepare(
          `SELECT r.id, r.brand_id, r.engine, r.mode, r.status, r.batch_id,
                  r.prompts_total, r.prompts_completed, r.cost_eur_estimate,
                  r.error, r.started_at, r.completed_at
             FROM runs r
            WHERE r.brand_id = ? AND r.engine = ?${modeClause}
              AND EXISTS (
                SELECT 1 FROM prompt_responses pr
                 WHERE pr.run_id = r.id AND pr.status = 'ok'
              )
            ORDER BY COALESCE(r.completed_at, r.started_at) DESC
            LIMIT 1`,
        )
        .get(...(mode ? [brandId, engine, mode] : [brandId, engine])) as Run | undefined;
      return row ?? null;
    },

    async getRunById(runId: string): Promise<Run | null> {
      const row = sqlite
        .prepare(
          `SELECT id, brand_id, engine, mode, status, batch_id, prompts_total,
                  prompts_completed, cost_eur_estimate, error, started_at, completed_at
             FROM runs
            WHERE id = ?`,
        )
        .get(runId) as Run | undefined;
      return row ?? null;
    },

    // Visibility can show partial evidence; cron requires every current active
    // prompt to have an ok response. Retry incomplete scans after a 24h cooldown,
    // but at most twice per rolling week for weekly brands (protect billed API quotas).
    async getBrandsDueForRefresh(engines?: string[]): Promise<Brand[]> {
      const now = Date.now();
      const weeklyCutoff = now - 7 * 24 * 60 * 60 * 1000;
      const dailyCutoff = now - 24 * 60 * 60 * 1000;
      const retryCutoff = dailyCutoff;
      const targetEngines = [...new Set(engines ?? [])];
      if (targetEngines.length > 0) {
        const values = targetEngines.map(() => '(?)').join(', ');
        const rows = sqlite
          .prepare(
            `WITH target_engines(engine) AS (VALUES ${values}),
                  latest_complete AS (
                    SELECT r.brand_id, r.engine,
                           MAX(COALESCE(r.completed_at, r.started_at)) AS last_complete_run
                      FROM runs r
                     WHERE r.mode = 'live'
                       AND EXISTS (SELECT 1 FROM prompts p WHERE p.brand_id = r.brand_id AND p.active = 1)
                       AND NOT EXISTS (
                         SELECT 1 FROM prompts p
                          WHERE p.brand_id = r.brand_id AND p.active = 1
                            AND NOT EXISTS (
                              SELECT 1 FROM prompt_responses pr
                               WHERE pr.run_id = r.id AND pr.prompt_id = p.id AND pr.status = 'ok'
                            )
                     )
                     GROUP BY r.brand_id, r.engine
                  ),
                  latest_attempt AS (
                    SELECT brand_id, engine, MAX(started_at) AS last_attempt,
                           SUM(CASE WHEN started_at >= ? THEN 1 ELSE 0 END) AS attempts_week
                      FROM runs WHERE mode = 'live' GROUP BY brand_id, engine
                  )
             SELECT b.id, b.user_id, b.domain, b.name, b.category, b.competitors_json,
                    b.aliases_json, b.exclude_terms_json,
                    b.refresh_frequency, b.created_at, b.updated_at
               FROM brands b
              WHERE b.refresh_frequency <> 'manual'
                AND EXISTS (SELECT 1 FROM prompts p WHERE p.brand_id = b.id AND p.active = 1)
                AND EXISTS (
                SELECT 1
                  FROM target_engines te
                  LEFT JOIN latest_complete lc
                    ON lc.brand_id = b.id AND lc.engine = te.engine
                  LEFT JOIN latest_attempt la
                    ON la.brand_id = b.id AND la.engine = te.engine
                 WHERE (lc.last_complete_run IS NULL
                    OR (b.refresh_frequency = 'weekly' AND lc.last_complete_run < ?)
                    OR (b.refresh_frequency = 'daily'  AND lc.last_complete_run < ?))
                   AND (la.last_attempt IS NULL OR la.last_attempt < ?)
                   AND (b.refresh_frequency <> 'weekly' OR COALESCE(la.attempts_week, 0) < 2)
              )`,
          )
          .all(...targetEngines, weeklyCutoff, weeklyCutoff, dailyCutoff, retryCutoff) as unknown as BrandRow[];
        return rows.map(rowToBrand);
      }

      const rows = sqlite
        .prepare(
          `SELECT b.id, b.user_id, b.domain, b.name, b.category, b.competitors_json,
                  b.aliases_json, b.exclude_terms_json,
                  b.refresh_frequency, b.created_at, b.updated_at,
                  MAX(CASE WHEN
                    EXISTS (SELECT 1 FROM prompts p WHERE p.brand_id = b.id AND p.active = 1)
                    AND NOT EXISTS (
                      SELECT 1 FROM prompts p WHERE p.brand_id = b.id AND p.active = 1
                        AND NOT EXISTS (
                          SELECT 1 FROM prompt_responses pr
                           WHERE pr.run_id = r.id AND pr.prompt_id = p.id AND pr.status = 'ok'
                        )
                    )
                    THEN COALESCE(r.completed_at, r.started_at) END) AS last_complete_run,
                  MAX(r.started_at) AS last_attempt,
                  SUM(CASE WHEN r.started_at >= ? THEN 1 ELSE 0 END) AS attempts_week
             FROM brands b
             LEFT JOIN runs r ON r.brand_id = b.id AND r.mode = 'live'
            WHERE EXISTS (SELECT 1 FROM prompts p WHERE p.brand_id = b.id AND p.active = 1)
            GROUP BY b.id
           HAVING b.refresh_frequency <> 'manual'
              AND (
                last_complete_run IS NULL
                OR (b.refresh_frequency = 'weekly' AND last_complete_run < ?)
                OR (b.refresh_frequency = 'daily'  AND last_complete_run < ?)
              )
              AND (last_attempt IS NULL OR last_attempt < ?)
              AND (b.refresh_frequency <> 'weekly' OR COALESCE(attempts_week, 0) < 2)`,
        )
        .all(weeklyCutoff, weeklyCutoff, dailyCutoff, retryCutoff) as unknown as Array<
        BrandRow & { last_complete_run: number | null; last_attempt: number | null }
      >;
      return rows.map(rowToBrand);
    },

    async insertPromptResponse(
      input: InsertPromptResponseInput,
    ): Promise<void> {
      sqlite
        .prepare(
          `INSERT INTO prompt_responses
             (id, run_id, prompt_id, engine, raw_response, brand_mentioned,
              brand_cited_with_link, cited_urls_json, competitors_mentioned_json,
              engine_citations_json, status, error_message, captured_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          input.run_id,
          input.prompt_id,
          input.engine,
          input.raw_response,
          input.brand_mentioned,
          input.brand_cited_with_link,
          JSON.stringify(input.cited_urls),
          JSON.stringify(input.competitors_mentioned),
          input.engine_citations && input.engine_citations.length > 0
            ? JSON.stringify(input.engine_citations)
            : null,
          input.status,
          input.error_message ?? null,
          Date.now(),
        );
    },

    async deleteResponsesForRun(runId: string): Promise<void> {
      sqlite
        .prepare('DELETE FROM prompt_responses WHERE run_id = ?')
        .run(runId);
    },

    // Single transaction covering every prompt row, every cache
    // back-fill, and the final run close — mirrors d1.ts's D1.batch.
    async persistEngineRun(
      runId: string,
      engine: string,
      model: string,
      cacheTtlSeconds: number,
      results: EnginePromptResult[],
      options = {},
    ): Promise<void> {
      const now = Date.now();
      const cacheExpiresAt = now + cacheTtlSeconds * 1000;
      const insertResponse = sqlite.prepare(
        `INSERT INTO prompt_responses
           (id, run_id, prompt_id, engine, raw_response, brand_mentioned,
            brand_cited_with_link, cited_urls_json, competitors_mentioned_json,
            engine_citations_json, status, error_message, captured_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const upsertCache = sqlite.prepare(
        `INSERT INTO shared_prompt_cache
           (prompt_hash, engine, model, raw_response, captured_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(prompt_hash, engine, model)
         DO UPDATE SET raw_response = excluded.raw_response,
                       captured_at = excluded.captured_at,
                       expires_at = excluded.expires_at`,
      );
      const closeRun = sqlite.prepare(
        `UPDATE runs
            SET status = 'completed',
                completed_at = ?,
                prompts_completed = ?
          WHERE id = ?`,
      );
      const deleteResponses = sqlite.prepare(
        'DELETE FROM prompt_responses WHERE run_id = ?',
      );
      inTransaction(sqlite, () => {
        if (options.replaceExisting) {
          deleteResponses.run(runId);
        }
        for (const r of results) {
          insertResponse.run(
            randomUUID(),
            runId,
            r.prompt_id,
            engine,
            r.raw_response,
            r.brand_mentioned,
            r.brand_cited_with_link,
            JSON.stringify(r.cited_urls),
            JSON.stringify(r.competitors_mentioned),
            r.engine_citations && r.engine_citations.length > 0
              ? JSON.stringify(r.engine_citations)
              : null,
            r.status,
            r.error_message ?? null,
            now,
          );
          if (r.cache_to_put) {
            upsertCache.run(
              r.cache_to_put.prompt_hash,
              engine,
              model,
              r.cache_to_put.raw_response,
              now,
              cacheExpiresAt,
            );
          }
        }
        // Always close the run, even if every prompt failed — a row
        // stuck in 'in_progress' silently drops the engine from
        // check_visibility.
        const okCount = results.filter((r) => r.status === 'ok').length;
        closeRun.run(now, okCount, runId);
      });
    },

    // Only returns status='ok' rows — see d1.ts.
    async getResponsesForRun(runId: string): Promise<PromptResponse[]> {
      const rows = sqlite
        .prepare(
          `SELECT pr.id, pr.run_id, pr.prompt_id, p.text AS prompt_text, pr.engine,
                  pr.raw_response, pr.brand_mentioned, pr.brand_cited_with_link,
                  pr.cited_urls_json, pr.competitors_mentioned_json,
                  pr.engine_citations_json, pr.status, pr.error_message, pr.captured_at
             FROM prompt_responses pr
             JOIN prompts p ON p.id = pr.prompt_id
            WHERE pr.run_id = ?
              AND pr.status = 'ok'`,
        )
        .all(runId) as unknown as ResponseJoinRow[];
      return rows.map((row) => ({
        id: row.id,
        run_id: row.run_id,
        prompt_id: row.prompt_id,
        prompt_text: row.prompt_text,
        engine: row.engine,
        raw_response: row.raw_response,
        brand_mentioned: row.brand_mentioned,
        brand_cited_with_link: row.brand_cited_with_link,
        cited_urls: parseJsonArray(row.cited_urls_json),
        competitors_mentioned: parseJsonArray(row.competitors_mentioned_json),
        engine_citations: parseJsonArray(row.engine_citations_json),
        status: (row.status as ResponseStatus) ?? 'ok',
        error_message: row.error_message,
        captured_at: row.captured_at,
      }));
    },

    async getResponsesSince(
      brandId: string,
      since: number,
    ): Promise<ComparisonEvidenceRow[]> {
      const rows = sqlite
        .prepare(
          `WITH ranked AS (
             SELECT pr.id, pr.run_id, pr.prompt_id, pr.engine,
                    pr.brand_mentioned, pr.competitors_mentioned_json,
                    pr.status, pr.captured_at, r.started_at AS run_started_at, r.mode,
                    ROW_NUMBER() OVER (
                      PARTITION BY pr.run_id, pr.engine, pr.prompt_id
                      ORDER BY pr.captured_at DESC, pr.id DESC
                    ) AS retry_rank
               FROM prompt_responses pr
               JOIN runs r ON r.id = pr.run_id
              WHERE r.brand_id = ?
                AND pr.captured_at >= ?
                AND pr.status = 'ok'
           )
           SELECT ranked.id, ranked.run_id, ranked.prompt_id,
                  p.text AS prompt_text, ranked.engine,
                  ranked.brand_mentioned, ranked.competitors_mentioned_json,
                  ranked.status, ranked.captured_at, ranked.run_started_at, ranked.mode
             FROM ranked
             JOIN prompts p ON p.id = ranked.prompt_id
            WHERE ranked.retry_rank = 1
            ORDER BY ranked.captured_at ASC, ranked.id ASC`,
        )
        .all(brandId, since) as Array<Pick<ResponseJoinRow,
          'id' | 'run_id' | 'prompt_id' | 'prompt_text' | 'engine' |
          'brand_mentioned' | 'competitors_mentioned_json' | 'status' | 'captured_at'> &
          { run_started_at: number; mode: Run['mode'] }>;
      return rows.map((row) => ({
        id: row.id,
        run_id: row.run_id,
        prompt_id: row.prompt_id,
        prompt_text: row.prompt_text,
        engine: row.engine,
        brand_mentioned: row.brand_mentioned,
        competitors_mentioned: parseJsonArray(row.competitors_mentioned_json),
        status: (row.status as ResponseStatus) ?? 'ok',
        captured_at: row.captured_at,
        run_started_at: row.run_started_at,
        mode: row.mode,
      }));
    },

    async getCitationSourceRows(
      brandId: string,
      since: number,
      until: number,
      engine?: string | string[],
      minRunStartedAt?: number,
      activePromptsOnly = false,
      measurementMode?: 'model_only' | 'search_requested',
    ): Promise<CitationSourceRow[]> {
      const selectedEngines = Array.isArray(engine) ? [...new Set(engine)] : engine ? [engine] : [];
      // Count the latest successful source observation per run/prompt, but only
      // within this window so a later retry cannot rewrite a frozen cursor page.
      const rows = sqlite
        .prepare(
          `SELECT pr.id, pr.run_id, pr.prompt_id, pr.engine, r.mode AS mode, r.started_at AS run_started_at, pr.engine_citations_json, pr.captured_at
             FROM prompt_responses pr
             JOIN runs r ON r.id = pr.run_id
             ${activePromptsOnly ? 'JOIN prompts p ON p.id = pr.prompt_id' : ''}
            WHERE r.brand_id = ?
              AND pr.captured_at >= ?
              AND pr.captured_at <= ?
              AND pr.status = 'ok'
              ${measurementMode === 'model_only' ? "AND (r.mode = 'batch' OR r.engine IN ('claude', 'gemini'))" : ''}
              ${measurementMode === 'search_requested' ? "AND r.mode <> 'batch' AND r.engine NOT IN ('claude', 'gemini')" : ''}
              ${activePromptsOnly ? 'AND p.active = 1' : ''}
              ${minRunStartedAt !== undefined ? 'AND r.started_at >= ?' : ''}
              AND NOT EXISTS (
                SELECT 1 FROM prompt_responses newer
                 WHERE newer.run_id = pr.run_id
                   AND newer.prompt_id = pr.prompt_id
                   AND newer.status = 'ok'
                   AND newer.captured_at <= ?
                   AND (newer.captured_at > pr.captured_at
                     OR (newer.captured_at = pr.captured_at AND newer.id > pr.id))
              )
              ${selectedEngines.length ? `AND pr.engine IN (${selectedEngines.map(() => '?').join(', ')})` : ''}
            ORDER BY pr.captured_at ASC, pr.id ASC`,
        )
        .all(brandId, since, until,
          ...(minRunStartedAt !== undefined ? [minRunStartedAt] : []),
          until, ...selectedEngines) as Array<
          Omit<CitationSourceRow, 'engine_citations'> & { engine_citations_json: string | null }
        >;
      return rows.map(({ engine_citations_json, ...row }) => ({
        ...row,
        engine_citations: parseJsonArray(engine_citations_json),
      }));
    },

    async replacePrompts(
      brandId: string,
      prompts: NewPromptInput[],
      expectedActiveIds?: readonly string[],
      reviewedCategory?: string | null,
    ): Promise<number> {
      if (expectedActiveIds && new Set(expectedActiveIds).size !== expectedActiveIds.length) {
        throw new RangeError('Expected prompt roster must be unique');
      }
      const now = Date.now();
      const deactivate = sqlite.prepare(
        'UPDATE prompts SET active = 0 WHERE brand_id = ? AND active = 1',
      );
      const insert = sqlite.prepare(
        `INSERT INTO prompts (id, brand_id, text, intent_stage, shape, active, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
      );
      let replaced = false;
      inTransaction(sqlite, () => {
        if (expectedActiveIds) {
          const matchingBrand = sqlite.prepare('SELECT 1 FROM brands WHERE id = ? AND (? = 0 OR category IS ?)')
            .get(brandId, reviewedCategory === undefined ? 0 : 1, reviewedCategory ?? null);
          if (!matchingBrand) return;
          const current = sqlite.prepare('SELECT id FROM prompts WHERE brand_id = ? AND active = 1').all(brandId);
          if (current.length !== expectedActiveIds.length || current.some((row) => !expectedActiveIds.includes(String(row.id)))) return;
        }
        // Soft-delete: mark old prompts inactive so historical
        // prompt_responses rows keep their FK target.
        deactivate.run(brandId);
        for (const p of prompts) {
          insert.run(randomUUID(), brandId, p.text, p.intent_stage, p.shape, now);
        }
        sqlite.prepare('UPDATE brands SET category_prompt_review_pending = 0 WHERE id = ? AND (? = 0 OR category IS ?)')
          .run(brandId, reviewedCategory === undefined ? 0 : 1, reviewedCategory ?? null);
        replaced = true;
      });
      return replaced ? prompts.length : 0;
    },

    async confirmCategoryPromptReview(brandId: string, expectedActiveIds: readonly string[], reviewedCategory: string | null): Promise<boolean> {
      const result = sqlite.prepare(
        `UPDATE brands SET category_prompt_review_pending = 0
         WHERE id = ? AND category IS ?
           AND (SELECT COUNT(*) FROM prompts WHERE brand_id = ? AND active = 1) = ?
           AND (SELECT COUNT(*) FROM prompts WHERE brand_id = ? AND active = 1
                  AND id IN (SELECT value FROM json_each(?))) = ?`,
      ).run(brandId, reviewedCategory, brandId, expectedActiveIds.length, brandId, JSON.stringify(expectedActiveIds), expectedActiveIds.length);
      return Number(result.changes) > 0;
    },

    async cacheGet(
      promptHash: string,
      engine: string,
      model: string,
    ): Promise<CachedResponse | null> {
      const now = Date.now();
      const row = sqlite
        .prepare(
          `SELECT prompt_hash, engine, model, raw_response, captured_at, expires_at
             FROM shared_prompt_cache
            WHERE prompt_hash = ? AND engine = ? AND model = ? AND expires_at > ?`,
        )
        .get(promptHash, engine, model, now) as CachedResponse | undefined;
      return row ?? null;
    },

    async bulkCacheGet(
      promptHashes: string[],
      engine: string,
      model: string,
    ): Promise<Map<string, string>> {
      const map = new Map<string, string>();
      if (promptHashes.length === 0) return map;
      const now = Date.now();
      const placeholders = promptHashes.map(() => '?').join(', ');
      const rows = sqlite
        .prepare(
          `SELECT prompt_hash, raw_response
             FROM shared_prompt_cache
            WHERE prompt_hash IN (${placeholders})
              AND engine = ? AND model = ? AND expires_at > ?`,
        )
        .all(...promptHashes, engine, model, now) as Array<{
        prompt_hash: string;
        raw_response: string;
      }>;
      for (const row of rows) {
        map.set(row.prompt_hash, row.raw_response);
      }
      return map;
    },

    async cachePut(
      promptHash: string,
      engine: string,
      model: string,
      rawResponse: string,
      ttlSeconds: number,
    ): Promise<void> {
      const now = Date.now();
      const expiresAt = now + ttlSeconds * 1000;
      sqlite
        .prepare(
          `INSERT INTO shared_prompt_cache
             (prompt_hash, engine, model, raw_response, captured_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(prompt_hash, engine, model)
           DO UPDATE SET raw_response = excluded.raw_response,
                         captured_at = excluded.captured_at,
                         expires_at = excluded.expires_at`,
        )
        .run(promptHash, engine, model, rawResponse, now, expiresAt);
    },

    async getVisibilityHistoryRows(
      brandId: string,
      since: number,
    ): Promise<VisibilityHistoryRow[]> {
      // Score the newest successful observation per run/prompt, as current
      // visibility scoring does; retries must not inflate the denominator.
      // The INNER JOIN also drops runs with
      // zero ok rows entirely — a fully-failed run is "no data",
      // not a real score of 0. COALESCE on the timestamp matches
      // getLatestCompletedRun's stance: partially-finished runs
      // (stuck at in_progress) still count toward history.
      return sqlite
        .prepare(
          `SELECT r.id AS run_id, r.engine, r.mode, r.started_at,
                  COALESCE(r.completed_at, r.started_at) AS completed_at,
                  COUNT(pr.id) AS total,
                  MAX(pr.captured_at) AS last_captured_at,
                  MAX(CASE WHEN p.active = 1 THEN pr.captured_at END) AS active_last_captured_at,
                  SUM(pr.brand_mentioned) AS hits,
                  SUM(CASE WHEN p.active = 1 THEN 1 ELSE 0 END) AS active_total,
                  SUM(CASE WHEN p.active = 1 THEN pr.brand_mentioned ELSE 0 END) AS active_hits,
                  r.prompts_total AS roster_expected,
                  (SELECT COUNT(DISTINCT all_pr.prompt_id)
                     FROM prompt_responses all_pr WHERE all_pr.run_id = r.id) AS roster_observed,
                  (SELECT GROUP_CONCAT(DISTINCT all_pr.prompt_id)
                     FROM prompt_responses all_pr WHERE all_pr.run_id = r.id) AS roster_ids_csv
             FROM runs r
             JOIN prompt_responses pr
               ON pr.run_id = r.id AND pr.status = 'ok'
              AND NOT EXISTS (
                SELECT 1 FROM prompt_responses newer
                 WHERE newer.run_id = pr.run_id
                   AND newer.prompt_id = pr.prompt_id
                   AND newer.status = 'ok'
                   AND (newer.captured_at > pr.captured_at
                     OR (newer.captured_at = pr.captured_at AND newer.id > pr.id))
              )
             LEFT JOIN prompts p ON p.id = pr.prompt_id AND p.brand_id = r.brand_id
            WHERE r.brand_id = ?
              AND COALESCE(r.completed_at, r.started_at) >= ?
            GROUP BY r.id, r.engine
            ORDER BY COALESCE(r.completed_at, r.started_at) ASC`,
        )
        .all(brandId, since) as unknown as VisibilityHistoryRow[];
    },

    async countCitationRows(
      brandId: string,
      since: number,
      engine?: string | string[],
      page?: CitationPageOptions,
    ): Promise<number> {
      let sql = `SELECT COUNT(*) AS total
                   FROM prompt_responses pr
                   JOIN runs r ON r.id = pr.run_id
                   JOIN prompts p ON p.id = pr.prompt_id
                  WHERE r.brand_id = ? AND pr.captured_at >= ?
                    AND (pr.brand_mentioned = 1 OR pr.brand_cited_with_link = 1)
                    AND pr.status = 'ok'`;
      const params: unknown[] = [brandId, since];
      if (page?.minRunStartedAt !== undefined) {
        sql += ' AND r.started_at >= ?';
        params.push(page.minRunStartedAt);
      }
      if (page?.activePromptsOnly) sql += ' AND p.active = 1';
      if (page?.measurementMode === 'model_only') {
        sql += " AND (r.mode = 'batch' OR r.engine IN ('claude', 'gemini'))";
      } else if (page?.measurementMode === 'search_requested') {
        sql += " AND r.mode <> 'batch' AND r.engine NOT IN ('claude', 'gemini')";
      }
      const selectedEngines = Array.isArray(engine) ? [...new Set(engine)] : engine ? [engine] : [];
      if (selectedEngines.length) {
        sql += ` AND r.engine IN (${selectedEngines.map(() => '?').join(', ')})`;
        params.push(...selectedEngines);
      }
      if (page?.until !== undefined) {
        sql += ' AND pr.captured_at <= ?';
        params.push(page.until);
      }
      return (sqlite.prepare(sql).get(...(params as never[])) as { total: number }).total;
    },

    async getCitationRows(
      brandId: string,
      since: number,
      engine?: string | string[],
      page?: CitationPageOptions,
    ): Promise<CitationRow[]> {
      let sql = `SELECT pr.id AS response_id, r.engine AS engine, r.mode AS mode, r.started_at AS run_started_at,
                  p.text AS prompt, pr.raw_response,
                  pr.brand_mentioned, pr.brand_cited_with_link,
                  pr.cited_urls_json, pr.engine_citations_json,
                  pr.captured_at, pr.run_id, pr.prompt_id
             FROM prompt_responses pr
             JOIN runs r ON r.id = pr.run_id
             JOIN prompts p ON p.id = pr.prompt_id
            WHERE r.brand_id = ?
              AND pr.captured_at >= ?
              AND (pr.brand_mentioned = 1 OR pr.brand_cited_with_link = 1)
              AND pr.status = 'ok'`;
      const params: unknown[] = [brandId, since];
      if (page?.minRunStartedAt !== undefined) {
        sql += ' AND r.started_at >= ?';
        params.push(page.minRunStartedAt);
      }
      if (page?.activePromptsOnly) {
        sql += ' AND p.active = 1';
      }
      if (page?.measurementMode === 'model_only') {
        sql += " AND (r.mode = 'batch' OR r.engine IN ('claude', 'gemini'))";
      } else if (page?.measurementMode === 'search_requested') {
        sql += " AND r.mode <> 'batch' AND r.engine NOT IN ('claude', 'gemini')";
      }
      const selectedEngines = Array.isArray(engine) ? [...new Set(engine)] : engine ? [engine] : [];
      if (selectedEngines.length) {
        sql += ` AND r.engine IN (${selectedEngines.map(() => '?').join(', ')})`;
        params.push(...selectedEngines);
      }
      if (page?.until !== undefined) {
        sql += ' AND pr.captured_at <= ?';
        params.push(page.until);
      }
      if (page?.before) {
        const { captured_at, run_id, prompt_id, response_id } = page.before;
        if (response_id) {
          sql += ` AND (pr.captured_at < ? OR
            (pr.captured_at = ? AND (pr.run_id < ? OR
              (pr.run_id = ? AND (pr.prompt_id < ? OR
                (pr.prompt_id = ? AND pr.id < ?))))))`;
          params.push(captured_at, captured_at, run_id, run_id, prompt_id, prompt_id, response_id);
        } else {
          // Continue already-issued cursors using their original ordering scope.
          sql += ` AND (pr.captured_at < ? OR
            (pr.captured_at = ? AND (pr.run_id < ? OR
              (pr.run_id = ? AND pr.prompt_id < ?))))`;
          params.push(captured_at, captured_at, run_id, run_id, prompt_id);
        }
      }
      sql += ' ORDER BY pr.captured_at DESC, pr.run_id DESC, pr.prompt_id DESC, pr.id DESC LIMIT ?';
      params.push(page?.limit ?? 50);
      return sqlite.prepare(sql).all(...(params as never[])) as unknown as CitationRow[];
    },
  };
}
