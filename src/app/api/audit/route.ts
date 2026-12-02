import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { queryAuditLog } from "@/lib/audit";

/**
 * GET /api/audit
 * Query params: action, entityType, userId, from, to, limit, offset
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  // Only admin can view audit log
  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const url = new URL(request.url);
  const action = url.searchParams.get("action") ?? undefined;
  const entityType = url.searchParams.get("entityType") ?? undefined;
  const userId = url.searchParams.get("userId") ?? undefined;
  const from = url.searchParams.get("from") ? new Date(url.searchParams.get("from")!) : undefined;
  const to = url.searchParams.get("to") ? new Date(url.searchParams.get("to")!) : undefined;
  const limit = parseInt(url.searchParams.get("limit") ?? "50");
  const offset = parseInt(url.searchParams.get("offset") ?? "0");

  const result = await queryAuditLog({
    orgId: ctx.orgId,
    action,
    entityType,
    userId,
    from,
    to,
    limit,
    offset,
  });

  return NextResponse.json(result);
}
