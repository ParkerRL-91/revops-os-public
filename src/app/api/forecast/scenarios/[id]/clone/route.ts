import { NextResponse, type NextRequest } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import {
  forecastScenarios,
  forecastAssumptions,
  forecastPerformanceTargets,
  forecastStaffingPlans,
  forecastDriverValues,
} from "@/lib/db/forecast-schema";
import { eq, and } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

// POST /api/forecast/scenarios/:id/clone — deep clone a scenario
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }
  const { id } = await params;

  // Verify source scenario
  const [source] = await db
    .select()
    .from(forecastScenarios)
    .where(and(eq(forecastScenarios.id, id), eq(forecastScenarios.orgId, ctx.orgId)));

  if (!source) {
    return NextResponse.json({ error: "Scenario not found" }, { status: 404 });
  }

  // Check max scenarios
  const existing = await db
    .select()
    .from(forecastScenarios)
    .where(eq(forecastScenarios.orgId, ctx.orgId));

  if (existing.length >= 10) {
    return NextResponse.json({ error: "Maximum 10 scenarios" }, { status: 400 });
  }

  const body = await request.json().catch(() => ({}));
  const name = body.name || `${source.name} (Copy)`;

  try {
    // Create new scenario. seasonalityCurve carries over additively:
    // a clone of a scenario with no curve selected (the
    // pre-existing default) still gets seasonalityCurve: null.
    const [newScenario] = await db
      .insert(forecastScenarios)
      .values({
        orgId: ctx.orgId,
        name,
        description: source.description,
        status: "draft",
        isBaseline: false,
        createdBy: ctx.userId,
        seasonalityCurve: source.seasonalityCurve,
      })
      .returning();

    // Clone assumptions
    const assumptions = await db
      .select()
      .from(forecastAssumptions)
      .where(eq(forecastAssumptions.scenarioId, id));

    if (assumptions.length > 0) {
      await db.insert(forecastAssumptions).values(
        assumptions.map((a) => ({
          scenarioId: newScenario.id,
          segmentKey: a.segmentKey,
          winRate: a.winRate,
          avgDealSize: a.avgDealSize,
          avgARR: a.avgARR,
          avgServiceRevenue: a.avgServiceRevenue,
          timeToClose: a.timeToClose,
          timeToCloseAdjusted: a.timeToCloseAdjusted,
          nrr: a.nrr,
        }))
      );
    }

    // Clone performance targets
    const targets = await db
      .select()
      .from(forecastPerformanceTargets)
      .where(eq(forecastPerformanceTargets.scenarioId, id));

    if (targets.length > 0) {
      await db.insert(forecastPerformanceTargets).values(
        targets.map((t) => ({
          scenarioId: newScenario.id,
          roleKey: t.roleKey,
          segmentKey: t.segmentKey,
          dealsPerMonth: t.dealsPerMonth,
          customersManaged: t.customersManaged,
        }))
      );
    }

    // Clone staffing plans
    const plans = await db
      .select()
      .from(forecastStaffingPlans)
      .where(eq(forecastStaffingPlans.scenarioId, id));

    if (plans.length > 0) {
      await db.insert(forecastStaffingPlans).values(
        plans.map((p) => ({
          scenarioId: newScenario.id,
          roleKey: p.roleKey,
          segmentKey: p.segmentKey,
          headcountByMonth: p.headcountByMonth,
        }))
      );
    }

    // Clone custom driver values — a scenario with no
    // custom driver values (the pre-existing default) simply has nothing to
    // copy here.
    const driverValues = await db
      .select()
      .from(forecastDriverValues)
      .where(eq(forecastDriverValues.scenarioId, id));

    if (driverValues.length > 0) {
      await db.insert(forecastDriverValues).values(
        driverValues.map((v) => ({
          scenarioId: newScenario.id,
          driverId: v.driverId,
          segmentKey: v.segmentKey,
          value: v.value,
        }))
      );
    }

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_SCENARIO_CLONE,
      entityType: "forecast_scenario",
      entityId: newScenario.id,
      changes: { scenario: { before: null, after: { name: newScenario.name, clonedFrom: id } } },
      request,
    });

    return NextResponse.json({ scenario: newScenario, clonedFrom: id });
  } catch (e) {
    console.error("Failed to clone scenario:", e);
    return NextResponse.json({ error: "Failed to clone scenario" }, { status: 500 });
  }
}
