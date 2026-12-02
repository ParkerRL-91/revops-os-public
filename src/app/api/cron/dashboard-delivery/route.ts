import { NextRequest, NextResponse } from "next/server";
import { client } from "@/lib/db";
import { computeNextDelivery, executeDelivery } from "@/lib/dashboard/schedule-engine";
import { withCronLock } from "@/lib/cron/lock";
import { recordCronHeartbeat } from "@/lib/cron/heartbeat";
import { env } from "@/lib/env";

async function runDashboardDeliveryCron(req: NextRequest) {
  // Verify cron secret
  const authHeader = req.headers.get("authorization");
  if (authHeader !== `Bearer ${env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await recordCronHeartbeat("/api/cron/dashboard-delivery").catch(() => {});

  const locked = await withCronLock("cron/dashboard-delivery", () => executeDashboardDeliveryCron());
  if ("skipped" in locked) {
    return NextResponse.json({ skipped: true, reason: "another dashboard delivery tick is in progress" });
  }
  return locked;
}

async function executeDashboardDeliveryCron(): Promise<NextResponse> {
  const now = new Date();

  // Get all enabled schedules that are due
  const dueSchedules = await client.unsafe(
    `SELECT ds.*, d.name as dashboard_name, d.config as dashboard_config
     FROM dashboard_schedules ds
     JOIN dashboards d ON d.id = ds.dashboard_id
     WHERE ds.enabled = true
       AND ds.next_delivery_at IS NOT NULL
       AND ds.next_delivery_at <= $1`,
    [now.toISOString()],
  );

  const results: { id: string; name: string; status: string; errors?: string[] }[] = [];

  for (const schedule of dueSchedules) {
    try {
      const delivery = await executeDelivery(schedule as Record<string, unknown> as Parameters<typeof executeDelivery>[0]);

      // Compute next delivery time
      const nextDelivery = computeNextDelivery(
        {
          frequency: schedule.frequency,
          dayOfWeek: schedule.day_of_week,
          dayOfMonth: schedule.day_of_month,
          deliveryHour: schedule.delivery_hour,
        },
        now,
      );

      const hasErrors = delivery.errors.length > 0;
      const status = hasErrors ? "failed" : "success";

      // Update schedule with delivery timestamp, status, and next delivery
      await client.unsafe(
        `UPDATE dashboard_schedules
         SET last_delivered_at = $1,
             last_status = $2,
             last_error = $3,
             next_delivery_at = $4,
             updated_at = $5
         WHERE id = $6`,
        [
          now.toISOString(),
          status,
          hasErrors ? delivery.errors.join("; ") : null,
          nextDelivery.toISOString(),
          now.toISOString(),
          schedule.id,
        ],
      );

      results.push({
        id: schedule.id,
        name: schedule.name,
        status: hasErrors ? "partial_failure" : "delivered",
        errors: hasErrors ? delivery.errors : undefined,
      });
    } catch (error) {
      // Update the schedule with failure status
      await client.unsafe(
        `UPDATE dashboard_schedules
         SET last_status = 'failed',
             last_error = $1,
             updated_at = $2
         WHERE id = $3`,
        [
          error instanceof Error ? error.message : "unknown error",
          now.toISOString(),
          schedule.id,
        ],
      ).catch(() => {}); // Don't fail the whole batch on status update errors

      results.push({
        id: schedule.id,
        name: schedule.name,
        status: `failed: ${error instanceof Error ? error.message : "unknown"}`,
      });
    }
  }

  return NextResponse.json({
    processed: results.length,
    results,
    processedAt: now.toISOString(),
  });
}

export async function GET(req: NextRequest) {
  return runDashboardDeliveryCron(req);
}

// audit-exempt: system/cron-triggered delivery with no human actor; deliveries are recorded on dashboard_schedules
export async function POST(req: NextRequest) {
  return runDashboardDeliveryCron(req);
}
