import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

/**
 * GET /api/data-quality/settings — read DQ settings from org_config
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const org = await db.query.organizations.findFirst({
    where: eq(organizations.id, ctx.orgId),
  });

  const orgConfig = (org?.orgConfig ?? {}) as Record<string, unknown>;
  return NextResponse.json({ settings: orgConfig.dataQuality ?? null });
}

/**
 * PUT /api/data-quality/settings — save DQ settings to org_config
 */
export async function PUT(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  try {
    const body = await request.json();
    const { settings } = body;

    if (!settings) {
      return NextResponse.json({ error: "Settings object required" }, { status: 400 });
    }

    // Read current org_config and merge DQ settings
    const org = await db.query.organizations.findFirst({
      where: eq(organizations.id, ctx.orgId),
    });

    const currentConfig = (org?.orgConfig ?? {}) as Record<string, unknown>;
    const updatedConfig = { ...currentConfig, dataQuality: settings };

    await db
      .update(organizations)
      .set({
        orgConfig: updatedConfig,
        updatedAt: new Date(),
      })
      .where(eq(organizations.id, ctx.orgId));

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.SETTINGS_UPDATE,
      entityType: "data_quality_settings",
      entityId: ctx.orgId,
      changes: { dataQuality: { before: currentConfig.dataQuality, after: settings } },
      request,
    });

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error("Failed to save DQ settings:", e);
    return NextResponse.json({ error: "Failed to save settings" }, { status: 500 });
  }
}
