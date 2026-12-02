import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import type { AlertConfig } from "@/lib/automation/alert-dispatcher";
import { readJson } from "@/lib/api/read-json";

const VALID_SEVERITIES: AlertConfig["severity"][] = ["fail", "warn_and_fail", "all"];
const VALID_CHANNELS = ["email", "slack", "in_app"];

/**
 * PUT /api/data-quality/checks/[id]/alert
 *
 * Set or clear the `alertConfig` for a data quality check.
 * Body: { enabled: false } to clear, or { enabled: true, channels, severity, cooldownMinutes? }
 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const { id } = await params;

  const check = await db.query.dataQualityChecks.findFirst({
    where: and(eq(schema.dataQualityChecks.id, id), eq(schema.dataQualityChecks.orgId, ctx.orgId)),
  });
  if (!check) {
    return NextResponse.json({ error: "Check not found" }, { status: 404 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { enabled, channels, severity, cooldownMinutes } = body as {
    enabled?: boolean;
    channels?: string[];
    severity?: string;
    cooldownMinutes?: number;
  };

  if (enabled === false) {
    await db
      .update(schema.dataQualityChecks)
      .set({ alertConfig: null, updatedAt: new Date() })
      .where(eq(schema.dataQualityChecks.id, id));

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.DQ_CHECK_ALERT_UPDATE,
      entityType: "data_quality_check",
      entityId: id,
      changes: { alertConfig: { before: check.alertConfig, after: null } },
      request,
    });

    return NextResponse.json({ success: true, alertConfig: null });
  }

  if (!Array.isArray(channels) || channels.length === 0 || !channels.every((c) => VALID_CHANNELS.includes(c))) {
    return NextResponse.json({ error: `channels must be a non-empty array of: ${VALID_CHANNELS.join(", ")}` }, { status: 400 });
  }
  if (!severity || !VALID_SEVERITIES.includes(severity as AlertConfig["severity"])) {
    return NextResponse.json({ error: `severity must be one of: ${VALID_SEVERITIES.join(", ")}` }, { status: 400 });
  }

  const alertConfig: AlertConfig = {
    channels: channels as AlertConfig["channels"],
    severity: severity as AlertConfig["severity"],
    cooldownMinutes: cooldownMinutes ?? undefined,
  };

  await db
    .update(schema.dataQualityChecks)
    .set({ alertConfig, updatedAt: new Date() })
    .where(eq(schema.dataQualityChecks.id, id));

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.DQ_CHECK_ALERT_UPDATE,
    entityType: "data_quality_check",
    entityId: id,
    changes: { alertConfig: { before: check.alertConfig, after: alertConfig } },
    request,
  });

  return NextResponse.json({ success: true, alertConfig });
}
