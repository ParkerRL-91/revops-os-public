import { NextResponse, type NextRequest } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { forecastStaffingPlans, forecastScenarios } from "@/lib/db/forecast-schema";
import { eq, and } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

// GET /api/forecast/scenarios/:id/staffing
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

  const plans = await db
    .select()
    .from(forecastStaffingPlans)
    .where(eq(forecastStaffingPlans.scenarioId, id));

  return NextResponse.json({ staffing: plans, scenarioId: id });
}

// PUT /api/forecast/scenarios/:id/staffing
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }
  const { id } = await params;

  const [scenario] = await db
    .select()
    .from(forecastScenarios)
    .where(and(eq(forecastScenarios.id, id), eq(forecastScenarios.orgId, ctx.orgId)));

  if (!scenario) {
    return NextResponse.json({ error: "Scenario not found" }, { status: 404 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { staffing } = body as {
    staffing: Array<{
      roleKey: string;
      segmentKey: string;
      headcountByMonth: Record<string, number>;
    }>;
  };

  if (!Array.isArray(staffing)) {
    return NextResponse.json({ error: "staffing must be an array" }, { status: 400 });
  }

  // Validate headcount values
  for (const plan of staffing) {
    if (!plan.roleKey || !plan.segmentKey) {
      return NextResponse.json({ error: "roleKey and segmentKey required" }, { status: 400 });
    }
    for (const [month, count] of Object.entries(plan.headcountByMonth)) {
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return NextResponse.json({ error: `Invalid month format: ${month}` }, { status: 400 });
      }
      if (typeof count !== "number" || !Number.isInteger(count)) {
        return NextResponse.json({ error: `Headcount must be an integer` }, { status: 400 });
      }
    }
  }

  try {
    await db.transaction(async (tx) => {
      await tx.delete(forecastStaffingPlans).where(eq(forecastStaffingPlans.scenarioId, id));

      if (staffing.length > 0) {
        await tx.insert(forecastStaffingPlans).values(
          staffing.map((s) => ({
            scenarioId: id,
            roleKey: s.roleKey,
            segmentKey: s.segmentKey,
            headcountByMonth: s.headcountByMonth,
          }))
        );
      }
    });

    const updated = await db
      .select()
      .from(forecastStaffingPlans)
      .where(eq(forecastStaffingPlans.scenarioId, id));

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_STAFFING_UPDATE,
      entityType: "forecast_scenario",
      entityId: id,
      changes: { staffing: { before: undefined, after: updated } },
      request,
    });

    return NextResponse.json({ staffing: updated });
  } catch (e) {
    console.error("Failed to save staffing plans:", e);
    return NextResponse.json({ error: "Failed to save staffing plans" }, { status: 500 });
  }
}
