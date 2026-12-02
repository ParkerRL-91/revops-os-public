import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { client } from "@/lib/db";
import { readJson } from "@/lib/api/read-json";

/**
 * GET /api/annotations?pageSlug=pipeline&chartKey=waterfall
 */
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const pageSlug = searchParams.get("pageSlug");
  const chartKey = searchParams.get("chartKey");

  const conditions = ["org_id = $1"];
  const params: string[] = [ctx.orgId];

  if (pageSlug) {
    params.push(pageSlug);
    conditions.push(`page_slug = $${params.length}`);
  }
  if (chartKey) {
    params.push(chartKey);
    conditions.push(`chart_key = $${params.length}`);
  }

  const rows = await client.unsafe(
    `SELECT id, page_slug, chart_key, annotation_date, label, description, created_by, created_at
    FROM chart_annotations
    WHERE ${conditions.join(" AND ")}
    ORDER BY annotation_date DESC`,
    params
  );

  return NextResponse.json({ annotations: rows });
}

/**
 * POST /api/annotations
 * Body: { pageSlug, chartKey, date, label, description? }
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin" && ctx.role !== "manager") {
    return NextResponse.json(
      { error: "Admin or manager access required" },
      { status: 403 }
    );
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { pageSlug, chartKey, date, label, description } = body;

  if (!pageSlug || !chartKey || !date || !label) {
    return NextResponse.json(
      { error: "pageSlug, chartKey, date, and label are required" },
      { status: 400 }
    );
  }

  const rows = await client.unsafe(
    `INSERT INTO chart_annotations (org_id, page_slug, chart_key, annotation_date, label, description, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING id, page_slug, chart_key, annotation_date, label, description, created_at`,
    [ctx.orgId, pageSlug, chartKey, date, label, description ?? null, ctx.userId ?? null]
  );

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.ANNOTATION_CREATE,
    entityType: "chart_annotation",
    entityId: String((rows[0] as Record<string, unknown>).id),
    changes: { annotation: { before: null, after: { pageSlug, chartKey, date, label } } },
    request,
  });

  return NextResponse.json({ annotation: rows[0] }, { status: 201 });
}

/**
 * DELETE /api/annotations?id=uuid
 */
export async function DELETE(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin" && ctx.role !== "manager") {
    return NextResponse.json(
      { error: "Admin or manager access required" },
      { status: 403 }
    );
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }

  await client.unsafe(
    `DELETE FROM chart_annotations WHERE id = $1 AND org_id = $2`,
    [id, ctx.orgId]
  );

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.ANNOTATION_DELETE,
    entityType: "chart_annotation",
    entityId: id,
    changes: { annotation: { before: { id }, after: null } },
    request,
  });

  return NextResponse.json({ deleted: true });
}
