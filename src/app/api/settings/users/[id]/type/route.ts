import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { USER_TYPES, parseUserType } from "@/lib/auth/user-types";
import { db, schema } from "@/lib/db";
import { logAuditEvent } from "@/lib/audit";

/**
 * PUT /api/settings/users/[id]/type
 *
 * Admin-only. Sets a teammate's persona (user type) in the caller's org,
 * independent of their permission role. Body: { userType }.
 */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const denied = requireRole(ctx, "admin", "change a user type");
  if (denied) return denied;

  const body = (await request.json().catch(() => null)) as { userType?: unknown } | null;
  const userType = parseUserType(body?.userType);
  if (!userType) {
    return NextResponse.json(
      { error: `userType must be one of: ${USER_TYPES.join(", ")}` },
      { status: 400 }
    );
  }

  const { id } = await params;
  const [target] = await db
    .select({ id: schema.users.id, userType: schema.users.userType })
    .from(schema.users)
    .where(and(eq(schema.users.id, id), eq(schema.users.orgId, ctx.orgId)))
    .limit(1);
  if (!target) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  await db
    .update(schema.users)
    .set({ userType, updatedAt: new Date() })
    .where(and(eq(schema.users.id, id), eq(schema.users.orgId, ctx.orgId)));

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: "user.type_update",
    entityType: "user",
    entityId: id,
    changes: { userType: { before: target.userType, after: userType } },
    request,
  });

  return NextResponse.json({ user: { id, userType } });
}
