import { NextResponse, type NextRequest } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { forecastAssumptions, forecastScenarios } from "@/lib/db/forecast-schema";
import { eq, and } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

// GET /api/forecast/scenarios/:id/assumptions
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const { id } = await params;

  // Verify scenario belongs to org
  const [scenario] = await db
    .select()
    .from(forecastScenarios)
    .where(and(eq(forecastScenarios.id, id), eq(forecastScenarios.orgId, ctx.orgId)));

  if (!scenario) {
    return NextResponse.json({ error: "Scenario not found" }, { status: 404 });
  }

  const assumptions = await db
    .select()
    .from(forecastAssumptions)
    .where(eq(forecastAssumptions.scenarioId, id));

  return NextResponse.json({ assumptions, scenarioId: id });
}

// PUT /api/forecast/scenarios/:id/assumptions — bulk upsert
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

  // Verify scenario belongs to org
  const [scenario] = await db
    .select()
    .from(forecastScenarios)
    .where(and(eq(forecastScenarios.id, id), eq(forecastScenarios.orgId, ctx.orgId)));

  if (!scenario) {
    return NextResponse.json({ error: "Scenario not found" }, { status: 404 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { assumptions } = body as {
    assumptions: Array<{
      segmentKey: string;
      winRate?: number;
      avgDealSize?: number;
      avgARR?: number;
      avgServiceRevenue?: number;
      timeToClose?: number;
      timeToCloseAdjusted?: number;
      nrr?: number;
    }>;
  };

  if (!Array.isArray(assumptions)) {
    return NextResponse.json({ error: "assumptions must be an array" }, { status: 400 });
  }

  // Validate
  for (const a of assumptions) {
    if (!a.segmentKey) {
      return NextResponse.json({ error: "segmentKey required" }, { status: 400 });
    }
    if (a.winRate !== undefined && (a.winRate < 0 || a.winRate > 1)) {
      return NextResponse.json({ error: "winRate must be 0-1" }, { status: 400 });
    }
    if (a.nrr !== undefined && (a.nrr < 0 || a.nrr > 2)) {
      return NextResponse.json({ error: "nrr must be 0-2" }, { status: 400 });
    }
    if (a.timeToClose !== undefined && a.timeToClose < 1) {
      return NextResponse.json({ error: "timeToClose must be >= 1" }, { status: 400 });
    }
  }

  try {
    await db.transaction(async (tx) => {
      await tx.delete(forecastAssumptions).where(eq(forecastAssumptions.scenarioId, id));

      if (assumptions.length > 0) {
        await tx.insert(forecastAssumptions).values(
          assumptions.map((a) => ({
            scenarioId: id,
            segmentKey: a.segmentKey,
            winRate: a.winRate ?? 0.3,
            avgDealSize: a.avgDealSize ?? 90000,
            avgARR: a.avgARR ?? 75000,
            avgServiceRevenue: a.avgServiceRevenue ?? 15000,
            timeToClose: a.timeToClose ?? 12,
            timeToCloseAdjusted: a.timeToCloseAdjusted ?? 14,
          nrr: a.nrr ?? 1.0,
        }))
        );
      }
    });

    const updated = await db
      .select()
      .from(forecastAssumptions)
      .where(eq(forecastAssumptions.scenarioId, id));

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_ASSUMPTIONS_UPDATE,
      entityType: "forecast_scenario",
      entityId: id,
      changes: { assumptions: { before: undefined, after: updated } },
      request,
    });

    return NextResponse.json({ assumptions: updated });
  } catch (e) {
    console.error("Failed to save assumptions:", e);
    return NextResponse.json({ error: "Failed to save assumptions" }, { status: 500 });
  }
}
