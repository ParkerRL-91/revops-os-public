import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { seedDefaultDashboards } from "@/lib/dashboards/seed-defaults";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

/**
 * POST /api/dashboards/seed — Create default dashboards with pre-built reports.
 *
 * Creates 3 dashboards (Sales Executive, Pipeline Operations, Team Performance)
 * with ~10 widgets each. Also creates and runs 14 recipes to power dataset-based widgets.
 *
 * Idempotent: skips recipes and dashboards that already exist by name.
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  // Seeding creates recipes, overwrites seeded recipe configs and runs them:
  // the same bar as creating and editing recipes.
  const denied = requireRole(ctx, "manager", "seed default dashboards");
  if (denied) return denied;

  try {
    const result = await seedDefaultDashboards(ctx.orgId);

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.DASHBOARD_SEED,
      entityType: "dashboard",
      changes: { seed: { before: null, after: result } },
      request,
    });

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Seed failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
