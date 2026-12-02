import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

/**
 * GET /api/settings/notifications
 * Returns notification channel configuration from org config.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const org = await db.query.organizations.findFirst({
      where: eq(schema.organizations.id, ctx.orgId),
    });

    const config = (org?.orgConfig as Record<string, unknown>) ?? {};
    return NextResponse.json({
      slackWebhookUrl: config.slackWebhookUrl ?? "",
      emailFrom: config.emailFrom ?? "",
      emailRecipients: config.emailRecipients ?? "",
    });
  } catch (e) {
    console.error("Failed to fetch notification settings:", e);
    return NextResponse.json({ error: "Failed to fetch settings" }, { status: 500 });
  }
}

/**
 * PUT /api/settings/notifications
 * Updates notification channel configuration in org config.
 */
export async function PUT(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  try {
    const body = await request.json();
    const { slackWebhookUrl, emailFrom, emailRecipients } = body as {
      slackWebhookUrl?: string;
      emailFrom?: string;
      emailRecipients?: string;
    };

    // Read current org config
    const org = await db.query.organizations.findFirst({
      where: eq(schema.organizations.id, ctx.orgId),
    });

    const currentConfig = (org?.orgConfig as Record<string, unknown>) ?? {};

    // Merge notification settings
    const updatedConfig = {
      ...currentConfig,
      slackWebhookUrl: slackWebhookUrl ?? currentConfig.slackWebhookUrl ?? "",
      emailFrom: emailFrom ?? currentConfig.emailFrom ?? "",
      emailRecipients: emailRecipients ?? currentConfig.emailRecipients ?? "",
    };

    await db
      .update(schema.organizations)
      .set({ orgConfig: updatedConfig, updatedAt: new Date() })
      .where(eq(schema.organizations.id, ctx.orgId));

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.SETTINGS_UPDATE,
      entityType: "notification_settings",
      entityId: ctx.orgId,
      changes: {
        slackWebhookUrl: { before: currentConfig.slackWebhookUrl, after: updatedConfig.slackWebhookUrl },
        emailFrom: { before: currentConfig.emailFrom, after: updatedConfig.emailFrom },
        emailRecipients: { before: currentConfig.emailRecipients, after: updatedConfig.emailRecipients },
      },
      request,
    });

    return NextResponse.json({
      slackWebhookUrl: updatedConfig.slackWebhookUrl,
      emailFrom: updatedConfig.emailFrom,
      emailRecipients: updatedConfig.emailRecipients,
    });
  } catch (e) {
    console.error("Failed to update notification settings:", e);
    return NextResponse.json({ error: "Failed to update settings" }, { status: 500 });
  }
}
