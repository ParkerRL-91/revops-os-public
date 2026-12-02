import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { computeStageVelocity } from "@/lib/pipeline/stage-velocity";

/**
 * GET /api/analytics/stage-velocity?pipeline=xxx&slowThreshold=1.2&stuckThreshold=1.5
 *
 * Returns stage velocity: avg days per stage vs. 12-month benchmark,
 * sales cycle trend (monthly), per-rep avg cycle, and stuck deals.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const pipeline = searchParams.get("pipeline") ?? undefined;
  const slowThreshold = parseFloat(searchParams.get("slowThreshold") ?? "1.2");
  const stuckThreshold = parseFloat(searchParams.get("stuckThreshold") ?? "1.5");

  try {
    const result = await computeStageVelocity({
      orgId: ctx.orgId,
      pipeline,
      slowThreshold: isNaN(slowThreshold) ? 1.2 : slowThreshold,
      stuckThreshold: isNaN(stuckThreshold) ? 1.5 : stuckThreshold,
    });

    return NextResponse.json(result);
  } catch (e) {
    console.error("Stage velocity error:", e);
    return NextResponse.json({ error: "Failed to compute stage velocity" }, { status: 500 });
  }
}
