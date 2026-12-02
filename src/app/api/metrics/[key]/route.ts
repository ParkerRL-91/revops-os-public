import { NextResponse, type NextRequest } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { getEffectiveMetric, computeMetric, metricDefinitionErrors } from "@/lib/metrics/registry";
import { getErrorMessage } from "@/lib/utils";
import { readJson } from "@/lib/api/read-json";

async function findOwnedRow(orgId: string, key: string) {
  return db.query.metricDefinitions.findFirst({
    where: and(eq(schema.metricDefinitions.orgId, orgId), eq(schema.metricDefinitions.key, key)),
  });
}

/** GET /api/metrics/:key — a single metric's resolved definition + current value. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const { key } = await params;

  const metric = await getEffectiveMetric(ctx.orgId, key);
  if (!metric) return NextResponse.json({ error: "Metric not found" }, { status: 404 });

  try {
    const value = await computeMetric(ctx.orgId, metric);
    return NextResponse.json({ metric: { ...metric, value } });
  } catch (e) {
    console.error("Metric compute error:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to compute metric" }, { status: 500 });
  }
}

/** PUT /api/metrics/:key — update an org-defined metric (or materialize a built-in override). */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const denied = requireRole(ctx, "manager", "edit metrics");
  if (denied) return denied;
  const { key } = await params;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  if (body.definition !== undefined) {
    const definitionErrors = metricDefinitionErrors(body.definition);
    if (definitionErrors.length > 0) {
      return NextResponse.json({ error: definitionErrors.join("; ") }, { status: 400 });
    }
  }
  const existing = await findOwnedRow(ctx.orgId, key);
  if (!existing) {
    return NextResponse.json({ error: "Metric not found. Use POST /api/metrics to create it." }, { status: 404 });
  }

  try {
    const [row] = await db
      .update(schema.metricDefinitions)
      .set({
        name: body.name ?? existing.name,
        description: body.description !== undefined ? body.description : existing.description,
        format: body.format ?? existing.format,
        objectType: body.definition?.objectType ?? existing.objectType,
        definition: body.definition ?? existing.definition,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.metricDefinitions.orgId, ctx.orgId), eq(schema.metricDefinitions.key, key)))
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.METRIC_DEFINITION_UPDATE,
      entityType: "metric_definition",
      entityId: row.id,
      changes: { metric: { before: existing, after: row } },
      request,
    });

    return NextResponse.json({ metric: row });
  } catch (e) {
    console.error("Metric update error:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to update metric" }, { status: 500 });
  }
}

/** DELETE /api/metrics/:key — soft-archive (never a hard delete, per the never-delete rule). */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const denied = requireRole(ctx, "manager", "archive metrics");
  if (denied) return denied;
  const { key } = await params;

  const existing = await findOwnedRow(ctx.orgId, key);
  if (!existing) return NextResponse.json({ error: "Metric not found" }, { status: 404 });

  try {
    const [row] = await db
      .update(schema.metricDefinitions)
      .set({ status: "archived", updatedAt: new Date() })
      .where(and(eq(schema.metricDefinitions.orgId, ctx.orgId), eq(schema.metricDefinitions.key, key)))
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.METRIC_DEFINITION_ARCHIVE,
      entityType: "metric_definition",
      entityId: row.id,
      changes: { metric: { before: existing, after: row } },
      request,
    });

    return NextResponse.json({ metric: row, archived: true });
  } catch (e) {
    console.error("Metric archive error:", getErrorMessage(e));
    return NextResponse.json({ error: "Failed to archive metric" }, { status: 500 });
  }
}
