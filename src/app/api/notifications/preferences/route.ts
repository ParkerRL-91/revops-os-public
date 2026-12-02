import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { readJson } from "@/lib/api/read-json";

/**
 * GET /api/notifications/preferences
 *
 * Returns the current user's notification preferences.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const rows = await client.unsafe(`
    SELECT id, event_type AS "eventType", channels,
           quiet_hours_start AS "quietHoursStart",
           quiet_hours_end AS "quietHoursEnd",
           email_digest AS "emailDigest",
           updated_at AS "updatedAt"
    FROM notification_preferences
    WHERE org_id = $1 AND user_id = $2
    ORDER BY event_type
  `, [ctx.orgId, ctx.userId]);

  return NextResponse.json({ preferences: rows });
}

/**
 * PUT /api/notifications/preferences
 *
 * Upsert notification preferences for the current user.
 * Body: { eventType: string, channels: { in_app, email, slack }, emailDigest?: boolean, quietHoursStart?: number, quietHoursEnd?: number }
 */
// audit-exempt: per-user notification preference, not org-financial state
export async function PUT(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { eventType, channels, emailDigest, quietHoursStart, quietHoursEnd } = body;

  if (!eventType || !channels) {
    return NextResponse.json({ error: "eventType and channels required" }, { status: 400 });
  }

  // Upsert
  const existing = await client.unsafe(`
    SELECT id FROM notification_preferences
    WHERE org_id = $1 AND user_id = $2 AND event_type = $3
  `, [ctx.orgId, ctx.userId, eventType]);

  if (existing.length > 0) {
    await client.unsafe(`
      UPDATE notification_preferences
      SET channels = $1, email_digest = $2, quiet_hours_start = $3, quiet_hours_end = $4, updated_at = NOW()
      WHERE org_id = $5 AND user_id = $6 AND event_type = $7
    `, [JSON.stringify(channels), emailDigest ?? true, quietHoursStart ?? null, quietHoursEnd ?? null, ctx.orgId, ctx.userId, eventType]);
  } else {
    await client.unsafe(`
      INSERT INTO notification_preferences (org_id, user_id, event_type, channels, email_digest, quiet_hours_start, quiet_hours_end)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
    `, [ctx.orgId, ctx.userId, eventType, JSON.stringify(channels), emailDigest ?? true, quietHoursStart ?? null, quietHoursEnd ?? null]);
  }

  return NextResponse.json({ success: true });
}
