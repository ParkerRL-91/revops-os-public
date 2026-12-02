import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import {
  getSlippingDeals,
  getDealPushHistory,
} from "@/lib/pipeline/slipping-deals";
import {
  DEAL_FIELD_ALIASES,
  getScopedVisibilityMap,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/pipeline/slipping-deals?minPushes=2&pushedWithinDays=30&pipeline=...&owner=...&closeDateFrom=...&closeDateTo=...&createDateFrom=...&createDateTo=...
 *
 * Returns slipping deals (close date pushed) with summary stats.
 * Optional pipeline/owner/date filters match the Pipeline page's filter bar.
 * Optional: ?dealId=xxx to get push history for a single deal.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);

  // Field-level RBAC: both response modes carry per-deal property values.
  const visibility = await getScopedVisibilityMap(ctx.orgId, ["deals", "companies"]);
  const hiddenDealFields = hiddenFieldsForRole(visibility.deals, ctx.role);
  const hiddenCompanyFields = hiddenFieldsForRole(visibility.companies, ctx.role);

  // Single-deal push history mode
  const dealId = searchParams.get("dealId");
  if (dealId) {
    try {
      const history = await getDealPushHistory(ctx.orgId, dealId);
      return NextResponse.json({
        dealId,
        history: redactRecords(history, hiddenDealFields, DEAL_FIELD_ALIASES),
      });
    } catch (e) {
      console.error("Deal push history error:", e);
      return NextResponse.json(
        { error: "Failed to load push history" },
        { status: 500 }
      );
    }
  }

  // Full slipping deals list
  const minPushes = parseInt(searchParams.get("minPushes") ?? "1", 10);
  const pushedWithinDaysStr = searchParams.get("pushedWithinDays");
  const pushedWithinDays = pushedWithinDaysStr
    ? parseInt(pushedWithinDaysStr, 10)
    : undefined;

  try {
    const result = await getSlippingDeals({
      orgId: ctx.orgId,
      minPushes: isNaN(minPushes) ? 1 : minPushes,
      pushedWithinDays:
        pushedWithinDays !== undefined && !isNaN(pushedWithinDays)
          ? pushedWithinDays
          : undefined,
      pipeline: searchParams.get("pipeline") ?? undefined,
      owner: searchParams.get("owner") ?? undefined,
      closeDateFrom: searchParams.get("closeDateFrom") ?? undefined,
      closeDateTo: searchParams.get("closeDateTo") ?? undefined,
      createDateFrom: searchParams.get("createDateFrom") ?? undefined,
      createDateTo: searchParams.get("createDateTo") ?? undefined,
    });

    const deals = result.deals.map((d) => ({
      ...d,
      hubspotUrl: ctx.hubId ? `https://app.hubspot.com/contacts/${ctx.hubId}/deal/${d.dealHubspotId}` : null,
    }));

    // Two redaction passes: deal fields (name/amount/dates), then the
    // company name which is governed by the companies.name rule.
    const redactedDeals = redactRecords(
      redactRecords(deals, hiddenDealFields, DEAL_FIELD_ALIASES),
      hiddenCompanyFields,
      { company: "name" }
    );

    return NextResponse.json({ ...result, deals: redactedDeals });
  } catch (e) {
    console.error("Slipping deals error:", e);
    return NextResponse.json(
      { error: "Failed to compute slipping deals" },
      { status: 500 }
    );
  }
}
