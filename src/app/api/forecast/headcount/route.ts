import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { computeHeadcountPlan } from "@/lib/forecast/headcount";

/**
 * GET /api/forecast/headcount?scenarioId=xxx
 *
 * Returns headcount projection for the org/scenario.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const scenarioId = searchParams.get("scenarioId") ?? undefined;

  try {
    const result = await computeHeadcountPlan(ctx.orgId, scenarioId);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to compute headcount plan" },
      { status: 500 }
    );
  }
}
