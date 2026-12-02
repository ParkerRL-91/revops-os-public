import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/dashboard/revenue-bridge
 *
 * Returns the pipeline-to-revenue bridge:
 *   Pipeline (open weighted) → Bookings (closed this period) → Recognized → Deferred
 *
 * Query params:
 *   period: "month" | "quarter" | "year" (default: quarter)
 *   closeDateFrom / closeDateTo: optional date range override
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const period = url.searchParams.get("period") || "quarter";

  try {
    const now = new Date();
    let periodStart: Date;
    let periodEnd: Date;

    // Check for explicit date overrides from analytics page filters
    const closeDateFrom = url.searchParams.get("closeDateFrom");
    const closeDateTo = url.searchParams.get("closeDateTo");

    if (closeDateFrom && closeDateTo) {
      periodStart = new Date(closeDateFrom);
      periodEnd = new Date(closeDateTo);
    } else {
      if (period === "month") {
        periodStart = new Date(now.getFullYear(), now.getMonth(), 1);
        periodEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
      } else if (period === "year") {
        periodStart = new Date(now.getFullYear(), 0, 1);
        periodEnd = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
      } else {
        // Quarter
        const q = Math.floor(now.getMonth() / 3);
        periodStart = new Date(now.getFullYear(), q * 3, 1);
        periodEnd = new Date(now.getFullYear(), q * 3 + 3, 0, 23, 59, 59, 999);
      }
    }

    const startISO = periodStart.toISOString();
    const endISO = periodEnd.toISOString();

    // 1. Pipeline: open deals weighted by probability
    const pipelineResult = await client.unsafe(
      `SELECT COALESCE(SUM(
         ${dealAmountHomeCurrencySql()} *
         COALESCE(
           CASE
             WHEN NULLIF(properties->>'hs_deal_stage_probability', '')::numeric > 1
             THEN NULLIF(properties->>'hs_deal_stage_probability', '')::numeric / 100
             ELSE NULLIF(properties->>'hs_deal_stage_probability', '')::numeric
           END, 0)
       ), 0) AS weighted_pipeline,
       COUNT(*) AS deal_count
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')
         AND (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true')
         AND NULLIF(properties->>'amount', '')::numeric > 0`,
      [ctx.orgId]
    );

    // 2. Bookings: closed-won deals within the period
    const bookingsResult = await client.unsafe(
      `SELECT COALESCE(SUM(
         ${dealAmountHomeCurrencySql()}
       ), 0) AS bookings,
       COUNT(*) AS deal_count
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'deals'
         AND properties->>'hs_is_closed_won' = 'true'
         AND (properties->>'closedate')::timestamp >= $2::timestamp
         AND (properties->>'closedate')::timestamp <= $3::timestamp`,
      [ctx.orgId, startISO, endISO]
    );

    // 3. Recognized & Deferred from rev-rec schedules — filtered to period months
    // Extract the month range for the period (YYYY-MM format)
    const startMonth = `${periodStart.getFullYear()}-${String(periodStart.getMonth() + 1).padStart(2, "0")}`;
    const endMonth = `${periodEnd.getFullYear()}-${String(periodEnd.getMonth() + 1).padStart(2, "0")}`;

    const revRecResult = await client.unsafe(
      `SELECT
         COALESCE(SUM(CASE WHEN (alloc->>'recognized')::boolean THEN (alloc->>'amount')::numeric ELSE 0 END), 0) AS recognized,
         COALESCE(SUM(CASE WHEN NOT (alloc->>'recognized')::boolean THEN (alloc->>'amount')::numeric ELSE 0 END), 0) AS deferred
       FROM rev_rec_schedules,
            jsonb_array_elements(monthly_schedule) AS alloc
       WHERE org_id = $1
         AND status IN ('active', 'projected')
         AND alloc->>'month' >= $2
         AND alloc->>'month' <= $3`,
      [ctx.orgId, startMonth, endMonth]
    );

    const round = (n: number) => Math.round(Number(n) * 100) / 100;

    return NextResponse.json({
      period,
      periodStart: startISO,
      periodEnd: endISO,
      pipeline: {
        weightedValue: round(pipelineResult[0]?.weighted_pipeline ?? 0),
        dealCount: Number(pipelineResult[0]?.deal_count ?? 0),
      },
      bookings: {
        value: round(bookingsResult[0]?.bookings ?? 0),
        dealCount: Number(bookingsResult[0]?.deal_count ?? 0),
      },
      recognized: {
        value: round(revRecResult[0]?.recognized ?? 0),
      },
      deferred: {
        value: round(revRecResult[0]?.deferred ?? 0),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to compute revenue bridge";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
