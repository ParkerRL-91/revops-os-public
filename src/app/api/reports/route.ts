import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { and, eq } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { requireRole } from "@/lib/auth/permissions";
import { readJson } from "@/lib/api/read-json";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/reports — list all reports for the org
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const orgReports = await db
    .select()
    .from(schema.reports)
    .where(eq(schema.reports.orgId, ctx.orgId));

  return NextResponse.json({ reports: orgReports, orgId: ctx.orgId });
}

// POST /api/reports — create a new report
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const denied = requireRole(ctx, "manager", "create reports");
  if (denied) return denied;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const {
    name,
    sourceType,
    description,
    recipeId,
    preBuiltKey,
    columns,
    sortConfig,
    filterConfig,
    chartConfig,
    displayMode,
    scheduleEnabled,
    scheduleCron,
    scheduleRecipients,
  } = body;

  if (!name) {
    return NextResponse.json(
      { error: "Name is required" },
      { status: 400 }
    );
  }

  if (!sourceType) {
    return NextResponse.json(
      { error: "sourceType is required (e.g., 'recipe', 'pre_built')" },
      { status: 400 }
    );
  }

  const validSourceTypes = ["recipe", "pre_built"];
  if (!validSourceTypes.includes(sourceType)) {
    return NextResponse.json(
      { error: `Invalid sourceType. Must be one of: ${validSourceTypes.join(", ")}` },
      { status: 400 }
    );
  }

  if (sourceType === "recipe" && !recipeId) {
    return NextResponse.json(
      { error: "recipeId is required when sourceType is 'recipe'" },
      { status: 400 }
    );
  }

  if (sourceType === "pre_built" && !preBuiltKey) {
    return NextResponse.json(
      { error: "preBuiltKey is required when sourceType is 'pre_built'" },
      { status: 400 }
    );
  }

  // The delivery cron runs the linked recipe's config, so a report may only
  // link to a recipe of the caller's own org.
  if (sourceType === "recipe") {
    if (typeof recipeId !== "string" || !UUID_RE.test(recipeId)) {
      return NextResponse.json(
        { error: "invalid_recipe_id", message: "recipeId must be a recipe UUID" },
        { status: 400 }
      );
    }
    const [recipe] = await db
      .select({ id: schema.recipes.id })
      .from(schema.recipes)
      .where(and(eq(schema.recipes.id, recipeId), eq(schema.recipes.orgId, ctx.orgId)))
      .limit(1);
    if (!recipe) {
      return NextResponse.json(
        { error: "recipe_not_found", message: "Recipe not found in this organization" },
        { status: 404 }
      );
    }
  }

  const [report] = await db
    .insert(schema.reports)
    .values({
      orgId: ctx.orgId,
      name,
      description: description ?? null,
      sourceType,
      recipeId: sourceType === "recipe" ? recipeId : null,
      preBuiltKey: preBuiltKey ?? null,
      columns: columns ?? [],
      sortConfig: sortConfig ?? null,
      filterConfig: filterConfig ?? null,
      chartConfig: chartConfig ?? null,
      displayMode: displayMode ?? "table",
      scheduleEnabled: scheduleEnabled ?? false,
      scheduleCron: scheduleCron ?? null,
      scheduleRecipients: scheduleRecipients ?? [],
      createdBy: ctx.userId,
    })
    .returning();

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.REPORT_CREATE,
    entityType: "report",
    entityId: report.id,
    changes: { report: { before: null, after: { name: report.name, sourceType: report.sourceType } } },
    request,
  });

  return NextResponse.json({ report, created: true }, { status: 201 });
}
