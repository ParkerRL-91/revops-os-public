import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { readJson } from "@/lib/api/read-json";

/**
 * PATCH /api/notifications/read
 *
 * Mark notification(s) as read.
 * Body: { id: string } — mark single notification
 * Body: { all: true } — mark all as read
 */
// audit-exempt: pure telemetry — marks a notification read for the current user
export async function PATCH(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const now = new Date().toISOString();

  if (body.all === true) {
    await client.unsafe(`
      UPDATE notifications SET read = true, read_at = $3
      WHERE org_id = $1 AND (user_id = $2 OR user_id IS NULL) AND read = false
    `, [ctx.orgId, ctx.userId, now]);
    return NextResponse.json({ success: true });
  }

  if (body.id) {
    await client.unsafe(`
      UPDATE notifications SET read = true, read_at = $3
      WHERE id = $1 AND org_id = $2
    `, [body.id, ctx.orgId, now]);
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: "Provide id or all:true" }, { status: 400 });
}
