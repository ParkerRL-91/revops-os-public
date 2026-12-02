import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const now = new Date();
  const currentMonth = now.getMonth(); // 0-indexed
  const quarterIndex = Math.floor(currentMonth / 3);
  const quarterStart = new Date(now.getFullYear(), quarterIndex * 3, 1);
  const quarterEnd = new Date(now.getFullYear(), quarterIndex * 3 + 3, 0, 23, 59, 59, 999);
  const quarterLabel = `Q${quarterIndex + 1} ${now.getFullYear()}`;

  // Get closed-won deals this quarter
  const deals = await client.unsafe(
    `SELECT
       ${dealAmountHomeCurrencySql()} AS amount,
       properties->>'closedate' AS close_date
     FROM crm_objects
     WHERE org_id = $1
       AND object_type = 'deals'
       AND properties->>'hs_is_closed_won' = 'true'
       AND (properties->>'closedate')::timestamp >= $2
       AND (properties->>'closedate')::timestamp <= $3
     ORDER BY (properties->>'closedate')::timestamp ASC`,
    [ctx.orgId, quarterStart.toISOString(), quarterEnd.toISOString()]
  );

  // Get quota from goals table
  const quotaRows = await client.unsafe(
    `SELECT target_value
     FROM goals
     WHERE org_id = $1
       AND type = 'revenue'
       AND period_start <= $2
       AND period_end >= $3
     LIMIT 1`,
    [ctx.orgId, quarterEnd.toISOString(), quarterStart.toISOString()]
  );
  const quota = quotaRows.length > 0 ? Number(quotaRows[0].target_value) : 0;

  // Build weekly buckets
  const weeks: { weekStart: string; closedWon: number; quota: number }[] = [];
  const weekStartDate = new Date(quarterStart);
  // Align to Monday
  const dayOfWeek = weekStartDate.getDay();
  if (dayOfWeek !== 1) {
    weekStartDate.setDate(weekStartDate.getDate() - ((dayOfWeek + 6) % 7));
  }

  const weekBoundaries: Date[] = [];
  const temp = new Date(weekStartDate);
  while (temp <= quarterEnd) {
    weekBoundaries.push(new Date(temp));
    temp.setDate(temp.getDate() + 7);
  }
  // Add one more week boundary to capture the final partial week
  weekBoundaries.push(new Date(temp));

  const totalWeeks = weekBoundaries.length - 1;
  let cumulative = 0;

  for (let i = 0; i < totalWeeks; i++) {
    const wStart = weekBoundaries[i];
    const wEnd = new Date(weekBoundaries[i + 1].getTime() - 1);

    // Sum deals closed in this week
    for (const d of deals) {
      const cd = new Date(d.close_date);
      if (cd >= wStart && cd <= wEnd) {
        cumulative += Number(d.amount) || 0;
      }
    }

    weeks.push({
      weekStart: wStart.toISOString().split("T")[0],
      closedWon: cumulative,
      quota: totalWeeks > 0 ? Math.round((quota / totalWeeks) * (i + 1)) : 0,
    });
  }

  return NextResponse.json({
    quarter: quarterLabel,
    weeks,
    totalClosed: cumulative,
    quota,
  });
}
