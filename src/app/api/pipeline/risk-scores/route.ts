import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";
import { computeBulkRiskScores, type DealData } from "@/lib/ai/risk-scorer";
import { analyzePipelineRisks } from "@/lib/ai/risk-analyzer";
import { isAIEnabled } from "@/lib/ai/provider";
import {
  DEAL_FIELD_ALIASES,
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/pipeline/risk-scores?pipeline=X&owner=X&closeDateFrom=X&closeDateTo=X&createDateFrom=X&createDateTo=X
 *
 * Returns risk scores for all open deals, optionally filtered by the Pipeline
 * page's filter bar (pipeline/owner/close date/create date — same params as
 * risks/route.ts). Includes AI-generated summary if LLM is configured.
 */
export async function GET(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const pipelineFilter = url.searchParams.get("pipeline");
  const ownerFilter = url.searchParams.get("owner");
  const closeDateFrom = url.searchParams.get("closeDateFrom");
  const closeDateTo = url.searchParams.get("closeDateTo");
  const createDateFrom = url.searchParams.get("createDateFrom");
  const createDateTo = url.searchParams.get("createDateTo");
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "50"), 200);

  // Fetch open deals with stage history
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
  const extraClause = extraWhere.length > 0 ? ` AND ${extraWhere.join(" AND ")}` : "";

  const dealQuery = `
    SELECT co.hubspot_id, co.properties,
           co.properties->>'dealname' AS deal_name,
           ${dealAmountHomeCurrencySql("co")} AS amount,
           co.properties->>'dealstage' AS stage,
           co.properties->>'closedate' AS close_date,
           co.properties->>'hubspot_owner_id' AS owner_id,
           co.properties->>'pipeline' AS pipeline
    FROM crm_objects co
    WHERE co.org_id = $1
      AND co.object_type = 'deals'
      AND (co.properties->>'hs_is_closed' IS NULL OR co.properties->>'hs_is_closed' != 'true')${extraClause}
    LIMIT $${paramIdx}
  `;
  params.push(limit);

  const deals = await client.unsafe(dealQuery, params);

  // Fetch stage history for these deals
  const dealIds = deals.map((d) => d.hubspot_id as string);
  const stageHistory = dealIds.length > 0
    ? await client.unsafe(`
        SELECT deal_hubspot_id, from_stage_id, to_stage_id,
               from_stage_label, to_stage_label, changed_at
        FROM deal_stage_history
        WHERE org_id = $1 AND deal_hubspot_id = ANY($2)
        ORDER BY changed_at DESC
      `, [ctx.orgId, dealIds])
    : [];

  // Build DealData objects
  const historyByDeal = new Map<string, DealData["stageHistory"]>();
  for (const h of stageHistory) {
    const id = h.deal_hubspot_id as string;
    if (!historyByDeal.has(id)) historyByDeal.set(id, []);
    historyByDeal.get(id)!.push({
      fromStageId: h.from_stage_id as string | null,
      toStageId: h.to_stage_id as string,
      fromStageLabel: h.from_stage_label as string | null,
      toStageLabel: h.to_stage_label as string,
      changedAt: new Date(h.changed_at as string | Date).toISOString(),
    });
  }

  const dealDataList: DealData[] = deals.map((d) => {
    const history = historyByDeal.get(d.hubspot_id as string) || [];
    return {
      hubspotId: d.hubspot_id as string,
      dealName: (d.deal_name as string) || `Deal ${d.hubspot_id}`,
      amount: d.amount ? Number(d.amount) : null,
      stage: d.stage as string | null,
      closeDate: d.close_date as string | null,
      ownerId: d.owner_id as string | null,
      pipeline: d.pipeline as string | null,
      lastStageChangeAt: history.length > 0 ? history[0].changedAt : null,
      stageHistory: history,
      properties: (d.properties as Record<string, string | null>) || {},
    };
  });

  // Compute scores
  const scores = computeBulkRiskScores(dealDataList);

  // AI summary for top risks
  const topRisks = scores
    .filter((s) => s.level === "high" || s.level === "medium")
    .slice(0, 5)
    .map((s) => ({
      deal: dealDataList.find((d) => d.hubspotId === s.dealId)!,
      score: s,
    }))
    .filter((r) => r.deal);

  // Field-level RBAC: the AI narrative quotes deal names and amounts
  // verbatim, so fall back to the count-only summary when either field is
  // restricted for this role. Score rows are redacted below.
  const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
  const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);

  const pipelineSummary =
    hiddenFields.has("dealname") || hiddenFields.has("amount")
      ? {
          summary:
            topRisks.length > 0
              ? `${topRisks.length} at-risk deals identified.`
              : "No significant pipeline risks detected.",
          aiGenerated: false,
        }
      : await analyzePipelineRisks(topRisks);

  return NextResponse.json({
    scores: redactRecords(scores, hiddenFields, DEAL_FIELD_ALIASES),
    summary: pipelineSummary.summary,
    aiEnabled: isAIEnabled(),
    aiGenerated: pipelineSummary.aiGenerated,
    totalDeals: deals.length,
    riskBreakdown: {
      high: scores.filter((s) => s.level === "high").length,
      medium: scores.filter((s) => s.level === "medium").length,
      low: scores.filter((s) => s.level === "low").length,
    },
  });
}
