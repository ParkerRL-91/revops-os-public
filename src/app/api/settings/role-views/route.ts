import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

export interface RoleViewConfig {
  [role: string]: {
    hiddenPages: string[];
  };
}

const DEFAULT_ROLE_VIEWS: RoleViewConfig = {
  admin: { hiddenPages: [] },
  manager: { hiddenPages: [] },
  rep: { hiddenPages: ["/settings", "/audit", "/automation", "/recipes", "/data-quality"] },
  viewer: { hiddenPages: ["/settings", "/audit", "/automation", "/recipes", "/data-quality"] },
};

/**
 * GET /api/settings/role-views
 *
 * Role-view visibility config is tenant-scoped, stored in
 * organizations.orgConfig.roleViews (see for the arr-config/
 * org-settings precedent for this storage pattern).
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, ctx.orgId),
  });

  const orgConfig = (org?.orgConfig as Record<string, unknown>) ?? {};
  const saved = (orgConfig.roleViews as RoleViewConfig | undefined) ?? {};
  const config: RoleViewConfig = { ...DEFAULT_ROLE_VIEWS, ...saved };

  return NextResponse.json(config);
}

/**
 * PUT /api/settings/role-views
 */
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;

  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, ctx.orgId),
  });

  const orgConfig = (org?.orgConfig as Record<string, unknown>) ?? {};
  const previousRoleViews: RoleViewConfig = {
    ...DEFAULT_ROLE_VIEWS,
    ...((orgConfig.roleViews as RoleViewConfig | undefined) ?? {}),
  };

  const merged: RoleViewConfig = { ...previousRoleViews, ...body };

  await db
    .update(schema.organizations)
    .set({
      orgConfig: { ...orgConfig, roleViews: merged },
      updatedAt: new Date(),
    })
    .where(eq(schema.organizations.id, ctx.orgId));

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.SETTINGS_UPDATE,
    entityType: "role_views",
    entityId: ctx.orgId,
    changes: {
      roleViews: { before: previousRoleViews, after: merged },
    },
    request,
  });

  return NextResponse.json(merged);
}
