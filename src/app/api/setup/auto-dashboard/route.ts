import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { DASHBOARD_TEMPLATES, instantiateTemplate } from "@/lib/dashboard/templates";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

/**
 * POST /api/setup/auto-dashboard — generate a starter dashboard
 * Uses the "pipeline_health" template by default.
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  // Check if a default dashboard already exists
  const existing = await client.unsafe(
    `SELECT id FROM dashboards WHERE org_id = $1 AND is_default = true LIMIT 1`,
    [ctx.orgId]
  );

  if ((existing as unknown as Array<{ id: string }>).length > 0) {
    return NextResponse.json({ dashboardId: (existing as unknown as Array<{ id: string }>)[0].id });
  }

  // Use pipeline_health template as the starter
  const template = DASHBOARD_TEMPLATES.find((t) => t.id === "pipeline_health") || DASHBOARD_TEMPLATES[0];
  const config = instantiateTemplate(template);

  const result = await client.unsafe(
    `INSERT INTO dashboards (org_id, name, description, config, is_default, created_by)
     VALUES ($1, $2, $3, $4, true, $5)
     RETURNING id`,
    [
      ctx.orgId,
      "Getting Started Dashboard",
      "Auto-generated starter dashboard with pipeline health metrics",
      JSON.stringify(config),
      ctx.userId,
    ]
  );

  const dashboardId = (result as unknown as Array<{ id: string }>)[0]?.id;

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.DASHBOARD_CREATE,
    entityType: "dashboard",
    entityId: dashboardId,
    changes: { dashboard: { before: null, after: { name: "Getting Started Dashboard", template: template.id } } },
    request,
  });

  return NextResponse.json({ dashboardId });
}
