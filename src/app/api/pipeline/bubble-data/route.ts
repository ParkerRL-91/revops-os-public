import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import {
  DEAL_FIELD_ALIASES,
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";

// GET /api/pipeline/bubble-data?pipeline=...&owner=... — return deal data formatted for bubble chart
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const pipelineFilter = searchParams.get("pipeline");
  const ownerFilter = searchParams.get("owner");

  const extraWhere: string[] = [];
  const params: (string | number)[] = [ctx.orgId];
  let paramIdx = 2;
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

  // Get open deals with stage history to compute daysInStage
  const deals = await client.unsafe(
    `SELECT
      co.id,
      co.hubspot_id,
      co.properties->>'dealname' AS name,
      ${dealAmountHomeCurrencySql("co")} AS amount,
      co.properties->>'dealstage' AS stage,
      (CASE
        WHEN COALESCE(NULLIF(co.properties->>'hs_deal_stage_probability', '')::numeric, 0) > 1
        THEN COALESCE(NULLIF(co.properties->>'hs_deal_stage_probability', '')::numeric, 0)
        ELSE COALESCE(NULLIF(co.properties->>'hs_deal_stage_probability', '')::numeric, 0) * 100
      END) AS probability,
      co.properties->>'hubspot_owner_id' AS owner,
      (
        SELECT EXTRACT(DAY FROM NOW() - MAX(dsh.changed_at))
        FROM deal_stage_history dsh
        WHERE dsh.org_id = co.org_id
          AND dsh.deal_hubspot_id = co.hubspot_id
      ) AS days_in_stage
    FROM crm_objects co
    WHERE co.org_id = $1
      AND co.object_type = 'deals'
      AND (co.properties->>'hs_is_closed' IS NULL OR co.properties->>'hs_is_closed' != 'true')${extraClause}
    ORDER BY amount DESC`,
    params
  );

  const formatted = deals.map((d) => ({
    id: d.id,
    hubspotId: d.hubspot_id,
    name: d.name,
    amount: Number(d.amount),
    stage: d.stage,
    probability: Number(d.probability),
    // null = no deal_stage_history row yet (unknown, not "just entered stage"
    // — see the same convention fixed in risk-flags.ts/deal-health.ts).
    daysInStage: d.days_in_stage === null ? null : Number(d.days_in_stage),
    owner: d.owner,
  }));

  // Field-level RBAC: strip restricted deal fields for this role.
  const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
  const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);

  return NextResponse.json({
    deals: redactRecords(formatted, hiddenFields, DEAL_FIELD_ALIASES),
  });
}
