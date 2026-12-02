import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and, desc, gte, sql } from "drizzle-orm";
import { getCronHeartbeats, isSchedulerStale, readRecipeTickPayload } from "@/lib/cron/heartbeat";
import type { RecipeTickPayload } from "@/lib/cron/tick-status";

/**
 * GET /api/automation/status
 *
 * Returns combined status of all automated jobs:
 * - Scheduled data quality checks
 * - Scheduled recipes
 * - Sync status
 * - Alert summary
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    // Scheduled data quality checks
    const checks = await db.query.dataQualityChecks.findMany({
      where: eq(schema.dataQualityChecks.orgId, ctx.orgId),
    });

    const scheduledChecks = checks
      .filter((c) => c.schedule)
      .map((c) => ({
        id: c.id,
        type: "data_quality" as const,
        name: c.name,
        schedule: c.schedule,
        scheduleEnabled: c.scheduleEnabled,
        lastRunAt: c.lastRunAt?.toISOString() ?? null,
        lastRunStatus: c.lastRunStatus ?? null,
        lastRunError: c.lastRunError ?? null,
        nextRunAt: c.nextRunAt?.toISOString() ?? null,
        status: !c.scheduleEnabled
          ? "paused"
          : c.lastRunStatus === "error"
            ? "error"
            : c.nextRunAt && c.nextRunAt <= new Date()
              ? "overdue"
              : "healthy",
      }));

    // Scheduled recipes
    const recipes = await db.query.recipes.findMany({
      where: eq(schema.recipes.orgId, ctx.orgId),
    });

    const scheduledRecipes = recipes
      .filter((r: Record<string, unknown>) => r.schedule)
      .map((r: Record<string, unknown>) => {
        const scheduleEnabled = Boolean(r.scheduleEnabled);
        const nextRunAt = r.nextRunAt ? new Date(r.nextRunAt as string) : null;
        const status = !scheduleEnabled
          ? "paused"
          : r.lastRunStatus === "error"
            ? "error"
            : nextRunAt && nextRunAt <= new Date()
              ? "overdue"
              : "healthy";
        return {
          id: String(r.id),
          type: "recipe" as const,
          name: String(r.name),
          schedule: String(r.schedule),
          scheduleEnabled,
          lastRunAt: r.lastRunAt ? new Date(r.lastRunAt as string).toISOString() : null,
          lastRunStatus: (r.lastRunStatus as string | null) ?? null,
          lastRunError: (r.lastRunError as string | null) ?? null,
          nextRunAt: nextRunAt?.toISOString() ?? null,
          status,
        };
      });

    // Sync status
    let syncStatus = null;
    try {
      const syncCursors = await db.query.syncCursors.findMany({
        where: eq(schema.syncCursors.orgId, ctx.orgId),
        orderBy: desc(schema.syncCursors.lastSyncCompleted),
      });

      const lastSync = syncCursors.find((c) => c.lastSyncCompleted);
      const errorCursors = syncCursors.filter((c) => c.status === "error");

      syncStatus = {
        lastSync: lastSync?.lastSyncCompleted?.toISOString() ?? null,
        totalObjects: syncCursors.length,
        errored: errorCursors.length,
        status: errorCursors.length > 0 ? "error" : "healthy",
      };
    } catch {
      // sync_cursors table may not exist yet
    }

    // Alert summary (last 7 days)
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const alertSummary = {
      total: 0,
      sent: 0,
      skipped: 0,
      failed: 0,
      byChannel: {} as Record<string, number>,
      bySeverity: {} as Record<string, number>,
    };
    try {
      const recentAlerts = await db.query.automationAlerts.findMany({
        where: and(
          eq(schema.automationAlerts.orgId, ctx.orgId),
          gte(schema.automationAlerts.sentAt, weekAgo)
        ),
      });

      alertSummary.total = recentAlerts.length;
      for (const a of recentAlerts) {
        alertSummary.byChannel[a.channel] = (alertSummary.byChannel[a.channel] ?? 0) + 1;
        alertSummary.bySeverity[a.severity] = (alertSummary.bySeverity[a.severity] ?? 0) + 1;
        if (a.status === "sent") alertSummary.sent += 1;
        else if (a.status === "skipped") alertSummary.skipped += 1;
        else if (a.status === "failed") alertSummary.failed += 1;
      }
    } catch {
      // automation_alerts table may not exist yet
    }

    // Delivery-style jobs the status feed previously omitted: dashboard
    // schedules, report schedules, and the weekly forecast snapshot. These are
    // driven by the /api/cron/* endpoints, not by per-row nextRunAt polling, so
    // they need their own composition.
    const now = new Date();
    const deliveryJobs: {
      id: string;
      type: "dashboard_delivery" | "report_delivery" | "forecast_snapshot";
      name: string;
      schedule: string;
      scheduleEnabled: boolean;
      lastRunAt: string | null;
      lastRunStatus: string | null;
      lastRunError: string | null;
      nextRunAt: string | null;
      status: "healthy" | "paused" | "overdue" | "error";
    }[] = [];

    try {
      const dashSchedules = await db.query.dashboardSchedules.findMany({
        where: eq(schema.dashboardSchedules.orgId, ctx.orgId),
      });
      for (const s of dashSchedules) {
        const nextAt = s.nextDeliveryAt ?? null;
        deliveryJobs.push({
          id: s.id,
          type: "dashboard_delivery",
          name: s.name,
          schedule: `${s.frequency} at ${String(s.deliveryHour).padStart(2, "0")}:00 UTC`,
          scheduleEnabled: s.enabled,
          lastRunAt: s.lastDeliveredAt?.toISOString() ?? null,
          lastRunStatus: s.lastStatus ?? null,
          lastRunError: s.lastError ?? null,
          nextRunAt: nextAt?.toISOString() ?? null,
          status: !s.enabled
            ? "paused"
            : s.lastStatus === "failed"
              ? "error"
              : nextAt && nextAt <= now
                ? "overdue"
                : "healthy",
        });
      }
    } catch {
      // dashboard_schedules table may not exist yet
    }

    try {
      const reportRows = await db.query.reports.findMany({
        where: and(eq(schema.reports.orgId, ctx.orgId), eq(schema.reports.scheduleEnabled, true)),
      });
      for (const r of reportRows) {
        deliveryJobs.push({
          id: r.id,
          type: "report_delivery",
          name: r.name,
          schedule: r.scheduleCron ?? "—",
          scheduleEnabled: r.scheduleEnabled,
          lastRunAt: r.lastScheduleRunAt?.toISOString() ?? null,
          lastRunStatus: r.lastScheduleStatus ?? null,
          lastRunError: r.lastScheduleError ?? null,
          nextRunAt: null,
          status: r.lastScheduleStatus === "failed" ? "error" : "healthy",
        });
      }
    } catch {
      // reports table may not exist yet
    }

    try {
      const [latestSnapshot] = await db
        .select({ createdAt: schema.forecastWeeklySnapshots.createdAt })
        .from(schema.forecastWeeklySnapshots)
        .where(eq(schema.forecastWeeklySnapshots.orgId, ctx.orgId))
        .orderBy(desc(schema.forecastWeeklySnapshots.createdAt))
        .limit(1);
      deliveryJobs.push({
        id: "forecast-snapshot",
        type: "forecast_snapshot",
        name: "Weekly forecast snapshot",
        schedule: "Weekly (Monday 8am UTC)",
        scheduleEnabled: true,
        lastRunAt: latestSnapshot?.createdAt?.toISOString() ?? null,
        lastRunStatus: latestSnapshot ? "success" : null,
        lastRunError: null,
        nextRunAt: null,
        status: "healthy",
      });
    } catch {
      // forecast_weekly_snapshots table may not exist yet
    }

    const heartbeats = await getCronHeartbeats().catch(() => ({}));
    // Scoped to ctx.orgId; a read failure or malformed row is recipeTickError, never an empty tick.
    const recipeTick: RecipeTickPayload = await readRecipeTickPayload(ctx.orgId, { now, heartbeats });

    return NextResponse.json({
      jobs: [...scheduledChecks, ...scheduledRecipes],
      deliveryJobs,
      sync: syncStatus,
      alerts: alertSummary,
      heartbeats,
      schedulerStale: isSchedulerStale(heartbeats, now),
      recipeTick: recipeTick.recipeTick,
      recipeTickError: recipeTick.recipeTickError,
    });
  } catch (e) {
    console.error("Failed to fetch automation status:", e);
    return NextResponse.json({ error: "Failed to fetch automation status" }, { status: 500 });
  }
}
