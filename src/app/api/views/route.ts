import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and, or, ne } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import type { FilterGroup } from "@/lib/rules";
import { getErrorMessage } from "@/lib/utils";

/**
 * GET/POST/PUT/DELETE /api/views — saved views.
 *
 * A module-scoped filter/column/sort preset, reusable across pages, distinct
 * from `/api/filter-sets` (filters-only, dashboard-scoped, no columns/sort/
 * module). `filters` is the shared rules module's `FilterGroup` — the same
 * condition-tree type used by segment/bookings/revenue-category
 * classification rules (see src/lib/rules).
 *
 * Visibility is a private -> team -> org ladder. This codebase has no
 * sub-org "team" grouping entity (roles are a flat admin/manager/rep/viewer
 * enum, no teams table), so "team" and "org" both resolve to "visible to
 * every member of the org" today — the same binary reach as the pre-existing
 * `savedFilterSets.isShared` flag, just modeled as a three-value ladder so a
 * future teams concept can narrow "team" without a further schema change.
 * "private" (every view's default) is visible only to its creator.
 *
 * Purely additive: no existing page reads `saved_views`, so a zero-row org's
 * pages behave exactly as before this route existed.
 */

const VALID_VISIBILITY = ["private", "team", "org"];

function isValidFilterGroup(rules: unknown): rules is FilterGroup {
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) return false;
  const g = rules as Record<string, unknown>;
  if (g.match !== "all" && g.match !== "any") return false;
  if (!Array.isArray(g.rules)) return false;
  return g.rules.every(
    (r) =>
      r &&
      typeof r === "object" &&
      typeof (r as Record<string, unknown>).field === "string" &&
      typeof (r as Record<string, unknown>).operator === "string"
  );
}

function isValidSort(sort: unknown): boolean {
  if (sort === null || sort === undefined) return true;
  if (typeof sort !== "object" || Array.isArray(sort)) return false;
  const s = sort as Record<string, unknown>;
  return typeof s.field === "string" && (s.direction === "asc" || s.direction === "desc");
}

/**
 * GET /api/views?module=pipeline — saved views visible to the current user
 * for a module: their own private views plus every team/org-visible view.
 * Omitting `module` returns every visible view across modules.
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const moduleParam = searchParams.get("module");

  try {
    const visibilityClause = or(
      eq(schema.savedViews.createdBy, ctx.userId),
      eq(schema.savedViews.visibility, "team"),
      eq(schema.savedViews.visibility, "org")
    );

    const rows = await db.query.savedViews.findMany({
      where: moduleParam
        ? and(eq(schema.savedViews.orgId, ctx.orgId), eq(schema.savedViews.module, moduleParam), visibilityClause)
        : and(eq(schema.savedViews.orgId, ctx.orgId), visibilityClause),
      orderBy: (v, { desc }) => [desc(v.updatedAt)],
    });

    return NextResponse.json({ views: rows });
  } catch (e) {
    console.error("Views list error:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to list views" }, { status: 500 });
  }
}

/**
 * POST /api/views — create a saved view.
 * Body: { module, name, filters?, columns?, sort?, visibility?, isDefault? }
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const body = await request.json();
    const { module: moduleValue, name, filters, columns, sort, visibility, isDefault } = body;

    if (!moduleValue || typeof moduleValue !== "string") {
      return NextResponse.json({ error: "module is required" }, { status: 400 });
    }
    if (!name || typeof name !== "string") {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }
    if (filters !== undefined && !isValidFilterGroup(filters)) {
      return NextResponse.json(
        { error: "filters must be a FilterGroup: { match: 'all'|'any', rules: [{field, operator, value?}] }" },
        { status: 400 }
      );
    }
    if (columns !== undefined && !Array.isArray(columns)) {
      return NextResponse.json({ error: "columns must be an array of column keys" }, { status: 400 });
    }
    if (sort !== undefined && !isValidSort(sort)) {
      return NextResponse.json(
        { error: "sort must be { field: string, direction: 'asc'|'desc' } or null" },
        { status: 400 }
      );
    }
    if (visibility !== undefined && !VALID_VISIBILITY.includes(visibility)) {
      return NextResponse.json({ error: "visibility must be one of: private, team, org" }, { status: 400 });
    }

    const [created] = await db
      .insert(schema.savedViews)
      .values({
        orgId: ctx.orgId,
        createdBy: ctx.userId,
        module: moduleValue,
        name,
        filters: filters ?? { match: "all", rules: [] },
        columns: columns ?? [],
        sort: sort ?? null,
        visibility: visibility ?? "private",
        isDefault: isDefault ?? false,
      })
      .returning();

    // At most one default per (org, module, creator) — clear any OTHER
    // default rather than allow ambiguity. Not a DB constraint, so a race
    // merely leaves two defaults, never a failed write.
    if (created.isDefault) {
      await db
        .update(schema.savedViews)
        .set({ isDefault: false })
        .where(
          and(
            eq(schema.savedViews.orgId, ctx.orgId),
            eq(schema.savedViews.module, moduleValue),
            eq(schema.savedViews.createdBy, ctx.userId),
            ne(schema.savedViews.id, created.id)
          )
        );
    }

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.VIEW_CREATE,
      entityType: "saved_view",
      entityId: created.id,
      changes: { view: { before: null, after: { module: created.module, name: created.name, visibility: created.visibility } } },
      request,
    });

    return NextResponse.json({ view: created }, { status: 201 });
  } catch (e) {
    console.error("View create error:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to create view" }, { status: 500 });
  }
}

/**
 * PUT /api/views — update an existing saved view. Only the creator may
 * update their view (matching the filter-sets ownership rule).
 * Body: { id, name?, filters?, columns?, sort?, visibility?, isDefault? }
 */
