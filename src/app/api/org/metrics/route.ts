import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

// Pre-multi-tenant config lived under this single shared app_config key.
const LEGACY_GLOBAL_CONFIG_KEY = "metric_mappings";

/**
 * Org-scoped free-form metric config. Currently, the only field this
 * stores is pipelineMetricCards (customizable pipeline summary cards, see
 * use-pipeline-metrics.ts). The retention/velocity/currency field-mapping
 * wizard that used to write here was removed — those mappings were never
 * read by any calculation engine. See
 *
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const row = await db.query.orgMetricConfig.findFirst({
      where: eq(schema.orgMetricConfig.orgId, ctx.orgId),
    });

    if (row) {
      return NextResponse.json(JSON.parse(row.value));
    }

    // One-time backfill: orgs upgrading from the pre-multi-tenant global
    // config carry their settings forward into their own row.
    const legacyRow = await db.query.appConfig.findFirst({
      where: eq(schema.appConfig.key, LEGACY_GLOBAL_CONFIG_KEY),
    });

    if (!legacyRow) {
      return NextResponse.json({});
    }

    const legacyConfig = JSON.parse(legacyRow.value);
    await db
      .insert(schema.orgMetricConfig)
      .values({
        orgId: ctx.orgId,
        value: legacyRow.value,
        updatedAt: new Date(),
      })
      .onConflictDoNothing();

    return NextResponse.json(legacyConfig);
  } catch {
    return NextResponse.json({});
  }
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  try {
    const body = (await request.json()) as Record<string, unknown>;

    // Load existing config so partial updates merge correctly
    let existing: Record<string, unknown> = {};
    const row = await db.query.orgMetricConfig.findFirst({
      where: eq(schema.orgMetricConfig.orgId, ctx.orgId),
    });
    if (row) {
      existing = JSON.parse(row.value);
    }

    const config = { ...existing, ...body };
    const serialized = JSON.stringify(config);

    await db
      .insert(schema.orgMetricConfig)
      .values({
        orgId: ctx.orgId,
        value: serialized,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: schema.orgMetricConfig.orgId,
        set: { value: serialized, updatedAt: new Date() },
      });

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.ORG_METRICS_CONFIG_UPDATE,
      entityType: "org_metric_config",
      entityId: ctx.orgId,
      changes: { config: { before: existing, after: config } },
      request,
    });

    return NextResponse.json({ saved: true });
  } catch (e) {
    console.error("Failed to save metric config:", e);
    return NextResponse.json({ error: "Failed to save" }, { status: 500 });
  }
}
