import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import type { FilterGroup } from "@/lib/rules";

/**
 * GET /api/segments — list all segment definitions for the org
 * POST /api/segments — create a new segment definition
 * PUT /api/segments — update an existing segment definition (requires id in body)
 * DELETE /api/segments?id=<uuid> — delete a segment definition
 *
 * `type` accepts any org-defined dimension key (a
 * superset of the legacy "segment"/"territory" enum — DEFAULT_ACV_PRESETS
 * and every existing caller only ever send those two values, so this is a
 * pure relaxation, never a behavior change for them). `objectType`, `rules`
 * (a shared-module FilterGroup, see src/lib/rules), `description`, and
 * `status` are new optional fields; omitting all of them writes the exact
 * legacy row shape (all four NULL) that `getEffectiveSegmentRules`/
 * `classifyDealEffective` treat as the legacy fast path.
 */

const VALID_OPERATORS = ["lt", "gte", "eq", "between"];

function isValidRules(rules: unknown): rules is FilterGroup {
  if (!rules || typeof rules !== "object" || Array.isArray(rules)) return false;
  const g = rules as Record<string, unknown>;
  if (g.match !== "all" && g.match !== "any") return false;
  if (!Array.isArray(g.rules)) return false;
  return g.rules.every(
    (r) => r && typeof r === "object" && typeof (r as Record<string, unknown>).field === "string" && typeof (r as Record<string, unknown>).operator === "string"
  );
}

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const rows = await client.unsafe(
      `SELECT id, name, type, field, operator, value, display_order, color,
              object_type, rules, description, status, created_at, updated_at
       FROM segment_definitions
       WHERE org_id = $1
       ORDER BY type, display_order ASC`,
      [ctx.orgId]
    );
    return NextResponse.json({ definitions: rows });
  } catch (e) {
    console.error("Segments list error:", e);
    return NextResponse.json({ error: "Failed to list segments" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const body = await request.json();
    const { name, type, field, operator, value, displayOrder, color, objectType, rules, description, status } = body;

    if (!name || !type || !field || !operator || value === undefined) {
      return NextResponse.json({ error: "Missing required fields: name, type, field, operator, value" }, { status: 400 });
    }

    // Superset whitelist: any non-empty string dimension key is accepted.
    // "segment"/"territory" (the only values any existing caller sends)
    // continue to pass unconditionally.
    if (typeof type !== "string" || type.trim() === "") {
      return NextResponse.json({ error: "type must be a non-empty string" }, { status: 400 });
    }
    if (!VALID_OPERATORS.includes(operator)) {
      return NextResponse.json({ error: "operator must be one of: lt, gte, eq, between" }, { status: 400 });
    }
    if (rules !== undefined && rules !== null && !isValidRules(rules)) {
      return NextResponse.json({ error: "rules must be a FilterGroup: { match: 'all'|'any', rules: [{field, operator, value?}] }" }, { status: 400 });
    }
    if (status !== undefined && status !== null && !["active", "archived"].includes(status)) {
      return NextResponse.json({ error: "status must be 'active' or 'archived'" }, { status: 400 });
    }

    const rows = await client.unsafe(
      `INSERT INTO segment_definitions (org_id, name, type, field, operator, value, display_order, color, object_type, rules, description, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, name, type, field, operator, value, display_order, color, object_type, rules, description, status`,
      [
        ctx.orgId,
        name,
        type,
        field,
        operator,
        String(value),
        displayOrder ?? 0,
        color ?? "#6366f1",
        objectType ?? null,
        rules ? JSON.stringify(rules) : null,
        description ?? null,
        status ?? null,
      ]
    );

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.SEGMENT_CREATE,
      entityType: "segment_definition",
      entityId: rows[0]?.id as string | undefined,
      changes: { segment: { before: null, after: { name, type, field, operator, value, objectType, rules, description, status } } },
      request,
    });

    return NextResponse.json(rows[0], { status: 201 });
  } catch (e) {
    console.error("Segment create error:", e);
    return NextResponse.json({ error: "Failed to create segment" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const body = await request.json();
    const { id, name, type, field, operator, value, displayOrder, color, objectType, rules, description, status } = body;

    if (!id) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }
    if (operator !== undefined && operator !== null && !VALID_OPERATORS.includes(operator)) {
      return NextResponse.json({ error: "operator must be one of: lt, gte, eq, between" }, { status: 400 });
    }
    if (rules !== undefined && rules !== null && !isValidRules(rules)) {
      return NextResponse.json({ error: "rules must be a FilterGroup: { match: 'all'|'any', rules: [{field, operator, value?}] }" }, { status: 400 });
    }
    if (status !== undefined && status !== null && !["active", "archived"].includes(status)) {
      return NextResponse.json({ error: "status must be 'active' or 'archived'" }, { status: 400 });
    }

    const rows = await client.unsafe(
      `UPDATE segment_definitions
       SET name = COALESCE($3, name),
           type = COALESCE($4, type),
           field = COALESCE($5, field),
           operator = COALESCE($6, operator),
           value = COALESCE($7, value),
           display_order = COALESCE($8, display_order),
           color = COALESCE($9, color),
           object_type = COALESCE($10, object_type),
           rules = COALESCE($11, rules),
           description = COALESCE($12, description),
           status = COALESCE($13, status),
           updated_at = now()
       WHERE id = $1 AND org_id = $2
       RETURNING id, name, type, field, operator, value, display_order, color, object_type, rules, description, status`,
      [
        id,
        ctx.orgId,
        name ?? null,
        type ?? null,
        field ?? null,
        operator ?? null,
        value !== undefined ? String(value) : null,
        displayOrder ?? null,
        color ?? null,
        objectType ?? null,
        rules ? JSON.stringify(rules) : null,
        description ?? null,
        status ?? null,
      ]
    );

    if (rows.length === 0) {
      return NextResponse.json({ error: "Segment not found" }, { status: 404 });
    }

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.SEGMENT_UPDATE,
      entityType: "segment_definition",
      entityId: id,
      changes: { segment: { before: undefined, after: rows[0] } },
      request,
    });

    return NextResponse.json(rows[0]);
  } catch (e) {
    console.error("Segment update error:", e);
    return NextResponse.json({ error: "Failed to update segment" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");

  if (!id) {
    return NextResponse.json({ error: "id query param is required" }, { status: 400 });
  }

  try {
    const rows = await client.unsafe(
      `DELETE FROM segment_definitions WHERE id = $1 AND org_id = $2 RETURNING id`,
      [id, ctx.orgId]
    );

    if (rows.length === 0) {
      return NextResponse.json({ error: "Segment not found" }, { status: 404 });
    }

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.SEGMENT_DELETE,
      entityType: "segment_definition",
      entityId: id,
      changes: { segment: { before: { id }, after: null } },
      request,
    });

    return NextResponse.json({ deleted: true });
  } catch (e) {
    console.error("Segment delete error:", e);
    return NextResponse.json({ error: "Failed to delete segment" }, { status: 500 });
  }
}
