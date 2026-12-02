import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { computeNextRun } from "@/lib/data-quality/engine";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

/**
 * PATCH /api/data-quality/checks/[id]
 *
 * Toggle a check's enabled state. Body: { enabled: boolean }.
 *
 * Manual runs (run/route.ts) already skip disabled checks. The scheduled
 * path (executeScheduledChecks) selects on nextRunAt without an enabled
 * filter, so disabling also clears nextRunAt — and re-enabling recomputes
 * it — to keep disabled checks out of cron runs too.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const { id } = await params;

  const check = await db.query.dataQualityChecks.findFirst({
    where: and(
      eq(schema.dataQualityChecks.id, id),
      eq(schema.dataQualityChecks.orgId, ctx.orgId)
    ),
  });
  if (!check) {
    return NextResponse.json({ error: "Check not found" }, { status: 404 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { enabled } = body as { enabled?: unknown };
  if (typeof enabled !== "boolean") {
    return NextResponse.json({ error: "enabled must be a boolean" }, { status: 400 });
  }

  const nextRunAt =
    enabled && check.schedule && check.scheduleEnabled
      ? computeNextRun(check.schedule)
      : null;

  await db
    .update(schema.dataQualityChecks)
    .set({ enabled, nextRunAt, updatedAt: new Date() })
    .where(eq(schema.dataQualityChecks.id, id));

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.DQ_CHECK_TOGGLE,
    entityType: "data_quality_check",
    entityId: id,
    changes: { enabled: { before: check.enabled, after: enabled } },
    request,
  });

  return NextResponse.json({ success: true, enabled, nextRunAt });
}
