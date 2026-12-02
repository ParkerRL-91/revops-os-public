import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, client, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { buildOwnerFilter, calculateGoalPercentage } from "@/lib/goals/progress";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const goals = await db.query.goals.findMany({
      where: eq(schema.goals.orgId, ctx.orgId),
    });

    const progress = await Promise.all(
      goals.map(async (goal) => {
        let currentValue = 0;
        const periodStart = goal.periodStart
          ? new Date(goal.periodStart).toISOString()
          : new Date(0).toISOString();
        const periodEnd = goal.periodEnd
          ? new Date(goal.periodEnd).toISOString()
          : new Date().toISOString();

        const ownerFilter = buildOwnerFilter(goal.ownerId, 4);

        switch (goal.type) {
          case "revenue": {
            // Sum amount for closed-won deals within the goal period
            const rows = await client.unsafe(
              `SELECT COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total
               FROM crm_objects
               WHERE org_id = $1
                 AND object_type = 'deals'
                 AND properties->>'hs_is_closed_won' = 'true'
                 AND (properties->>'closedate') >= $2
                 AND (properties->>'closedate') <= $3
                 ${ownerFilter.clause}`,
              [ctx.orgId, periodStart, periodEnd, ...ownerFilter.params]
            );
            currentValue = Number(rows[0]?.total ?? 0);
            break;
          }
          case "pipeline": {
            // Sum amount for open deals projected to close within the goal period
            const rows = await client.unsafe(
              `SELECT COALESCE(SUM(${dealAmountHomeCurrencySql()}), 0) AS total
               FROM crm_objects
               WHERE org_id = $1
                 AND object_type = 'deals'
                 AND (properties->>'hs_is_closed' IS NULL OR properties->>'hs_is_closed' != 'true')
                 AND (properties->>'closedate') >= $2
                 AND (properties->>'closedate') <= $3
                 ${ownerFilter.clause}`,
              [ctx.orgId, periodStart, periodEnd, ...ownerFilter.params]
            );
            currentValue = Number(rows[0]?.total ?? 0);
            break;
          }
          case "activity": {
            // Count deals created within the period. Labeled "New Deals Created"
            // in the UI — this is not calls/emails/tasks activity data.
            const rows = await client.unsafe(
              `SELECT COUNT(*)::int AS total
               FROM crm_objects
               WHERE org_id = $1
                 AND object_type = 'deals'
                 AND (properties->>'createdate') >= $2
                 AND (properties->>'createdate') <= $3
                 ${ownerFilter.clause}`,
              [ctx.orgId, periodStart, periodEnd, ...ownerFilter.params]
            );
            currentValue = Number(rows[0]?.total ?? 0);
            break;
          }
          case "meetings": {
            // Count contacts created within the period. Labeled "New Contacts
            // Created" in the UI — this is not meeting-event data.
            const rows = await client.unsafe(
              `SELECT COUNT(*)::int AS total
               FROM crm_objects
               WHERE org_id = $1
                 AND object_type = 'contacts'
                 AND (properties->>'createdate') >= $2
                 AND (properties->>'createdate') <= $3
                 ${ownerFilter.clause}`,
              [ctx.orgId, periodStart, periodEnd, ...ownerFilter.params]
            );
            currentValue = Number(rows[0]?.total ?? 0);
            break;
          }
        }

        const targetValue = Number(goal.targetValue);
        const percentage = calculateGoalPercentage(currentValue, targetValue);

        return {
          goalId: goal.id,
          currentValue,
          targetValue,
          percentage,
        };
      })
    );

    return NextResponse.json({ progress });
  } catch (e) {
    console.error("Failed to calculate goal progress:", e);
    return NextResponse.json(
      { error: "Failed to calculate progress" },
      { status: 500 }
    );
  }
}
