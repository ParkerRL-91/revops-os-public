import { NextResponse, type NextRequest } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import {
  forecastScenarios,
  forecastDriverDefinitions,
  forecastDriverValues,
} from "@/lib/db/forecast-schema";
import { eq, and, inArray } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

// GET /api/forecast/scenarios/:id/drivers — resolved custom driver values
// for this scenario (system drivers are NOT included here — they live on
// /api/forecast/scenarios/:id/assumptions, unchanged)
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

  const [definitions, values] = await Promise.all([
    db.select().from(forecastDriverDefinitions).where(eq(forecastDriverDefinitions.orgId, ctx.orgId)),
    db.select().from(forecastDriverValues).where(eq(forecastDriverValues.scenarioId, id)),
  ]);

  return NextResponse.json({ definitions, values, scenarioId: id });
}

// PUT /api/forecast/scenarios/:id/drivers — bulk upsert this scenario's
// custom driver values. Body: { values: [{ driverId, segmentKey?, value }] }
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { values } = body as {
    values: Array<{ driverId: string; segmentKey?: string; value: number }>;
  };

  if (!Array.isArray(values)) {
    return NextResponse.json({ error: "values must be an array" }, { status: 400 });
  }
  for (const v of values) {
    if (!v.driverId || typeof v.value !== "number" || !Number.isFinite(v.value)) {
      return NextResponse.json({ error: "each value requires driverId and a finite value" }, { status: 400 });
    }
  }

  // Every driverId must belong to this org — never write a value against
  // another org's driver definition (config-derived id, not user SQL, but
  // still validated before write per the backward-compatibility guarantee).
  const driverIds = [...new Set(values.map((v) => v.driverId))];
  if (driverIds.length > 0) {
    const ownedDefs = await db
      .select({ id: forecastDriverDefinitions.id })
      .from(forecastDriverDefinitions)
      .where(and(eq(forecastDriverDefinitions.orgId, ctx.orgId), inArray(forecastDriverDefinitions.id, driverIds)));
    const ownedIds = new Set(ownedDefs.map((d) => d.id));
    const invalid = driverIds.filter((did) => !ownedIds.has(did));
    if (invalid.length > 0) {
      return NextResponse.json({ error: `Unknown driverId(s): ${invalid.join(", ")}` }, { status: 400 });
    }
  }

  const before = await db.select().from(forecastDriverValues).where(eq(forecastDriverValues.scenarioId, id));

  try {
    await db.transaction(async (tx) => {
      await tx.delete(forecastDriverValues).where(eq(forecastDriverValues.scenarioId, id));

      if (values.length > 0) {
        await tx.insert(forecastDriverValues).values(
          values.map((v) => ({
            scenarioId: id,
            driverId: v.driverId,
            segmentKey: v.segmentKey ?? "_all",
            value: v.value,
          }))
        );
      }
    });

    const updated = await db.select().from(forecastDriverValues).where(eq(forecastDriverValues.scenarioId, id));

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_DRIVER_VALUES_UPDATE,
      entityType: "forecast_scenario",
      entityId: id,
      changes: { driverValues: { before, after: updated } },
      request,
    });

    return NextResponse.json({ values: updated });
  } catch (e) {
    console.error("Failed to save driver values:", e);
    return NextResponse.json({ error: "Failed to save driver values" }, { status: 500 });
  }
}
