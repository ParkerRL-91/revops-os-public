import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and, or } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

/**
 * GET /api/filter-sets
 *
 * Returns all filter sets visible to the current user:
 * - Personal sets (created by the current user)
 * - Shared sets (isShared = true) from anyone in the org
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const rows = await db.query.savedFilterSets.findMany({
      where: and(
        eq(schema.savedFilterSets.orgId, ctx.orgId),
        or(
          eq(schema.savedFilterSets.createdBy, ctx.userId),
          eq(schema.savedFilterSets.isShared, true)
        )
      ),
      orderBy: (fs, { desc }) => [desc(fs.updatedAt)],
    });

    return NextResponse.json({ filterSets: rows });
  } catch {
    return NextResponse.json({ filterSets: [] });
  }
}

/**
 * POST /api/filter-sets
 *
 * Create a new saved filter set.
 * Body: { name, filters, scope?, dashboardId?, isShared? }
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const body = await request.json();
    const { name, filters, scope, dashboardId, isShared } = body;

    if (!name || !filters) {
      return NextResponse.json(
        { error: "name and filters are required" },
        { status: 400 }
      );
    }

    const [created] = await db
      .insert(schema.savedFilterSets)
      .values({
        orgId: ctx.orgId,
        createdBy: ctx.userId,
        name,
        filters,
        scope: scope ?? "global",
        dashboardId: dashboardId ?? null,
        isShared: isShared ?? false,
      })
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FILTER_SET_CREATE,
      entityType: "filter_set",
      entityId: created.id,
      changes: { filterSet: { before: null, after: { name: created.name, isShared: created.isShared } } },
      request,
    });

    return NextResponse.json({ filterSet: created }, { status: 201 });
  } catch (err) {
    console.error("Failed to create filter set:", err);
    return NextResponse.json(
      { error: "Failed to create filter set" },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/filter-sets
 *
 * Update an existing filter set.
 * Body: { id, name?, filters?, scope?, dashboardId?, isShared? }
 */
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const body = await request.json();
    const { id, ...updates } = body;

    if (!id) {
      return NextResponse.json(
        { error: "id is required" },
        { status: 400 }
      );
    }

    // Only the creator can update their filter set
    const existing = await db.query.savedFilterSets.findFirst({
      where: and(
        eq(schema.savedFilterSets.id, id),
        eq(schema.savedFilterSets.orgId, ctx.orgId),
        eq(schema.savedFilterSets.createdBy, ctx.userId)
      ),
    });

    if (!existing) {
      return NextResponse.json(
        { error: "Filter set not found or access denied" },
        { status: 404 }
      );
    }

    const updateData: Record<string, unknown> = {
      updatedAt: new Date(),
    };
    if (updates.name !== undefined) updateData.name = updates.name;
    if (updates.filters !== undefined) updateData.filters = updates.filters;
    if (updates.scope !== undefined) updateData.scope = updates.scope;
    if (updates.dashboardId !== undefined) updateData.dashboardId = updates.dashboardId;
    if (updates.isShared !== undefined) updateData.isShared = updates.isShared;

    const [updated] = await db
      .update(schema.savedFilterSets)
      .set(updateData)
      .where(
        and(
          eq(schema.savedFilterSets.id, id),
          eq(schema.savedFilterSets.orgId, ctx.orgId)
        )
      )
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FILTER_SET_UPDATE,
      entityType: "filter_set",
      entityId: id,
      changes: { name: { before: existing.name, after: updated.name } },
      request,
    });

    return NextResponse.json({ filterSet: updated });
  } catch (err) {
    console.error("Failed to update filter set:", err);
    return NextResponse.json(
      { error: "Failed to update filter set" },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/filter-sets?id=uuid
 *
 * Delete a saved filter set. Only the creator can delete.
 */
export async function DELETE(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");

  if (!id) {
    return NextResponse.json(
      { error: "id query parameter is required" },
      { status: 400 }
    );
  }

  try {
    // Verify ownership
    const existing = await db.query.savedFilterSets.findFirst({
      where: and(
        eq(schema.savedFilterSets.id, id),
        eq(schema.savedFilterSets.orgId, ctx.orgId),
        eq(schema.savedFilterSets.createdBy, ctx.userId)
      ),
    });

    if (!existing) {
      return NextResponse.json(
        { error: "Filter set not found or access denied" },
        { status: 404 }
      );
    }

    await db
      .delete(schema.savedFilterSets)
      .where(
        and(
          eq(schema.savedFilterSets.id, id),
          eq(schema.savedFilterSets.orgId, ctx.orgId)
        )
      );

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.FILTER_SET_DELETE,
      entityType: "filter_set",
      entityId: id,
      changes: { filterSet: { before: { name: existing.name }, after: null } },
      request,
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("Failed to delete filter set:", err);
    return NextResponse.json(
      { error: "Failed to delete filter set" },
      { status: 500 }
    );
  }
}
