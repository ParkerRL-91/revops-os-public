import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

type VisibilityRole = "viewer" | "manager" | "admin";
type VisibilityConfig = Record<string, VisibilityRole>;

const VALID_ROLES: VisibilityRole[] = ["viewer", "manager", "admin"];

/**
 * GET /api/settings/field-visibility
 * Returns the org's field visibility config (keyed by "{objectType}.{field}").
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, ctx.orgId),
  });

  const config = (org?.orgConfig as Record<string, unknown>) ?? {};
  return NextResponse.json({
    fieldVisibility: (config.fieldVisibility as VisibilityConfig) ?? {},
  });
}

/**
 * PUT /api/settings/field-visibility
 * Replaces the org's field visibility config.
 * Body: { fieldVisibility: Record<"{objectType}.{field}", "viewer"|"manager"|"admin"> }
 */
export async function PUT(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  let body: { fieldVisibility?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const incoming = body.fieldVisibility;
  if (typeof incoming !== "object" || incoming === null || Array.isArray(incoming)) {
    return NextResponse.json(
      { error: "fieldVisibility must be an object" },
      { status: 400 }
    );
  }

  const nextConfig: VisibilityConfig = {};
  for (const [key, value] of Object.entries(incoming as Record<string, unknown>)) {
    if (typeof value !== "string" || !VALID_ROLES.includes(value as VisibilityRole)) {
      return NextResponse.json(
        { error: `Invalid role for "${key}": must be one of ${VALID_ROLES.join(", ")}` },
        { status: 400 }
      );
    }
    nextConfig[key] = value as VisibilityRole;
  }

  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, ctx.orgId),
  });

  const currentConfig = (org?.orgConfig as Record<string, unknown>) ?? {};
  const previousFieldVisibility = (currentConfig.fieldVisibility as VisibilityConfig) ?? {};

  const updatedConfig = {
    ...currentConfig,
    fieldVisibility: nextConfig,
  };

  await db
    .update(schema.organizations)
    .set({ orgConfig: updatedConfig, updatedAt: new Date() })
    .where(eq(schema.organizations.id, ctx.orgId));

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.SETTINGS_UPDATE,
    entityType: "field_visibility",
    entityId: ctx.orgId,
    changes: {
      fieldVisibility: { before: previousFieldVisibility, after: nextConfig },
    },
    request,
  });

  return NextResponse.json({ fieldVisibility: nextConfig });
}
