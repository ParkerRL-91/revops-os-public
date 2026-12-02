import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";

/**
 * GET /api/notifications?limit=20&unreadOnly=true&type=&severity=
 *
 * List notifications for the current user.
 */
export async function GET(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const url = new URL(request.url);
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "20"), 100);
  const offset = parseInt(url.searchParams.get("offset") || "0");
  const unreadOnly = url.searchParams.get("unreadOnly") === "true";
  const typeFilter = url.searchParams.get("type") || null;
  const severityFilter = url.searchParams.get("severity") || null;

  let where = `WHERE n.org_id = $1 AND (n.user_id = $2 OR n.user_id IS NULL)`;
  const params: (string | number)[] = [ctx.orgId, ctx.userId];
  let paramIdx = 3;

  if (unreadOnly) {
    where += ` AND n.read = false`;
  }
  if (typeFilter) {
    where += ` AND n.source_type = $${paramIdx}`;
    params.push(typeFilter);
    paramIdx++;
  }
  if (severityFilter) {
    where += ` AND n.severity = $${paramIdx}`;
    params.push(severityFilter);
    paramIdx++;
  }

  const rows = await client.unsafe(`
    SELECT n.id, n.title, n.message, n.type, n.source_type AS "sourceType",
           n.source_id AS "sourceId", n.read, n.read_at AS "readAt",
           n.entity_type AS "entityType", n.entity_id AS "entityId",
           n.severity, n.created_at AS "createdAt"
    FROM notifications n
    ${where}
    ORDER BY n.created_at DESC
    LIMIT $${paramIdx} OFFSET $${paramIdx + 1}
  `, [...params, limit, offset]);

  return NextResponse.json({ notifications: rows });
}
