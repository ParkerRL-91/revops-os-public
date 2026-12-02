import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, desc } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

// GET /api/dashboards — list all dashboards for the org
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const rows = await db
    .select()
    .from(schema.dashboards)
    .where(eq(schema.dashboards.orgId, ctx.orgId))
    .orderBy(desc(schema.dashboards.createdAt));

  return NextResponse.json({ dashboards: rows });
}

// POST /api/dashboards — create a new dashboard
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { name, description, config } = body;

  if (!name) {
    return NextResponse.json(
      { error: "Name is required" },
      { status: 400 }
    );
  }

  const [dashboard] = await db
    .insert(schema.dashboards)
    .values({
      orgId: ctx.orgId,
      name,
      description: description || null,
      config: config || { widgets: [], layout: [] },
      createdBy: ctx.userId,
    })
    .returning();

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.DASHBOARD_CREATE,
    entityType: "dashboard",
    entityId: dashboard.id,
    changes: { dashboard: { before: null, after: { name: dashboard.name } } },
    request,
  });

  return NextResponse.json({ dashboard, created: true }, { status: 201 });
}
