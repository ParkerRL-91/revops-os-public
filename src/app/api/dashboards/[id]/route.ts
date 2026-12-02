import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

// GET /api/dashboards/:id — get a single dashboard
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { id } = await params;

  const [dashboard] = await db
    .select()
    .from(schema.dashboards)
    .where(
      and(eq(schema.dashboards.id, id), eq(schema.dashboards.orgId, ctx.orgId))
    )
    .limit(1);

  if (!dashboard) {
    return NextResponse.json(
      { error: "Dashboard not found" },
      { status: 404 }
    );
  }

  return NextResponse.json({ dashboard });
}

// PUT /api/dashboards/:id — update dashboard config
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { id } = await params;

  const [existing] = await db
    .select()
    .from(schema.dashboards)
    .where(
      and(eq(schema.dashboards.id, id), eq(schema.dashboards.orgId, ctx.orgId))
    )
    .limit(1);

  if (!existing) {
    return NextResponse.json(
      { error: "Dashboard not found" },
      { status: 404 }
    );
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { name, description, config } = body;

  const [updated] = await db
    .update(schema.dashboards)
    .set({
      ...(name !== undefined && { name }),
      ...(description !== undefined && { description }),
      ...(config !== undefined && { config }),
      updatedAt: new Date(),
    })
    .where(
      and(eq(schema.dashboards.id, id), eq(schema.dashboards.orgId, ctx.orgId))
    )
    .returning();

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.DASHBOARD_UPDATE,
    entityType: "dashboard",
    entityId: id,
    changes: {
      name: { before: existing.name, after: updated.name },
      description: { before: existing.description, after: updated.description },
    },
    request,
  });

  return NextResponse.json({ dashboard: updated });
}

// DELETE /api/dashboards/:id — delete a dashboard
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { id } = await params;

  const [existing] = await db
    .select()
    .from(schema.dashboards)
    .where(
      and(eq(schema.dashboards.id, id), eq(schema.dashboards.orgId, ctx.orgId))
    )
    .limit(1);

  if (!existing) {
    return NextResponse.json(
      { error: "Dashboard not found" },
      { status: 404 }
    );
  }

  await db
    .delete(schema.dashboards)
    .where(
      and(eq(schema.dashboards.id, id), eq(schema.dashboards.orgId, ctx.orgId))
    );

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.DASHBOARD_DELETE,
    entityType: "dashboard",
    entityId: id,
    changes: { dashboard: { before: { name: existing.name }, after: null } },
    request,
  });

  return NextResponse.json({ deleted: true });
}
