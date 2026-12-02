import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import {
  computeWaterfallSegments,
  type SnapshotDeal,
} from "@/lib/pipeline/waterfall-diff";
import {
  DEAL_FIELD_ALIASES,
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/pipeline/waterfall
 *
 * Returns pipeline movement waterfall data comparing pipeline at two points in time.
 * Uses pipeline_snapshots when available, falls back to crm_objects live query.
 *
 * Query params:
 *   comparedDays: 7 | 30 | 90 | 365 (default: 30)
 *   startDate / endDate: explicit dates (YYYY-MM-DD), override comparedDays
 *   closeDateFrom / closeDateTo: optional close date filter
 *   pipeline: optional pipeline filter
 *   owner: optional owner filter
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);

  // Determine date range
  const explicitStart = searchParams.get("startDate");
  const explicitEnd = searchParams.get("endDate");

  let startDate: string;
  let endDate: string;
  let comparedDays: number;

  if (explicitStart && explicitEnd) {
    startDate = explicitStart;
    endDate = explicitEnd;
    comparedDays = Math.round(
      (new Date(endDate).getTime() - new Date(startDate).getTime()) /
        (24 * 60 * 60 * 1000)
    );
  } else {
    comparedDays = Math.min(
      Math.max(parseInt(searchParams.get("comparedDays") || "30", 10), 1),
      365
    );
    const now = new Date();
    endDate = now.toISOString().slice(0, 10);
    const cutoff = new Date(now.getTime() - comparedDays * 24 * 60 * 60 * 1000);
    startDate = cutoff.toISOString().slice(0, 10);
  }

  // Optional filters
  const pipelineFilter = searchParams.get("pipeline");
  const ownerFilter = searchParams.get("owner");
  const closeDateFrom = searchParams.get("closeDateFrom");
  const closeDateTo = searchParams.get("closeDateTo");
  const weighted = searchParams.get("weighted") === "true";

  try {
    // Build close date range option for waterfall diff
    const closeDateRange =
      closeDateFrom && closeDateTo
        ? { from: closeDateFrom, to: closeDateTo }
        : undefined;

    // Try snapshot-based approach first
    const snapshotResult = await trySnapshotBased(
      ctx.orgId,
      startDate,
      endDate,
      pipelineFilter,
      ownerFilter,
      closeDateRange,
      weighted
    );

    // Field-level RBAC: every segment carries per-deal drill-down rows
    // (name/amount/close date/stage), so redact them for this role. The
    // segment totals and counts are aggregates and stay intact.
    const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
    const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);
    const redactSegments = <
      R extends { segments: Record<string, { total: number; count: number; deals: unknown[] }> }
    >(result: R): R => ({
      ...result,
      segments: Object.fromEntries(
        Object.entries(result.segments).map(([key, segment]) => [
          key,
          {
            ...segment,
            deals: redactRecords(segment.deals as object[], hiddenFields, DEAL_FIELD_ALIASES),
          },
        ])
      ) as R["segments"],
    });

    if (snapshotResult) {
      return NextResponse.json({
        comparedDays,
        startDate,
        endDate,
        source: "snapshots",
        ...redactSegments(snapshotResult),
      });
    }

    // Fallback: live crm_objects query (original approach)
    const fallbackResult = await fallbackLiveQuery(
      ctx.orgId,
      startDate,
      comparedDays,
      searchParams,
      pipelineFilter,
      ownerFilter
    );

    return NextResponse.json({
      comparedDays,
      startDate,
      endDate,
      source: "live",
      ...redactSegments(fallbackResult),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to compute waterfall";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// ─── Snapshot-Based Approach ──────────────────────────────────────

async function trySnapshotBased(
  orgId: string,
  startDate: string,
  endDate: string,
  pipelineFilter: string | null,
  ownerFilter: string | null,
  closeDateRange?: { from: string; to: string },
  weighted?: boolean
): Promise<{
  startingValue: number;
  endingValue: number;
  segments: Record<string, { total: number; count: number; deals: unknown[] }>;
} | null> {
  // Build filter clause
  const params: (string | number | boolean | null)[] = [orgId, startDate, endDate];
  const extraWhere: string[] = [];
  let pIdx = 4;

  if (pipelineFilter) {
    extraWhere.push(`pipeline = $${pIdx}`);
    params.push(pipelineFilter);
    pIdx++;
  }
  if (ownerFilter) {
    extraWhere.push(`owner_id = $${pIdx}`);
    params.push(ownerFilter);
    pIdx++;
  }

  const extraClause =
    extraWhere.length > 0 ? " AND " + extraWhere.join(" AND ") : "";

  // Fetch both snapshots (cast dates to text to avoid timezone shifts from driver)
  const rows = await client.unsafe(
    `SELECT
      deal_id,
      snapshot_date::text AS snapshot_date,
      amount,
      stage,
      probability,
      owner_id,
      close_date::text AS close_date,
      pipeline,
      forecast_category,
      is_closed
    FROM pipeline_snapshots
    WHERE org_id = $1
      AND snapshot_date IN ($2, $3)
      ${extraClause}
    ORDER BY deal_id, snapshot_date`,
    params
  );

  // Verify both dates are present in the result — replaces the prior COUNT round-trip
  const distinctDates = new Set(rows.map((r) => r.snapshot_date as string));
  if (!distinctDates.has(startDate) || !distinctDates.has(endDate)) return null;

  // Also get deal names and next step from crm_objects
  const nameRows = await client.unsafe(
    `SELECT hubspot_id, properties->>'dealname' AS name, properties->>'hs_next_step' AS next_step
     FROM crm_objects
     WHERE org_id = $1 AND object_type = 'deals'`,
    [orgId]
  );
  const nameMap = new Map<string, string>();
  const nextStepMap = new Map<string, string>();
  for (const r of nameRows) {
    nameMap.set(r.hubspot_id as string, (r.name as string) || "Unnamed Deal");
    if (r.next_step) nextStepMap.set(r.hubspot_id as string, r.next_step as string);
  }

  // Split into start and end arrays
  const startSnap: SnapshotDeal[] = [];
  const endSnap: SnapshotDeal[] = [];

  for (const row of rows) {
    const deal: SnapshotDeal = {
      deal_id: row.deal_id as string,
      name: nameMap.get(row.deal_id as string) || "Unnamed Deal",
      amount: Number(row.amount) || 0,
      stage: row.stage as string | null,
      probability: row.probability != null ? Number(row.probability) : null,
      owner_id: row.owner_id as string | null,
      close_date: row.close_date as string | null,
      pipeline: row.pipeline as string | null,
      forecast_category: row.forecast_category as string | null,
      is_closed: row.is_closed === true || row.is_closed === "true",
      next_step: nextStepMap.get(row.deal_id as string) || null,
    };

    if ((row.snapshot_date as string) === startDate) {
      startSnap.push(deal);
    } else {
      endSnap.push(deal);
    }
  }

  return computeWaterfallSegments(startSnap, endSnap, { closeDateRange, weighted });
}

// ─── Fallback: Live Query (original approach) ────────────────────

async function fallbackLiveQuery(
  orgId: string,
  _startDate: string,
  comparedDays: number,
  searchParams: URLSearchParams,
  pipelineFilter: string | null,
  ownerFilter: string | null
) {
  const closeDateFrom = searchParams.get("closeDateFrom");
  const closeDateTo = searchParams.get("closeDateTo");

  // Build filter clauses for two param contexts:
  // - "withCutoff" queries use $1=orgId, $2=cutoffISO, then extra filters from $3+
  // - "noCutoff" queries use $1=orgId, then extra filters from $2+
  const extraParams: string[] = [];
  const extraWhereCutoff: string[] = [];
  const extraWhereNoCutoff: string[] = [];
  let pIdxCutoff = 3;
  let pIdxNoCutoff = 2;

  if (closeDateFrom) {
    extraWhereCutoff.push(`(properties->>'closedate')::timestamptz >= $${pIdxCutoff}::timestamptz`);
    extraWhereNoCutoff.push(`(properties->>'closedate')::timestamptz >= $${pIdxNoCutoff}::timestamptz`);
    extraParams.push(closeDateFrom);
    pIdxCutoff++; pIdxNoCutoff++;
  }
  if (closeDateTo) {
    extraWhereCutoff.push(`(properties->>'closedate')::timestamptz <= $${pIdxCutoff}::timestamptz`);
    extraWhereNoCutoff.push(`(properties->>'closedate')::timestamptz <= $${pIdxNoCutoff}::timestamptz`);
    extraParams.push(closeDateTo);
    pIdxCutoff++; pIdxNoCutoff++;
  }
  if (pipelineFilter) {
    extraWhereCutoff.push(`properties->>'pipeline' = $${pIdxCutoff}`);
    extraWhereNoCutoff.push(`properties->>'pipeline' = $${pIdxNoCutoff}`);
    extraParams.push(pipelineFilter);
    pIdxCutoff++; pIdxNoCutoff++;
  }
  if (ownerFilter) {
    extraWhereCutoff.push(`properties->>'hubspot_owner_id' = $${pIdxCutoff}`);
    extraWhereNoCutoff.push(`properties->>'hubspot_owner_id' = $${pIdxNoCutoff}`);
    extraParams.push(ownerFilter);
    pIdxCutoff++; pIdxNoCutoff++;
  }

  const extraClause =
    extraWhereCutoff.length > 0 ? ` AND ${extraWhereCutoff.join(" AND ")}` : "";
  const extraClauseNoCutoff =
    extraWhereNoCutoff.length > 0 ? ` AND ${extraWhereNoCutoff.join(" AND ")}` : "";

  const now = new Date();
  const cutoffDate = new Date(
    now.getTime() - comparedDays * 24 * 60 * 60 * 1000
  );
  const cutoffISO = cutoffDate.toISOString();

  const openDealFilter = `
    org_id = $1
    AND object_type = 'deals'
    AND (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true')
    AND NULLIF(properties->>'amount', '')::numeric > 0
  `;

  const startResult = await client.unsafe(
    `SELECT COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total,
      COUNT(*) AS count
     FROM crm_objects
     WHERE org_id = $1
       AND object_type = 'deals'
       AND NULLIF(properties->>'amount', '')::numeric > 0
       AND first_synced_at <= $2
       AND (
         (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true')
         OR (properties->>'hs_is_closed' = 'true' AND last_modified_at > $2)
       )
       ${extraClause}`,
    [orgId, cutoffISO, ...extraParams]
  );

  const endResult = await client.unsafe(
    `SELECT COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total,
      COUNT(*) AS count
     FROM crm_objects
     WHERE ${openDealFilter}${extraClauseNoCutoff}`,
    [orgId, ...extraParams]
  );

  // seg_total/seg_count are window aggregates over the FULL match set,
  // computed before LIMIT truncates the drill-down list — segment totals
  // must not be a sum of only the top-100 rows.
  const newDealsResult = await client.unsafe(
    `SELECT hubspot_id, properties->>'dealname' AS name,
      ${dealAmountHomeCurrencySql()} AS amount,
      properties->>'closedate' AS close_date,
      properties->>'dealstage' AS stage,
      properties->>'hs_next_step' AS next_step,
      SUM(${dealAmountHomeCurrencySql()}) OVER () AS seg_total,
      COUNT(*) OVER () AS seg_count
     FROM crm_objects
     WHERE ${openDealFilter}
       AND first_synced_at > $2
       ${extraClause}
     ORDER BY NULLIF(properties->>'amount', '')::numeric DESC
     LIMIT 100`,
    [orgId, cutoffISO, ...extraParams]
  );

  const wonDealsResult = await client.unsafe(
    `SELECT hubspot_id, properties->>'dealname' AS name,
      ${dealAmountHomeCurrencySql()} AS amount,
      properties->>'closedate' AS close_date,
      properties->>'dealstage' AS stage,
      properties->>'hs_next_step' AS next_step,
      SUM(${dealAmountHomeCurrencySql()}) OVER () AS seg_total,
      COUNT(*) OVER () AS seg_count
     FROM crm_objects
     WHERE org_id = $1
       AND object_type = 'deals'
       AND properties->>'hs_is_closed_won' = 'true'
       AND last_modified_at > $2
       AND NULLIF(properties->>'amount', '')::numeric > 0
       ${extraClause}
     ORDER BY NULLIF(properties->>'amount', '')::numeric DESC
     LIMIT 100`,
    [orgId, cutoffISO, ...extraParams]
  );

  const lostDealsResult = await client.unsafe(
    `SELECT hubspot_id, properties->>'dealname' AS name,
      ${dealAmountHomeCurrencySql()} AS amount,
      properties->>'closedate' AS close_date,
      properties->>'dealstage' AS stage,
      properties->>'hs_next_step' AS next_step,
      SUM(${dealAmountHomeCurrencySql()}) OVER () AS seg_total,
      COUNT(*) OVER () AS seg_count
     FROM crm_objects
     WHERE org_id = $1
       AND object_type = 'deals'
       AND properties->>'hs_is_closed' = 'true'
       AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')
       AND last_modified_at > $2
       AND NULLIF(properties->>'amount', '')::numeric > 0
       ${extraClause}
     ORDER BY NULLIF(properties->>'amount', '')::numeric DESC
     LIMIT 100`,
    [orgId, cutoffISO, ...extraParams]
  );

  const rd = (n: number) => Math.round(Number(n) * 100) / 100;

  const mapDeal = (d: Record<string, unknown>) => ({
    id: d.hubspot_id as string,
    name: (d.name as string) || "Unnamed Deal",
    amount: rd(Number(d.amount) || 0),
    closeDate: d.close_date as string | null,
    stage: d.stage as string | null,
    nextStep: (d.next_step as string) || null,
  });

  const newDeals = newDealsResult.map(mapDeal);
  const wonDeals = wonDealsResult.map(mapDeal);
  const lostDeals = lostDealsResult.map(mapDeal);

  const segTotal = (rows: Record<string, unknown>[]) =>
    rows.length > 0 ? Number(rows[0].seg_total) || 0 : 0;
  const segCount = (rows: Record<string, unknown>[]) =>
    rows.length > 0 ? Number(rows[0].seg_count) || 0 : 0;

  const newTotal = segTotal(newDealsResult);
  const wonTotal = segTotal(wonDealsResult);
  const lostTotal = segTotal(lostDealsResult);

  const startingValue = rd(Number(startResult[0]?.total) || 0);
  const endingValue = rd(Number(endResult[0]?.total) || 0);

  // Return in the new 7-segment format, with empty segments for movements
  // we can't detect without snapshots
  const empty = { total: 0, count: 0, deals: [] };

  return {
    startingValue,
    endingValue,
    segments: {
      created: {
        total: rd(newTotal),
        count: segCount(newDealsResult),
        deals: newDeals,
      },
      pulledIn: empty,
      valueIncreased: empty,
      pushedOut: empty,
      valueDecreased: empty,
      won: {
        total: rd(wonTotal),
        count: segCount(wonDealsResult),
        deals: wonDeals,
      },
      lost: {
        total: rd(lostTotal),
        count: segCount(lostDealsResult),
        deals: lostDeals,
      },
    },
  };
}
