import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { requireRole } from "@/lib/auth/permissions";
import { readJson } from "@/lib/api/read-json";

// GET /api/reports/:id — get a single report
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { id } = await params;

  const [report] = await db
    .select()
    .from(schema.reports)
    .where(and(eq(schema.reports.id, id), eq(schema.reports.orgId, ctx.orgId)))
    .limit(1);

  if (!report) {
    return NextResponse.json({ error: "Report not found" }, { status: 404 });
  }

  return NextResponse.json({ report });
}

// PATCH /api/reports/:id — update a report
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const denied = requireRole(ctx, "manager", "update reports");
  if (denied) return denied;

  const { id } = await params;

  const [existing] = await db
    .select()
    .from(schema.reports)
    .where(and(eq(schema.reports.id, id), eq(schema.reports.orgId, ctx.orgId)))
    .limit(1);

  if (!existing) {
    return NextResponse.json({ error: "Report not found" }, { status: 404 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const {
    name,
    description,
    columns,
    sortConfig,
    filterConfig,
    chartConfig,
    displayMode,
    scheduleEnabled,
    scheduleCron,
    scheduleRecipients,
    isFavorite,
  } = body;

  const [updated] = await db
    .update(schema.reports)
    .set({
      ...(name !== undefined && { name }),
      ...(description !== undefined && { description }),
      ...(columns !== undefined && { columns }),
      ...(sortConfig !== undefined && { sortConfig }),
      ...(filterConfig !== undefined && { filterConfig }),
      ...(chartConfig !== undefined && { chartConfig }),
      ...(displayMode !== undefined && { displayMode }),
      ...(scheduleEnabled !== undefined && { scheduleEnabled }),
      ...(scheduleCron !== undefined && { scheduleCron }),
      ...(scheduleRecipients !== undefined && { scheduleRecipients }),
      ...(isFavorite !== undefined && { isFavorite }),
      updatedAt: new Date(),
    })
    .where(and(eq(schema.reports.id, id), eq(schema.reports.orgId, ctx.orgId)))
    .returning();

  return NextResponse.json({ report: updated, updated: true });
}

// DELETE /api/reports/:id — delete a report
export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const denied = requireRole(ctx, "admin", "delete reports");
  if (denied) return denied;

  const { id } = await params;

  const [existing] = await db
    .select()
    .from(schema.reports)
    .where(and(eq(schema.reports.id, id), eq(schema.reports.orgId, ctx.orgId)))
    .limit(1);

  if (!existing) {
    return NextResponse.json({ error: "Report not found" }, { status: 404 });
  }

  await db
    .delete(schema.reports)
    .where(and(eq(schema.reports.id, id), eq(schema.reports.orgId, ctx.orgId)));

  return NextResponse.json({ deleted: true, id });
}
