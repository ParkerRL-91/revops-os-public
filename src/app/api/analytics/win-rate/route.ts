import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { computeWinRate } from "@/lib/pipeline/win-rate";

/**
 * GET /api/analytics/win-rate?startDate=2025-01-01&endDate=2026-03-31
 *
 * Returns win rate breakdown: overall, by rep, by source, by ACV band.
 * Default period: last 12 months.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);

  // Default to last 12 months
  const defaultEnd = new Date();
  const defaultStart = new Date(defaultEnd.getTime() - 365 * 24 * 60 * 60 * 1000);

  const startDate = searchParams.get("startDate") ?? defaultStart.toISOString().slice(0, 10);
  const endDate = searchParams.get("endDate") ?? defaultEnd.toISOString().slice(0, 10);
  const pipeline = searchParams.get("pipeline") ?? undefined;
  const owner = searchParams.get("owner") ?? undefined;

  try {
    const result = await computeWinRate({
      orgId: ctx.orgId,
      startDate,
      endDate,
      pipeline,
      owner,
    });

    return NextResponse.json(result);
  } catch (e) {
    console.error("Win rate error:", e);
    return NextResponse.json({ error: "Failed to compute win rate" }, { status: 500 });
  }
}
