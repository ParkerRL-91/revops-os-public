import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { computeAccountHealth } from "@/lib/rev-rec/nrr";
import {
  COMPANY_FIELD_ALIASES,
  getScopedVisibilityMap,
  hiddenFieldsForRole,
  redactRecords,
} from "@/lib/auth/apply-field-visibility";

/**
 * GET /api/revenue-intelligence/account-health
 *
 * Returns per-account health scoring and renewal/expansion/churn
 * classification, derived from the same billing-window cohort logic as
 * /api/revenue-intelligence/nrr.
 *
 * Query params:
 *   - period: lookback period in months (default 12, supports 3, 6, 12)
 *   - pipeline: HubSpot pipeline ID — restricts to deals in this pipeline
 *   - owner: HubSpot owner ID — restricts to deals owned by this rep
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const { searchParams } = new URL(request.url);
    const periodParam = searchParams.get("period");
    const period = periodParam ? parseInt(periodParam, 10) : 12;

    const validPeriods = [3, 6, 12];
    const periodMonths = validPeriods.includes(period) ? period : 12;

    const pipeline = searchParams.get("pipeline");
    const owner = searchParams.get("owner");

    const result = await computeAccountHealth(ctx.orgId, periodMonths, { pipeline, owner });

    // Field-level RBAC: account rows carry the company name (companies.name)
    // and per-account ARR values, which at single-account granularity reveal
    // restricted deal amounts — so they follow the deals.amount rule.
    const visibility = await getScopedVisibilityMap(ctx.orgId, ["deals", "companies"]);
    const hiddenDealFields = hiddenFieldsForRole(visibility.deals, ctx.role);
    const hiddenCompanyFields = hiddenFieldsForRole(visibility.companies, ctx.role);

    const accounts = redactRecords(
      redactRecords(result.accounts, hiddenCompanyFields, COMPANY_FIELD_ALIASES),
      hiddenDealFields,
      { startingArr: "amount", currentArr: "amount", arrDelta: "amount" }
    );

    return NextResponse.json({ ...result, accounts });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to compute account health";
    console.error("[Account Health API]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
