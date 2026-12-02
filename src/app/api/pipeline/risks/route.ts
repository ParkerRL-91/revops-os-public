import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import { getStageBenchmarks } from "@/lib/pipeline/stage-velocity";
import { isStale, compareRiskUrgency } from "@/lib/pipeline/risk-flags";
import { computeRiskVerdict, type RiskVerdict } from "@/lib/pipeline/risk-verdict";
import {
  DEAL_FIELD_ALIASES,
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const closeDateFrom = searchParams.get("closeDateFrom");
  const closeDateTo = searchParams.get("closeDateTo");
  const createDateFrom = searchParams.get("createDateFrom");
  const createDateTo = searchParams.get("createDateTo");
  const pipelineFilter = searchParams.get("pipeline");
  const ownerFilter = searchParams.get("owner");

  const now = new Date();

  // Build optional WHERE clauses matching the Pipeline page's filter bar
  // (same params as /api/pipeline/movement).
  const extraWhere: string[] = [];
  const params: (string | number)[] = [ctx.orgId];
  let paramIdx = 2;

  if (closeDateFrom) {
    extraWhere.push(`(co.properties->>'closedate')::timestamptz >= $${paramIdx}::timestamptz`);
    params.push(closeDateFrom);
    paramIdx++;
  }
  if (closeDateTo) {
    extraWhere.push(`(co.properties->>'closedate')::timestamptz <= $${paramIdx}::timestamptz`);
    params.push(closeDateTo);
    paramIdx++;
  }
  if (createDateFrom) {
    extraWhere.push(`(co.properties->>'createdate')::timestamptz >= $${paramIdx}::timestamptz`);
    params.push(createDateFrom);
    paramIdx++;
  }
  if (createDateTo) {
    extraWhere.push(`(co.properties->>'createdate')::timestamptz <= $${paramIdx}::timestamptz`);
    params.push(createDateTo);
    paramIdx++;
  }
  if (pipelineFilter) {
    extraWhere.push(`co.properties->>'pipeline' = $${paramIdx}`);
    params.push(pipelineFilter);
    paramIdx++;
  }
  if (ownerFilter) {
    extraWhere.push(`co.properties->>'hubspot_owner_id' = $${paramIdx}`);
    params.push(ownerFilter);
    paramIdx++;
  }
  const extraClause = extraWhere.length > 0 ? ` AND ${extraWhere.join(" AND ")}` : "";

  const [deals, benchmarks, dealVisibility] = await Promise.all([
    client.unsafe(
      `SELECT
         co.hubspot_id,
         co.properties->>'dealname' AS deal_name,
         ${dealAmountHomeCurrencySql("co")} AS amount,
         co.properties->>'dealstage' AS stage,
         co.properties->>'closedate' AS close_date,
         dsh.latest_changed_at,
         dsh.to_stage_id
       FROM crm_objects co
       LEFT JOIN LATERAL (
         SELECT changed_at AS latest_changed_at, to_stage_id
         FROM deal_stage_history
         WHERE org_id = $1 AND deal_hubspot_id = co.hubspot_id
         ORDER BY changed_at DESC
         LIMIT 1
       ) dsh ON true
       WHERE co.org_id = $1
         AND co.object_type = 'deals'
         AND (co.properties->>'hs_is_closed' IS NULL OR co.properties->>'hs_is_closed' != 'true')${extraClause}`,
      params
    ),
    getStageBenchmarks(ctx.orgId, pipelineFilter ?? undefined),
    getScopedFieldVisibility(ctx.orgId, "deals"),
  ]);
  const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);

  // Close-date push counts for the canonical verdict's "pushed repeatedly"
  // signal — same source/shape as deal-health.ts's Close Date Stability
  // component (property_change_log, closedate increases only).
  const dealIds = deals.map((d) => d.hubspot_id as string);
  const pushCountRows = dealIds.length > 0
    ? await client.unsafe<Array<{ hubspot_id: string; push_count: string }>>(
        `SELECT hubspot_id, COUNT(*) AS push_count
         FROM property_change_log
         WHERE org_id = $1
           AND object_type = 'deals'
           AND hubspot_id = ANY($2)
           AND property_name = 'closedate'
           AND new_value > old_value
         GROUP BY hubspot_id`,
        [ctx.orgId, dealIds]
      )
    : [];
  const pushCountMap: Record<string, number> = {};
  for (const r of pushCountRows) {
    pushCountMap[r.hubspot_id] = Number(r.push_count) || 0;
  }

  const result: Array<{
    hubspotId: string;
    dealName: string | null;
    amount: number;
    stage: string | null;
    closeDate: string | null;
    flags: string[];
    daysInStage: number | null;
    hubspotUrl: string | null;
    verdict: RiskVerdict;
  }> = [];
  let staleCount = 0;
  let slippedCount = 0;
  let noCloseDateCount = 0;
  let noStageHistoryCount = 0;
  let valueAtRisk = 0;

  for (const d of deals) {
    const flags: string[] = [];

    const latestChange = d.latest_changed_at
      ? new Date(d.latest_changed_at)
      : null;
    // No deal_stage_history row is unknown/neutral, not "just changed stage"
    // (999-day fallback) or "changed today" (0-day fallback). Surfaced as its
    // own informational flag rather than folded into "stale".
    const daysInStage = latestChange
      ? Math.floor((now.getTime() - latestChange.getTime()) / (1000 * 60 * 60 * 24))
      : null;

    if (daysInStage === null) {
      flags.push("no_stage_history");
      noStageHistoryCount++;
    }

    // "Stale" reuses the same per-stage benchmark + 1.5x multiplier as the
    // Stage Velocity tab's "Stuck" classification — one definition of "too long
    // in this stage" across the Pipeline page. Falls back to a flat 14-day rule
    // only when the stage has no benchmark history yet. isStale() returns false
    // for daysInStage === null (unknown stage age is never "stale").
    const benchmarkDays = d.to_stage_id ? benchmarks[d.to_stage_id] ?? null : null;

    if (isStale(daysInStage, benchmarkDays)) {
      flags.push("stale");
      staleCount++;
    }

    const closeDate = d.close_date ? new Date(d.close_date) : null;
    const closeDatePassed = !!(closeDate && closeDate < now);
    if (closeDatePassed) {
      flags.push("slipped");
      slippedCount++;
    }

    const missingCloseDate = !d.close_date || d.close_date.trim() === "";
    if (missingCloseDate) {
      flags.push("no_close_date");
      noCloseDateCount++;
    }

    // Canonical headline verdict (P2.1) — the same signals as this
    // lens's own flags, plus close-date push count. Deal Health's score isn't
    // available here without re-running scorePipeline's full query set, so
    // healthScore is left null; the verdict still fires on stale/close-date/
    // push signals, and the Deal Health panel supplies its own healthScore
    // when computing the verdict for its rows.
    const verdict = computeRiskVerdict({
      daysInStage,
      benchmarkDays,
      closeDatePassed,
      missingCloseDate,
      closeDatePushCount: pushCountMap[d.hubspot_id as string] ?? 0,
      healthScore: null,
    });

    if (verdict.atRisk) {
      valueAtRisk += Number(d.amount) || 0;
    }

    result.push({
      hubspotId: d.hubspot_id as string,
      dealName: d.deal_name as string | null,
      amount: Number(d.amount) || 0,
      stage: d.stage as string | null,
      closeDate: (d.close_date as string | null) || null,
      flags,
      daysInStage,
      hubspotUrl: ctx.hubId ? `https://app.hubspot.com/contacts/${ctx.hubId}/deal/${d.hubspot_id}` : null,
      verdict,
    });
  }

  // Default sort: most urgent first — more risk flags, then longer in stage.
  // Gives the Risks tab a "this week's most pressing deals" ordering instead
  // of arbitrary DB row order. The canonical verdict decides list membership;
  // "no_stage_history" alone never qualifies a deal (see computeRiskVerdict).
  const atRiskDeals = result
    .filter((d) => d.verdict.atRisk)
    .sort(compareRiskUrgency);

  return NextResponse.json({
    // Field-level RBAC: strip restricted deal fields for this role before
    // the per-deal rows leave the server. Summary aggregates stay intact.
    deals: redactRecords(atRiskDeals, hiddenFields, DEAL_FIELD_ALIASES),
    summary: {
      staleCount,
      slippedCount,
      noCloseDateCount,
      noStageHistoryCount,
      totalAtRisk: atRiskDeals.length,
      valueAtRisk,
    },
  });
}
