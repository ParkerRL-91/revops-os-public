import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { scorePipeline } from "@/lib/pipeline/deal-health";
import {
  DEAL_FIELD_ALIASES,
  getScopedFieldVisibility,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/pipeline/deal-health?threshold=60&pipeline=...&owner=...&closeDateFrom=...&closeDateTo=...&createDateFrom=...&createDateTo=...
 *
 * Returns all open deals with health scores, sorted by score ascending (worst first).
 * Optional threshold filter returns only at-risk deals below the given score.
 * Optional pipeline/owner/date filters match the Pipeline page's filter bar.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const thresholdParam = searchParams.get("threshold");

  try {
    let results = await scorePipeline(ctx.orgId, {
      pipeline: searchParams.get("pipeline") ?? undefined,
      owner: searchParams.get("owner") ?? undefined,
      closeDateFrom: searchParams.get("closeDateFrom") ?? undefined,
      closeDateTo: searchParams.get("closeDateTo") ?? undefined,
      createDateFrom: searchParams.get("createDateFrom") ?? undefined,
      createDateTo: searchParams.get("createDateTo") ?? undefined,
    });

    // Filter by threshold if provided
    if (thresholdParam) {
      const threshold = Number(thresholdParam);
      if (!isNaN(threshold)) {
        results = results.filter((d) => d.score < threshold);
      }
    }

    const deals = results.map((d) => ({
      ...d,
      hubspotUrl: ctx.hubId ? `https://app.hubspot.com/contacts/${ctx.hubId}/deal/${d.dealHubspotId}` : null,
    }));

    // Field-level RBAC: strip restricted deal fields from the per-deal rows.
    const dealVisibility = await getScopedFieldVisibility(ctx.orgId, "deals");
    const hiddenFields = hiddenFieldsForRole(dealVisibility, ctx.role);

    return NextResponse.json({
      deals: redactRecords(deals, hiddenFields, DEAL_FIELD_ALIASES),
      summary: {
        total: results.length,
        green: results.filter((d) => d.rating === "green").length,
        amber: results.filter((d) => d.rating === "amber").length,
        red: results.filter((d) => d.rating === "red").length,
        avgScore: results.length > 0
          ? Math.round(results.reduce((s, d) => s + d.score, 0) / results.length)
          : 0,
      },
    });
  } catch (err) {
    console.error("Deal health scoring failed:", err);
    return NextResponse.json(
      { error: "Failed to compute deal health scores" },
      { status: 500 }
    );
  }
}
