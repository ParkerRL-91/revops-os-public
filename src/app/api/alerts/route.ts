import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import type { AlertRuleConfig } from "@/lib/notifications/rule-dispatch";
import type { EventType } from "@/lib/notifications/event-detector";
import { readJson } from "@/lib/api/read-json";

const VALID_EVENT_TYPES: EventType[] = [
  "deal_stage_change",
  "deal_stale",
  "deal_close_date_slip",
  "deal_amount_change",
  "deal_new",
  "deal_lost",
  "goal_target_miss",
  "forecast_deviation",
  "gtm_new_prospect",
  "gtm_buyer_moved",
  "gtm_new_target_person",
];

const VALID_SEVERITIES: AlertRuleConfig["severity"][] = ["fail", "warn_and_fail", "all"];
const VALID_CHANNELS = ["email", "slack", "in_app"];

/**
 * GET /api/alerts
 *
 * List event-detection alert rules for the current org.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const rows = await db.query.alerts.findMany({
    where: eq(schema.alerts.orgId, ctx.orgId),
    orderBy: (t, { desc }) => [desc(t.createdAt)],
  });

  return NextResponse.json({ rules: rows });
}

/**
 * POST /api/alerts
 *
 * Create a new event-detection alert rule.
 * Body: { name, eventTypes: EventType[], severity, channels, cooldownMinutes?, recipients? }
 */
export async function POST(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { name, eventTypes, severity, channels, cooldownMinutes, recipients } = body as {
    name?: string;
    eventTypes?: string[];
    severity?: string;
    channels?: string[];
    cooldownMinutes?: number;
    recipients?: string[];
  };

  if (!name || typeof name !== "string") {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }
  if (!Array.isArray(eventTypes) || eventTypes.length === 0) {
    return NextResponse.json({ error: "At least one eventType is required" }, { status: 400 });
  }
  if (!eventTypes.every((t) => VALID_EVENT_TYPES.includes(t as EventType))) {
    return NextResponse.json({ error: `eventTypes must be one of: ${VALID_EVENT_TYPES.join(", ")}` }, { status: 400 });
  }
  if (!severity || !VALID_SEVERITIES.includes(severity as AlertRuleConfig["severity"])) {
    return NextResponse.json({ error: `severity must be one of: ${VALID_SEVERITIES.join(", ")}` }, { status: 400 });
  }
  if (!Array.isArray(channels) || channels.length === 0 || !channels.every((c) => VALID_CHANNELS.includes(c))) {
    return NextResponse.json({ error: `channels must be a non-empty array of: ${VALID_CHANNELS.join(", ")}` }, { status: 400 });
  }
  if (channels.includes("email") && (!Array.isArray(recipients) || recipients.length === 0)) {
    return NextResponse.json({ error: "recipients is required when the email channel is selected" }, { status: 400 });
  }

  const config: AlertRuleConfig = {
    eventTypes: eventTypes as EventType[],
    severity: severity as AlertRuleConfig["severity"],
    cooldownMinutes: cooldownMinutes ?? undefined,
  };

  const [rule] = await db
    .insert(schema.alerts)
    .values({
      orgId: ctx.orgId,
      name,
      type: "event_rule",
      config: { ...config, recipients: recipients ?? undefined },
      channels,
      enabled: true,
      createdBy: ctx.userId,
    })
    .returning();

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.ALERT_CREATE,
    entityType: "alert",
    entityId: rule.id,
    changes: { alert: { before: null, after: { name: rule.name, eventTypes, severity, channels } } },
    request,
  });

  return NextResponse.json({ rule, created: true });
}
