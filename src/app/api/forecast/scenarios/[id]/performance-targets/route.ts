import { NextResponse, type NextRequest } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { forecastPerformanceTargets, forecastScenarios } from "@/lib/db/forecast-schema";
import { eq, and } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

// GET /api/forecast/scenarios/:id/performance-targets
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

  const targets = await db
    .select()
    .from(forecastPerformanceTargets)
    .where(eq(forecastPerformanceTargets.scenarioId, id));

  return NextResponse.json({ targets, scenarioId: id });
}

// PUT /api/forecast/scenarios/:id/performance-targets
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
  const { targets } = body as {
    targets: Array<{
      roleKey: string;
      segmentKey: string;
      dealsPerMonth: number;
      customersManaged?: number;
    }>;
  };

  if (!Array.isArray(targets)) {
    return NextResponse.json({ error: "targets must be an array" }, { status: 400 });
  }

  try {
    await db.transaction(async (tx) => {
      await tx.delete(forecastPerformanceTargets).where(eq(forecastPerformanceTargets.scenarioId, id));

      if (targets.length > 0) {
        await tx.insert(forecastPerformanceTargets).values(
          targets.map((t) => ({
            scenarioId: id,
            roleKey: t.roleKey,
            segmentKey: t.segmentKey,
            dealsPerMonth: t.dealsPerMonth,
            customersManaged: t.customersManaged ?? null,
          }))
        );
      }
    });

    const updated = await db
      .select()
      .from(forecastPerformanceTargets)
      .where(eq(forecastPerformanceTargets.scenarioId, id));

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_PERFORMANCE_TARGETS_UPDATE,
      entityType: "forecast_scenario",
      entityId: id,
      changes: { targets: { before: undefined, after: updated } },
      request,
    });

    return NextResponse.json({ targets: updated });
  } catch (e) {
    console.error("Failed to save performance targets:", e);
    return NextResponse.json({ error: "Failed to save performance targets" }, { status: 500 });
  }
}
