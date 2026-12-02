import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { computeNextDelivery, validateSchedule } from "@/lib/dashboard/schedule-engine";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { id: dashboardId } = await params;

  const rows = await client.unsafe(
    `SELECT * FROM dashboard_schedules WHERE org_id = $1 AND dashboard_id = $2 ORDER BY created_at DESC`,
    [ctx.orgId, dashboardId],
  );

  return NextResponse.json({ schedules: rows });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { id: dashboardId } = await params;
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;

  // Handle delete
  if (body.deleteId) {
    await client.unsafe(
      `DELETE FROM dashboard_schedules WHERE id = $1 AND org_id = $2`,
      [body.deleteId, ctx.orgId],
    );
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.DASHBOARD_SCHEDULE_DELETE,
      entityType: "dashboard_schedule",
      entityId: body.deleteId,
      request,
    });
    return NextResponse.json({ deleted: true });
  }

  // Handle toggle enable/disable
  if (body.id && typeof body.enabled === "boolean") {
    await client.unsafe(
      `UPDATE dashboard_schedules SET enabled = $1, updated_at = NOW() WHERE id = $2 AND org_id = $3`,
      [body.enabled, body.id, ctx.orgId],
    );
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.DASHBOARD_SCHEDULE_UPDATE,
      entityType: "dashboard_schedule",
      entityId: body.id,
      changes: { enabled: { before: undefined, after: body.enabled } },
      request,
    });
    return NextResponse.json({ updated: true });
  }

  const validation = validateSchedule(body);
  if (!validation.valid) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }

  const {
    name, frequency, dayOfWeek, dayOfMonth, deliveryHour,
    timezone, recipients, slackWebhookUrl, format,
  } = body;

  const nextDelivery = computeNextDelivery(
    { frequency, dayOfWeek, dayOfMonth, deliveryHour: deliveryHour ?? 8 },
    new Date(),
  );

  const rows = await client.unsafe(
    `INSERT INTO dashboard_schedules
      (org_id, dashboard_id, name, frequency, day_of_week, day_of_month,
       delivery_hour, timezone, recipients, slack_webhook_url, format,
       next_delivery_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING *`,
    [
      ctx.orgId, dashboardId, name, frequency,
      dayOfWeek ?? null, dayOfMonth ?? null,
      deliveryHour ?? 8, timezone ?? "UTC",
      JSON.stringify(recipients || []),
      slackWebhookUrl || null, format ?? "summary",
      nextDelivery.toISOString(), ctx.userId,
    ],
  );

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.DASHBOARD_SCHEDULE_CREATE,
    entityType: "dashboard_schedule",
    entityId: rows[0]?.id as string | undefined,
    changes: { schedule: { before: null, after: { dashboardId, name, frequency } } },
    request,
  });

  return NextResponse.json({ schedule: rows[0], created: true }, { status: 201 });
}
