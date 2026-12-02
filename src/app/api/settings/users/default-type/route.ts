import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { USER_TYPES, parseUserType } from "@/lib/auth/user-types";
import { db, schema } from "@/lib/db";
import { logAuditEvent } from "@/lib/audit";

/**
 * GET /api/settings/users/default-type
 *
 * Returns the org default user type and every teammate's current type
 * ({ defaultType, userTypes: { [userId]: type } }) for the Team Members tab.
 * The static segment takes precedence over any dynamic [id] sibling.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const [org] = await db
    .select({ defaultType: schema.organizations.defaultUserType })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, ctx.orgId))
    .limit(1);
  const rows = await db
    .select({ id: schema.users.id, userType: schema.users.userType })
    .from(schema.users)
    .where(eq(schema.users.orgId, ctx.orgId));

  return NextResponse.json({
    defaultType: org?.defaultType ?? "revops",
    userTypes: Object.fromEntries(rows.map((r) => [r.id, r.userType])),
  });
}

/**
 * PUT /api/settings/users/default-type
 *
 * Admin-only. Sets the user type new users of the org start with. Existing
 * users are unchanged. Body: { defaultType }.
 */
export async function PUT(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const denied = requireRole(ctx, "admin", "change the default user type");
  if (denied) return denied;

  const body = (await request.json().catch(() => null)) as { defaultType?: unknown } | null;
  const defaultType = parseUserType(body?.defaultType);
  if (!defaultType) {
    return NextResponse.json(
      { error: `defaultType must be one of: ${USER_TYPES.join(", ")}` },
      { status: 400 }
    );
  }

  const [org] = await db
    .select({ defaultType: schema.organizations.defaultUserType })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, ctx.orgId))
    .limit(1);
  if (!org) {
    return NextResponse.json({ error: "Organization not found" }, { status: 404 });
  }

  await db
    .update(schema.organizations)
    .set({ defaultUserType: defaultType, updatedAt: new Date() })
    .where(eq(schema.organizations.id, ctx.orgId));

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: "org.default_user_type_update",
    entityType: "organization",
    entityId: ctx.orgId,
    changes: { defaultUserType: { before: org.defaultType, after: defaultType } },
    request,
  });

  return NextResponse.json({ defaultType });
}
