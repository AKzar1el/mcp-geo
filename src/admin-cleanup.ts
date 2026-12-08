import { hasRequiredIdentifier } from './core/admin-run-input.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

interface CleanupCounts {
  total_deleted: number;
  per_engine: Record<string, number>;
}

// One-shot cleanup of legacy polluted prompt_responses rows. New writes
// (post-0004-migration) use status='failed' instead of writing
// raw_response='ERROR: ...' — those rows are NOT touched here, since
// scoring already excludes them via the status filter.
export async function handleAdminCleanupFailedRuns(
  request: Request,
  db: D1Database,
): Promise<Response> {
  // Only an explicit empty JSON object opts into cleanup across every brand.
  // A missing, malformed, or misspelled filter must never widen deletion scope.
  const body: unknown = await request.json().catch(() => null);
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ error: 'Expected a JSON object; use {} for all brands' }, 400);
  }
  if (Object.keys(body).some((key) => key !== 'brand_id')) {
    return jsonResponse({ error: 'Only brand_id may be supplied' }, 400);
  }
  let brandId: string | undefined;
  if ('brand_id' in body) {
    if (!hasRequiredIdentifier(body.brand_id)) {
      return jsonResponse({ error: 'brand_id must be a nonempty string when supplied' }, 400);
    }
    brandId = body.brand_id;
  }

  const baseWhere =
    `(raw_response LIKE '%Too many subrequests%'
      OR raw_response LIKE 'ERROR:%'
      OR (raw_response = '' AND status = 'ok'))`;

  let countSql = `SELECT engine, COUNT(*) AS n FROM prompt_responses WHERE ${baseWhere}`;
  let deleteSql = `DELETE FROM prompt_responses WHERE ${baseWhere}`;
  const params: unknown[] = [];
  if (brandId) {
    const brandClause =
      ' AND prompt_id IN (SELECT id FROM prompts WHERE brand_id = ?)';
    countSql += brandClause;
    deleteSql += brandClause;
    params.push(brandId);
  }
  countSql += ' GROUP BY engine';

  // Count and delete in the same transaction so concurrent writes cannot
  // make the reported per-engine counts disagree with the deleted rows.
  const [{ results }] = await db.batch<{ engine: string; n: number }>([
    db.prepare(countSql).bind(...params),
    db.prepare(deleteSql).bind(...params),
  ]);
  const counts: CleanupCounts = { total_deleted: 0, per_engine: {} };
  for (const row of results ?? []) {
    counts.per_engine[row.engine] = Number(row.n);
    counts.total_deleted += Number(row.n);
  }

  return jsonResponse({
    cleaned: true,
    brand_id: brandId ?? null,
    ...counts,
  });
}
