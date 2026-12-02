import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { eq, and, ne } from "drizzle-orm";
import type { UserRole } from "@/types";
import { readJson } from "@/lib/api/read-json";

const VALID_ROLES: UserRole[] = ["admin", "manager", "viewer"];

/**
 * PATCH /api/settings/users/[id]/role
 *
 * Admin-only. Changes a teammate's role within the caller's org.
 * Body: { role: "admin" | "manager" | "viewer" }
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { role } = body as { role?: string };

  if (!role || !VALID_ROLES.includes(role as UserRole)) {
    return NextResponse.json(
      { error: `role must be one of: ${VALID_ROLES.join(", ")}` },
      { status: 400 }
    );
  }

  const { id } = await params;

  const target = await db.query.users.findFirst({
    where: and(eq(schema.users.id, id), eq(schema.users.orgId, ctx.orgId)),
  });

  if (!target) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const oldRole = target.role;

  if (oldRole === "admin" && role !== "admin") {
    const otherAdmin = await db.query.users.findFirst({
      where: and(
        eq(schema.users.orgId, ctx.orgId),
        eq(schema.users.role, "admin"),
        ne(schema.users.id, id)
      ),
    });
    if (!otherAdmin) {
      return NextResponse.json(
        { error: "Cannot change role — this is the last remaining admin" },
        { status: 409 }
      );
    }
  }

  const [updated] = await db
    .update(schema.users)
    .set({ role, updatedAt: new Date() })
    .where(and(eq(schema.users.id, id), eq(schema.users.orgId, ctx.orgId)))
    .returning();

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.USER_ROLE_UPDATE,
    entityType: "user",
    entityId: id,
    changes: { role: { before: oldRole, after: role } },
    request,
  });

  return NextResponse.json({ user: updated });
}
