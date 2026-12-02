import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { computeNRR } from "@/lib/rev-rec/nrr";

/**
 * GET /api/revenue-intelligence/nrr
 *
 * Returns NRR, GRR, logo retention, and ARR decomposition.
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

    // Validate period — only allow sensible values
    const validPeriods = [3, 6, 12];
    const periodMonths = validPeriods.includes(period) ? period : 12;

    const pipeline = searchParams.get("pipeline");
    const owner = searchParams.get("owner");

    const result = await computeNRR(ctx.orgId, periodMonths, { pipeline, owner });

    return NextResponse.json(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to compute NRR";
    console.error("[NRR API]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
