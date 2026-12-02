import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";

/**
 * GET /api/notifications/count
 *
 * Returns unread notification count for the current user.
 * Lightweight — designed for polling (every 30s).
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const rows = await client.unsafe(`
    SELECT COUNT(*)::int AS count
    FROM notifications
    WHERE org_id = $1 AND (user_id = $2 OR user_id IS NULL) AND read = false
  `, [ctx.orgId, ctx.userId]);

  return NextResponse.json({ count: rows[0]?.count ?? 0 });
}
