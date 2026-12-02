import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { formatTrendingData, calculateStability, calculateDirection, getStabilityLabel } from "@/lib/forecast/trending";

/**
 * GET /api/forecast/trending
 * Query params: scenarioId (required), period (required, e.g. "2026-Q1")
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const scenarioId = url.searchParams.get("scenarioId");
  const period = url.searchParams.get("period");

  if (!scenarioId || !period) {
    return NextResponse.json({ error: "scenarioId and period are required" }, { status: 400 });
  }

  const snapshots = await db.query.forecastWeeklySnapshots.findMany({
    where: and(
      eq(schema.forecastWeeklySnapshots.scenarioId, scenarioId),
      eq(schema.forecastWeeklySnapshots.period, period)
    ),
  });

  const weeks = formatTrendingData(snapshots);
  const overriddenTotals = weeks.map((w) => w.overriddenTotal);
  const stability = calculateStability(overriddenTotals);
  const direction = calculateDirection(overriddenTotals);
  const stabilityLabel = getStabilityLabel(stability);

  return NextResponse.json({
    weeks,
    stability,
    direction,
    stabilityLabel,
  });
}
