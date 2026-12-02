import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import {
  DEAL_FIELD_ALIASES,
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/**
 * GET /api/activity/cold-deals — deals with no property modification in N days.
 *
 * Query params:
 *   days     - stale threshold in days (default 30)
 *   pipeline - optional pipeline ID filter
 *   limit    - max rows (default 50)
 *
 * Returns:
 *   deals - [{ hubspotId, dealname, amount, pipeline, dealstage, ownerId, lastModified, daysSinceModified }]
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const days = Math.max(1, Number(url.searchParams.get("days")) || 30);
  const pipeline = url.searchParams.get("pipeline");
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 50));

  const conditions = [
    `org_id = $1`,
    `object_type = 'deals'`,
    `last_modified_at < NOW() - INTERVAL '${days} days'`,
    // Only open deals — exclude closed-won and closed-lost
    `properties->>'dealstage' NOT IN ('closedwon','closedlost')`,
  ];
  const params: string[] = [ctx.orgId];
  let paramIdx = 2;

  if (pipeline) {
    conditions.push(`properties->>'pipeline' = $${paramIdx}`);
    params.push(pipeline);
    paramIdx++;
  }

  const where = conditions.join(" AND ");

  try {
    const rows = await client.unsafe(
      `SELECT hubspot_id,
              properties->>'dealname' AS dealname,
              ${dealAmountHomeCurrencySql()} AS amount,
              properties->>'pipeline' AS pipeline,
              properties->>'dealstage' AS dealstage,
              properties->>'hubspot_owner_id' AS owner_id,
              last_modified_at,
              EXTRACT(DAY FROM NOW() - last_modified_at)::int AS days_since_modified
       FROM crm_objects
       WHERE ${where}
       ORDER BY last_modified_at ASC
       LIMIT $${paramIdx}`,
      [...params, String(limit)]
    );

    const deals = rows.map((r) => ({
      hubspotId: r.hubspot_id,
      dealname: r.dealname || "Untitled Deal",
      amount: Number(r.amount) || 0,
      pipeline: r.pipeline,
      dealstage: r.dealstage,
      ownerId: r.owner_id,
      lastModified: r.last_modified_at,
      daysSinceModified: r.days_since_modified,
    }));

    // Field-level RBAC: strip restricted deal fields for this role.
    const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
    const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);

    return NextResponse.json({
      deals: redactRecords(deals, hiddenFields, DEAL_FIELD_ALIASES),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[activity/cold-deals] Failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
