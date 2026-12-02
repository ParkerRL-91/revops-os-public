import { NextResponse, type NextRequest } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import {
  forecastScenarios,
  forecastSegments,
  forecastRoles,
  forecastAssumptions,
  forecastStaffingPlans,
  forecastPerformanceTargets,
  forecastOutputs,
} from "@/lib/db/forecast-schema";
import { eq, and, ne } from "drizzle-orm";
import { computeScenarioSetupState } from "@/lib/forecast/scenario-setup";

/** Most recent updatedAt (ISO) across a set of rows, or null. */
function maxUpdatedAt(...groups: { updatedAt: Date | null }[][]): string | null {
  let max: number | null = null;
  for (const rows of groups) {
    for (const row of rows) {
      if (!row.updatedAt) continue;
      const t = row.updatedAt.getTime();
      if (max === null || t > max) max = t;
    }
  }
  return max === null ? null : new Date(max).toISOString();
}

// GET /api/forecast/scenarios/:id/setup — guided-setup completion state
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const { id } = await params;

  const [scenario] = await db
    .select()
    .from(forecastScenarios)
    .where(and(eq(forecastScenarios.id, id), eq(forecastScenarios.orgId, ctx.orgId)));

  if (!scenario) {
    return NextResponse.json({ error: "Scenario not found" }, { status: 404 });
  }

  const [segments, roles, assumptions, staffing, perfTargets, outputRows, activeScenarios] =
    await Promise.all([
      db.select().from(forecastSegments).where(eq(forecastSegments.orgId, ctx.orgId)),
      db.select().from(forecastRoles).where(eq(forecastRoles.orgId, ctx.orgId)),
      db.select().from(forecastAssumptions).where(eq(forecastAssumptions.scenarioId, id)),
      db.select().from(forecastStaffingPlans).where(eq(forecastStaffingPlans.scenarioId, id)),
      db.select().from(forecastPerformanceTargets).where(eq(forecastPerformanceTargets.scenarioId, id)),
      db.select({ id: forecastOutputs.id }).from(forecastOutputs).where(eq(forecastOutputs.scenarioId, id)).limit(1),
      db
        .select({ id: forecastScenarios.id })
        .from(forecastScenarios)
        .where(and(eq(forecastScenarios.orgId, ctx.orgId), ne(forecastScenarios.status, "archived"))),
    ]);

  const latestConfigChangeAt = maxUpdatedAt(assumptions, staffing, perfTargets, [
    { updatedAt: scenario.updatedAt },
  ]);

  const setup = computeScenarioSetupState({
    scenario: {
      id: scenario.id,
      lastComputedAt: scenario.lastComputedAt ? scenario.lastComputedAt.toISOString() : null,
      updatedAt: scenario.updatedAt ? scenario.updatedAt.toISOString() : null,
    },
    segmentCount: segments.length,
    roleCount: roles.length,
    assumptionCount: assumptions.length,
    staffing: staffing.map((s) => ({
      headcountByMonth: (s.headcountByMonth ?? {}) as Record<string, number>,
    })),
    hasOutputs: outputRows.length > 0,
    activeScenarioCount: activeScenarios.length,
    latestConfigChangeAt,
  });

  return NextResponse.json({ setup, scenarioId: id });
}
