import { NextResponse } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import {
  forecastSegments,
  forecastScenarios,
  forecastAssumptions,
  forecastPerformanceTargets,
  forecastStaffingPlans,
} from "@/lib/db/forecast-schema";
import { getErrorMessage } from "@/lib/utils";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

class LastMarketError extends Error {}

// DELETE /api/forecast/segments/[key] — remove a market and its per-scenario rows
export async function DELETE(request: Request, { params }: { params: Promise<{ key: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const { key } = await params;

  try {
    const removed = await db.transaction(async (tx) => {
      const markets = await tx
        .select()
        .from(forecastSegments)
        .where(eq(forecastSegments.orgId, ctx.orgId));
      const market = markets.find((m) => m.key === key);
      if (!market) return null;
      if (markets.length === 1) throw new LastMarketError();

      const scenarioIds = (
        await tx
          .select({ id: forecastScenarios.id })
          .from(forecastScenarios)
          .where(eq(forecastScenarios.orgId, ctx.orgId))
      ).map((s) => s.id);

      if (scenarioIds.length > 0) {
        await tx
          .delete(forecastAssumptions)
          .where(and(inArray(forecastAssumptions.scenarioId, scenarioIds), eq(forecastAssumptions.segmentKey, key)));
        await tx
          .delete(forecastPerformanceTargets)
          .where(and(inArray(forecastPerformanceTargets.scenarioId, scenarioIds), eq(forecastPerformanceTargets.segmentKey, key)));
        await tx
          .delete(forecastStaffingPlans)
          .where(and(inArray(forecastStaffingPlans.scenarioId, scenarioIds), eq(forecastStaffingPlans.segmentKey, key)));
      }

      await tx.delete(forecastSegments).where(eq(forecastSegments.id, market.id));
      return market;
    });

    if (!removed) {
      return NextResponse.json({ error: "That market does not exist in this organization." }, { status: 404 });
    }

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FORECAST_SEGMENT_UPDATE,
      entityType: "forecast_segment",
      entityId: removed.id,
      changes: { segment: { before: { key: removed.key, displayName: removed.displayName }, after: null } },
      request,
    });

    return NextResponse.json({ deleted: true, key: removed.key });
  } catch (e) {
    if (e instanceof LastMarketError) {
      return NextResponse.json(
        { error: "The last remaining market cannot be removed because the forecast needs at least one market." },
        { status: 409 }
      );
    }
    console.error("Failed to delete segment:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to delete segment" }, { status: 500 });
  }
}
