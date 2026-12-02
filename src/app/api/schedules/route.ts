/**
 * Cross-dashboard schedule management API.
 *
 * GET  /api/schedules — list all schedules for the org
 * POST /api/schedules — create, update, delete, toggle, or preview schedules
 */

import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import {
  computeNextDelivery,
  validateSchedule,
  executeDelivery,
} from "@/lib/dashboard/schedule-engine";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const rows = await client.unsafe(
    `SELECT ds.*, d.name as dashboard_name
     FROM dashboard_schedules ds
     JOIN dashboards d ON d.id = ds.dashboard_id AND d.org_id = ds.org_id
     WHERE ds.org_id = $1
     ORDER BY ds.created_at DESC`,
    [ctx.orgId],
  );

  return NextResponse.json({ schedules: rows });
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;

  // ── Delete ──
  if (body.action === "delete" && body.id) {
    await client.unsafe(
      `DELETE FROM dashboard_schedules WHERE id = $1 AND org_id = $2`,
      [body.id, ctx.orgId],
    );
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.SCHEDULE_DELETE,
      entityType: "dashboard_schedule",
      entityId: body.id,
      request,
    });
    return NextResponse.json({ deleted: true });
  }

  // ── Toggle enabled/disabled ──
  if (body.action === "toggle" && body.id) {
    const rows = await client.unsafe(
      `UPDATE dashboard_schedules
       SET enabled = NOT enabled, updated_at = NOW()
       WHERE id = $1 AND org_id = $2
       RETURNING enabled`,
      [body.id, ctx.orgId],
    );
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.SCHEDULE_UPDATE,
      entityType: "dashboard_schedule",
      entityId: body.id,
      changes: { enabled: { before: undefined, after: rows[0]?.enabled } },
      request,
    });
    return NextResponse.json({ toggled: true, enabled: rows[0]?.enabled });
  }

  // ── Send preview / send now ──
  if (body.action === "preview" && body.id) {
    const rows = await client.unsafe(
      `SELECT ds.*, d.name as dashboard_name
       FROM dashboard_schedules ds
       JOIN dashboards d ON d.id = ds.dashboard_id
       WHERE ds.id = $1 AND ds.org_id = $2`,
      [body.id, ctx.orgId],
    );
    if (!rows.length) {
      return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
    }

    const schedule = rows[0] as Record<string, unknown> as Parameters<typeof executeDelivery>[0];
    const result = await executeDelivery(schedule);

    return NextResponse.json({
      preview: true,
      emailSent: result.emailSent,
      slackSent: result.slackSent,
      errors: result.errors,
    });
  }

  // ── Update existing ──
  if (body.action === "update" && body.id) {
    const {
      name, frequency, dayOfWeek, dayOfMonth, deliveryHour,
      timezone, recipients, slackWebhookUrl, format,
    } = body;

    const validation = validateSchedule({ name, frequency, dayOfWeek, dayOfMonth, deliveryHour, recipients, slackWebhookUrl });
    if (!validation.valid) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

    const nextDelivery = computeNextDelivery(
      { frequency, dayOfWeek, dayOfMonth, deliveryHour },
      new Date(),
    );

    await client.unsafe(
      `UPDATE dashboard_schedules
       SET name = $1, frequency = $2, day_of_week = $3, day_of_month = $4,
           delivery_hour = $5, timezone = $6, recipients = $7,
           slack_webhook_url = $8, format = $9, next_delivery_at = $10,
           updated_at = NOW()
       WHERE id = $11 AND org_id = $12`,
      [
        name, frequency, dayOfWeek ?? null, dayOfMonth ?? null,
        deliveryHour ?? 8, timezone ?? "UTC",
        JSON.stringify(recipients || []),
        slackWebhookUrl || null, format ?? "summary",
        nextDelivery.toISOString(), body.id, ctx.orgId,
      ],
    );

    return NextResponse.json({ updated: true });
  }

  // ── Create new ──
  if (body.action === "create") {
    const {
      dashboardId, name, frequency, dayOfWeek, dayOfMonth,
      deliveryHour, timezone, recipients, slackWebhookUrl, format,
    } = body;

    if (!dashboardId) {
      return NextResponse.json({ error: "Dashboard is required" }, { status: 400 });
    }

    const validation = validateSchedule({ name, frequency, dayOfWeek, dayOfMonth, deliveryHour, recipients, slackWebhookUrl });
    if (!validation.valid) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }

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

    return NextResponse.json({ schedule: rows[0], created: true }, { status: 201 });
  }

  return NextResponse.json({ error: "Invalid action" }, { status: 400 });
}