export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const body = await request.json();
    const { id, name, filters, columns, sort, visibility, isDefault } = body;

    if (!id) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }
    if (filters !== undefined && filters !== null && !isValidFilterGroup(filters)) {
      return NextResponse.json(
        { error: "filters must be a FilterGroup: { match: 'all'|'any', rules: [{field, operator, value?}] }" },
        { status: 400 }
      );
    }
    if (columns !== undefined && columns !== null && !Array.isArray(columns)) {
      return NextResponse.json({ error: "columns must be an array of column keys" }, { status: 400 });
    }
    if (sort !== undefined && !isValidSort(sort)) {
      return NextResponse.json(
        { error: "sort must be { field: string, direction: 'asc'|'desc' } or null" },
        { status: 400 }
      );
    }
    if (visibility !== undefined && visibility !== null && !VALID_VISIBILITY.includes(visibility)) {
      return NextResponse.json({ error: "visibility must be one of: private, team, org" }, { status: 400 });
    }

    const existing = await db.query.savedViews.findFirst({
      where: and(
        eq(schema.savedViews.id, id),
        eq(schema.savedViews.orgId, ctx.orgId),
        eq(schema.savedViews.createdBy, ctx.userId)
      ),
    });

    if (!existing) {
      return NextResponse.json({ error: "View not found or access denied" }, { status: 404 });
    }

    const updateData: Record<string, unknown> = { updatedAt: new Date() };
    if (name !== undefined) updateData.name = name;
    if (filters !== undefined) updateData.filters = filters ?? { match: "all", rules: [] };
    if (columns !== undefined) updateData.columns = columns ?? [];
    if (sort !== undefined) updateData.sort = sort;
    if (visibility !== undefined) updateData.visibility = visibility ?? "private";
    if (isDefault !== undefined) updateData.isDefault = isDefault;

    const [updated] = await db
      .update(schema.savedViews)
      .set(updateData)
      .where(and(eq(schema.savedViews.id, id), eq(schema.savedViews.orgId, ctx.orgId)))
      .returning();

    if (updated.isDefault) {
      await db
        .update(schema.savedViews)
        .set({ isDefault: false })
        .where(
          and(
            eq(schema.savedViews.orgId, ctx.orgId),
            eq(schema.savedViews.module, updated.module),
            eq(schema.savedViews.createdBy, ctx.userId),
            ne(schema.savedViews.id, updated.id)
          )
        );
    }

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.VIEW_UPDATE,
      entityType: "saved_view",
      entityId: id,
      changes: { view: { before: { name: existing.name, visibility: existing.visibility }, after: { name: updated.name, visibility: updated.visibility } } },
      request,
    });

    return NextResponse.json({ view: updated });
  } catch (e) {
    console.error("View update error:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to update view" }, { status: 500 });
  }
}

/**
 * DELETE /api/views?id=uuid — delete a saved view. Only the creator may delete.
 */
export async function DELETE(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");

  if (!id) {
    return NextResponse.json({ error: "id query parameter is required" }, { status: 400 });
  }

  try {
    const existing = await db.query.savedViews.findFirst({
      where: and(
        eq(schema.savedViews.id, id),
        eq(schema.savedViews.orgId, ctx.orgId),
        eq(schema.savedViews.createdBy, ctx.userId)
      ),
    });

    if (!existing) {
      return NextResponse.json({ error: "View not found or access denied" }, { status: 404 });
    }

    await db
      .delete(schema.savedViews)
      .where(and(eq(schema.savedViews.id, id), eq(schema.savedViews.orgId, ctx.orgId)));

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.VIEW_DELETE,
      entityType: "saved_view",
      entityId: id,
      changes: { view: { before: { name: existing.name, module: existing.module }, after: null } },
      request,
    });

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error("View delete error:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to delete view" }, { status: 500 });
  }
}
