import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

/**
 * POST /api/data-quality/checks
 *
 * Create a custom (filter-based) data quality check.
 */
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role === "viewer") {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  try {
    const body = await request.json();
    const { name, description, category, objectType, severity, filters, match } = body;

    if (!name || !objectType || !filters?.length) {
      return NextResponse.json(
        { error: "Name, objectType, and at least one filter are required" },
        { status: 400 }
      );
    }

    const [check] = await db
      .insert(schema.dataQualityChecks)
      .values({
        orgId: ctx.orgId,
        name,
        description: description || null,
        category: category || "completeness",
        objectType,
        severity: severity || "warning",
        checkConfig: {
          type: "filter",
          objectType,
          filters,
          match: match || "all",
        },
        builtIn: false,
        enabled: true,
      })
      .returning();

    await logAuditEvent({
      orgId: ctx.orgId,
      userId: ctx.userId,
      action: AUDIT_ACTIONS.DQ_CHECK_CREATE,
      entityType: "data_quality_check",
      entityId: check.id,
      changes: { check: { before: null, after: { name: check.name, category: check.category, objectType: check.objectType } } },
      request,
    });

    return NextResponse.json({ check, created: true });
  } catch (e) {
    console.error("Failed to create custom check:", e);
    return NextResponse.json({ error: "Failed to create check" }, { status: 500 });
  }
}
