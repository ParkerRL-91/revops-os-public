import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { computeNextRun } from "@/lib/data-quality/engine";

/**
 * PUT /api/data-quality/schedule
 *
 * Update the schedule for a specific data quality check.
 * Body: { checkId, schedule?, scheduleEnabled? }
 */
export async function PUT(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  try {
    const body = await request.json();
    const { checkId, schedule, scheduleEnabled } = body as {
      checkId: string;
      schedule?: string | null;
      scheduleEnabled?: boolean;
    };

    if (!checkId) {
      return NextResponse.json({ error: "checkId is required" }, { status: 400 });
    }

    // Verify check belongs to this org
    const check = await db.query.dataQualityChecks.findFirst({
      where: and(
        eq(schema.dataQualityChecks.id, checkId),
        eq(schema.dataQualityChecks.orgId, ctx.orgId)
      ),
    });

    if (!check) {
      return NextResponse.json({ error: "Check not found" }, { status: 404 });
    }

    if (!check.enabled) {
      return NextResponse.json(
        { error: "Cannot update schedule for a disabled check — enable it first" },
        { status: 409 }
      );
    }

    // Validate cron expression if provided
    const newSchedule = schedule !== undefined ? schedule : check.schedule;
    let nextRunAt: Date | null = null;
    if (newSchedule && (scheduleEnabled ?? check.scheduleEnabled)) {
      nextRunAt = computeNextRun(newSchedule);
      if (!nextRunAt) {
        return NextResponse.json({ error: "Invalid cron expression" }, { status: 400 });
      }
    }

    // Update
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (schedule !== undefined) updates.schedule = schedule;
    if (scheduleEnabled !== undefined) updates.scheduleEnabled = scheduleEnabled;
    updates.nextRunAt = nextRunAt;

    await db
      .update(schema.dataQualityChecks)
      .set(updates)
      .where(eq(schema.dataQualityChecks.id, checkId));

    return NextResponse.json({ success: true, nextRunAt });
  } catch (e) {
    console.error("Failed to update schedule:", e);
    return NextResponse.json({ error: "Failed to update schedule" }, { status: 500 });
  }
}
