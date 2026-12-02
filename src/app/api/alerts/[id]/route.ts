import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

/**
 * PATCH /api/alerts/[id]
 *
 * Update an alert rule — enable/disable, or change channels/config.
 * Body: { enabled?, name?, channels?, config? }
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const { id } = await params;

  const existing = await db.query.alerts.findFirst({
    where: and(eq(schema.alerts.id, id), eq(schema.alerts.orgId, ctx.orgId)),
  });
  if (!existing) {
    return NextResponse.json({ error: "Alert rule not found" }, { status: 404 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { enabled, name, channels, config } = body as {
    enabled?: boolean;
    name?: string;
    channels?: string[];
    config?: Record<string, unknown>;
  };

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (enabled !== undefined) updates.enabled = enabled;
  if (name !== undefined) updates.name = name;
  if (channels !== undefined) updates.channels = channels;
  if (config !== undefined) updates.config = config;

  const [rule] = await db
    .update(schema.alerts)
    .set(updates)
    .where(and(eq(schema.alerts.id, id), eq(schema.alerts.orgId, ctx.orgId)))
    .returning();

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.ALERT_UPDATE,
    entityType: "alert",
    entityId: id,
    changes: {
      enabled: { before: existing.enabled, after: rule.enabled },
      name: { before: existing.name, after: rule.name },
    },
    request,
  });

  return NextResponse.json({ rule });
}

/**
 * DELETE /api/alerts/[id]
 */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const { id } = await params;

  const existing = await db.query.alerts.findFirst({
    where: and(eq(schema.alerts.id, id), eq(schema.alerts.orgId, ctx.orgId)),
  });
  if (!existing) {
    return NextResponse.json({ error: "Alert rule not found" }, { status: 404 });
  }

  await db.delete(schema.alerts).where(and(eq(schema.alerts.id, id), eq(schema.alerts.orgId, ctx.orgId)));

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.ALERT_DELETE,
    entityType: "alert",
    entityId: id,
    changes: { alert: { before: { name: existing.name }, after: null } },
    request,
  });

  return NextResponse.json({ success: true });
}
