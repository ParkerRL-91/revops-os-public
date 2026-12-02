import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { env } from "@/lib/env";
import { captureWeeklySnapshot, getQuarterPeriod } from "@/lib/forecast/weekly-snapshot";
import { withCronLock } from "@/lib/cron/lock";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";

/**
 * GET /api/cron/forecast-snapshot
 *
 * Weekly cron endpoint that captures forecast snapshots for all active scenarios.
 * Secured via CRON_SECRET bearer token.
 */
export async function GET(request: NextRequest) {
  const cronSecret = env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }

  const authHeader = request.headers.get("authorization");
  const token = authHeader?.replace("Bearer ", "");
  if (token !== cronSecret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await recordCronHeartbeat("/api/cron/forecast-snapshot").catch(() => {});

  const locked = await withCronLock("cron/forecast-snapshot", () => executeForecastSnapshotCron());
  if ("skipped" in locked) {
    return NextResponse.json({ skipped: true, reason: "another forecast snapshot tick is in progress" });
  }
  return locked;
}

async function executeForecastSnapshotCron(): Promise<NextResponse> {
  const period = getQuarterPeriod();

  // Get all active scenarios
  const scenarios = await db.query.forecastScenarios.findMany({
    where: eq(schema.forecastScenarios.status, "active"),
  });

  const results = [];
  for (const scenario of scenarios) {
    const result = await captureWeeklySnapshot(scenario.orgId, scenario.id, period);
    results.push({ scenarioId: scenario.id, ...result });
  }

  return NextResponse.json({
    period,
    snapshotsCaptured: results.length,
    results,
  });
}
