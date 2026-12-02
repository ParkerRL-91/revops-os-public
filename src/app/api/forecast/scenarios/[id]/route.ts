import { NextResponse, type NextRequest } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import {
  forecastScenarios,
  forecastOutputs,
  forecastAssumptions,
  forecastDriverDefinitions,
  forecastDriverValues,
} from "@/lib/db/forecast-schema";
import { appConfig } from "@/lib/db/schema";
import { eq, and, ne } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { getOrgConfigSection } from "@/lib/config/registry";
import { resolveDrivers, evaluateCustomMetrics } from "@/lib/forecast/drivers";
import type { ScenarioAssumptions } from "@/lib/forecast/types";
import { readJson } from "@/lib/api/read-json";

type BookingsLayerRows = Record<string, Record<string, [number, number, number]>>;

/**
 * Per-layer bookings split (contracted/pipeline/forecasted) persisted by the
 * compute orchestrator as JSON in app_config — forecast_outputs has no columns
 * for these and the migration journal is frozen. Returns null when the
 * scenario predates the split (not recomputed yet) so clients can fall back
 * to bookingsTotal.
 */
async function loadBookingsLayers(scenarioId: string): Promise<BookingsLayerRows | null> {
  const row = await db.query.appConfig.findFirst({
    where: eq(appConfig.key, `forecast_bookings_layers_${scenarioId}`),
  });
  if (!row?.value) return null;
  try {
    const parsed = JSON.parse(row.value) as { v?: number; rows?: BookingsLayerRows };
    return parsed.rows ?? null;
  } catch {
    return null;
  }
}

/**
 * Enforce the baseline invariant after a scenario is archived: if the
 * archived scenario had been the baseline, promote the oldest remaining
 * non-archived scenario to baseline (matching the "first scenario = baseline"
 * create convention). No remaining candidate → baseline stays cleared. Shared
 * by both archive paths — DELETE and PUT `{ status: "archived" }` — so neither
 * can leave an archived scenario flagged baseline (or the org with none).
 */
async function reassignBaselineToOldestActive(orgId: string, excludeId: string): Promise<void> {
  const [next] = await db
    .select()
    .from(forecastScenarios)
    .where(
      and(
        eq(forecastScenarios.orgId, orgId),
        ne(forecastScenarios.id, excludeId),
        ne(forecastScenarios.status, "archived")
      )
    )
    .orderBy(forecastScenarios.createdAt)
    .limit(1);

  if (next) {
    await db
      .update(forecastScenarios)
      .set({ isBaseline: true, updatedAt: new Date() })
      .where(eq(forecastScenarios.id, next.id));
  }
}

// GET /api/forecast/scenarios/:id — get scenario with outputs
export async function GET(
  request: NextRequest,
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

  // Get outputs
  const searchParams = request.nextUrl.searchParams;
  const segment = searchParams.get("segment"); // filter by segment

  const outputsQuery = db
    .select()
    .from(forecastOutputs)
    .where(eq(forecastOutputs.scenarioId, id))
    .orderBy(forecastOutputs.periodMonth);

  const [outputs, bookingsLayers] = await Promise.all([
    outputsQuery,
    loadBookingsLayers(id),
  ]);

  const filtered = segment
    ? outputs.filter((o) => o.segmentKey === segment || o.segmentKey === "_total")
    : outputs;

  const withLayers = filtered.map((o) => {
    if (!bookingsLayers) {
      return { ...o, bookingsContracted: null, bookingsPipeline: null, bookingsForecasted: null };
    }
    const split = bookingsLayers[o.segmentKey]?.[o.periodMonth];
    return {
      ...o,
      bookingsContracted: split?.[0] ?? 0,
      bookingsPipeline: split?.[1] ?? 0,
      bookingsForecasted: split?.[2] ?? 0,
    };
  });

  // Read-time custom computed metrics: evaluated over
  // the 27 MonthlyOutput fields plus resolved drivers via the safe formula
  // DSL, appended additively to each output row. Skipped entirely (zero
  // extra queries, zero response-shape change) when the org has no
  // orgConfig.forecast.customMetrics — the only behavior that existed
  // before this change.
  const { customMetrics } = await getOrgConfigSection(ctx.orgId, "forecast");
  const activeMetrics = customMetrics.filter((m) => !m.archived);

  if (activeMetrics.length === 0) {
    return NextResponse.json({ scenario, outputs: withLayers });
  }

  const [assumptionRows, driverDefs, driverValueRows] = await Promise.all([
    db.select().from(forecastAssumptions).where(eq(forecastAssumptions.scenarioId, id)),
    db.select().from(forecastDriverDefinitions).where(eq(forecastDriverDefinitions.orgId, ctx.orgId)),
    db.select().from(forecastDriverValues).where(eq(forecastDriverValues.scenarioId, id)),
  ]);

  const assumptionsBySegment = new Map<string, ScenarioAssumptions>(
    assumptionRows.map((a) => [
      a.segmentKey,
      {
        segmentKey: a.segmentKey,
        winRate: a.winRate,
        avgDealSize: a.avgDealSize,
        avgARR: a.avgARR,
        avgServiceRevenue: a.avgServiceRevenue,
        timeToClose: a.timeToClose,
        timeToCloseAdjusted: a.timeToCloseAdjusted,
        nrr: a.nrr,
      },
    ])
  );
  const activeDriverDefs = driverDefs.filter((d) => !d.archived);
  const driverValues = driverValueRows.map((v) => ({
    driverId: v.driverId,
    segmentKey: v.segmentKey,
    value: v.value,
  }));

  const withMetrics = withLayers.map((o) => {
    const drivers = resolveDrivers(o.segmentKey, assumptionsBySegment.get(o.segmentKey), activeDriverDefs, driverValues);
    const metrics = evaluateCustomMetrics(o, drivers, activeMetrics);
    return { ...o, customMetrics: metrics };
  });

  return NextResponse.json({ scenario, outputs: withMetrics });
}

