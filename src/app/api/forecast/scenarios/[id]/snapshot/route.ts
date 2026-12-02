import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { forecastDriverValues } from "@/lib/db/forecast-schema";

// POST /api/forecast/scenarios/:id/snapshot — create a snapshot of the current scenario
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const { id } = await params;

  // 1. Get the scenario and verify ownership
  const scenario = await db.query.forecastScenarios.findFirst({
    where: eq(schema.forecastScenarios.id, id),
  });

  if (!scenario || scenario.orgId !== ctx.orgId) {
    return NextResponse.json(
      { error: "Scenario not found" },
      { status: 404 }
    );
  }

  // 2. Get all outputs for this scenario
  const outputs = await db
    .select()
    .from(schema.forecastOutputs)
    .where(eq(schema.forecastOutputs.scenarioId, id));

  // 3. Get all assumptions for this scenario
  const assumptions = await db
    .select()
    .from(schema.forecastAssumptions)
    .where(eq(schema.forecastAssumptions.scenarioId, id));

  // 4. Get staffing plans
  const staffingPlans = await db
    .select()
    .from(schema.forecastStaffingPlans)
    .where(eq(schema.forecastStaffingPlans.scenarioId, id));

  // 5. Get performance targets
  const performanceTargets = await db
    .select()
    .from(schema.forecastPerformanceTargets)
    .where(eq(schema.forecastPerformanceTargets.scenarioId, id));

  // 5b. Get custom driver values — additive alongside
  // the scenario's selected seasonality curve, captured in driversAndCurve.
  const driverValues = await db
    .select()
    .from(forecastDriverValues)
    .where(eq(forecastDriverValues.scenarioId, id));

  // 6. Parse label from body
  let body: { label?: string };
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const now = new Date();

  // 7. Insert snapshot
  const [snapshot] = await db
    .insert(schema.forecastScenarioSnapshots)
    .values({
      scenarioId: id,
      label: body.label ?? null,
      assumptions,
      driversAndCurve: { driverValues, seasonalityCurve: scenario.seasonalityCurve },
      staffingPlans,
      performanceTargets,
      outputs,
      createdAt: now,
    })
    .returning({
      id: schema.forecastScenarioSnapshots.id,
      label: schema.forecastScenarioSnapshots.label,
      createdAt: schema.forecastScenarioSnapshots.createdAt,
    });

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.FORECAST_SCENARIO_SNAPSHOT,
    entityType: "forecast_scenario",
    entityId: id,
    changes: { snapshot: { before: null, after: { id: snapshot.id, label: snapshot.label } } },
    request,
  });

  return NextResponse.json({
    snapshot: {
      id: snapshot.id,
      label: snapshot.label,
      snapshotAt: snapshot.createdAt,
    },
  });
}