// PUT /api/forecast/scenarios/:id — update scenario metadata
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
  const { name, description, status, isBaseline, seasonalityCurve, contractedNrr } = body;

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (name !== undefined) updates.name = name;
  if (description !== undefined) updates.description = description;
  if (status !== undefined) updates.status = status;

  // Per-scenario contracted-NRR override. The column and
  // the orchestrator's read fallback (scenario.contractedNrr ?? org default ??
  // legacy ?? 1.0) already existed, but there was no write path — so the
  // override was unreachable and every scenario shared the org-level NRR.
  // `null` clears the override (fall back to the org default).
  if (contractedNrr !== undefined) {
    if (
      contractedNrr !== null &&
      (typeof contractedNrr !== "number" || !Number.isFinite(contractedNrr) || contractedNrr < 0 || contractedNrr > 5)
    ) {
      return NextResponse.json(
        { error: "contractedNrr must be a number between 0 and 5, or null" },
        { status: 400 }
      );
    }
    updates.contractedNrr = contractedNrr;
  }

  // seasonalityCurve: null clears the selection (back
  // to flat weights); a non-null value must name a curve currently defined
  // in orgConfig.forecast.seasonalityCurves — validated here so a scenario
  // can never point at a curve that doesn't exist, which the resolver would
  // otherwise silently treat as flat anyway, but rejecting it at write time
  // gives the admin a clear error instead of a silent no-op.
  if (seasonalityCurve !== undefined) {
    if (seasonalityCurve !== null) {
      const { seasonalityCurves } = await getOrgConfigSection(ctx.orgId, "forecast");
      if (!(seasonalityCurve in seasonalityCurves)) {
        return NextResponse.json(
          { error: `Unknown seasonality curve: ${seasonalityCurve}` },
          { status: 400 }
        );
      }
    }
    updates.seasonalityCurve = seasonalityCurve;
  }

  // Archiving via PUT must honor the same baseline invariant as DELETE:
  // an archived scenario can never be the baseline. A contradictory request
  // (archive + set baseline) resolves in favor of archived, and must NOT clear
  // the org's existing baseline — so the set-baseline branch is skipped
  // entirely when archiving, and isBaseline is forced false. If this row had
  // been the baseline, it is reassigned after the write. Without this, archiving
  // through PUT left a stale archived-baseline and the org with no active
  // baseline.
  const archiving = updates.status === "archived" && scenario.status !== "archived";

  if (isBaseline === true && updates.status !== "archived") {
    // Setting as baseline — unset all others in the org first.
    await db
      .update(forecastScenarios)
      .set({ isBaseline: false })
      .where(eq(forecastScenarios.orgId, ctx.orgId));
    updates.isBaseline = true;
  }
  if (updates.status === "archived") {
    updates.isBaseline = false;
  }

  const [updated] = await db
    .update(forecastScenarios)
    .set(updates)
    .where(eq(forecastScenarios.id, id))
    .returning();

  if (archiving && scenario.isBaseline) {
    await reassignBaselineToOldestActive(ctx.orgId, id);
  }

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.FORECAST_SCENARIO_UPDATE,
    entityType: "forecast_scenario",
    entityId: id,
    changes: {
      name: { before: scenario.name, after: updated.name },
      status: { before: scenario.status, after: updated.status },
      isBaseline: { before: scenario.isBaseline, after: updated.isBaseline },
      seasonalityCurve: { before: scenario.seasonalityCurve, after: updated.seasonalityCurve },
      contractedNrr: { before: scenario.contractedNrr, after: updated.contractedNrr },
    },
    request,
  });

  return NextResponse.json({ scenario: updated });
}

// DELETE /api/forecast/scenarios/:id — archive scenario
export async function DELETE(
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

  await db
    .update(forecastScenarios)
    .set({ status: "archived", isBaseline: false, updatedAt: new Date() })
    .where(eq(forecastScenarios.id, id));

  if (scenario.isBaseline) {
    await reassignBaselineToOldestActive(ctx.orgId, id);
  }

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.FORECAST_SCENARIO_ARCHIVE,
    entityType: "forecast_scenario",
    entityId: id,
    changes: { status: { before: scenario.status, after: "archived" } },
    request,
  });

  return NextResponse.json({ archived: true });
}
