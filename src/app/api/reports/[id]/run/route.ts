import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, client, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { buildRecipeQuery, describeRecipeSqlError } from "@/lib/recipes/engine";
import { executeRecipeQuery } from "@/lib/recipes/execute";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { PRE_BUILT_REPORTS } from "@/lib/reports/pre-built";
import { isRecipeBackedReport } from "@/lib/reports/source";
import type { RecipeConfig } from "@/types";

interface ReportSourceInfo {
  sourceType: string;
  recipeId: string | null;
  preBuiltKey: string | null;
}

interface RecipeInfo {
  id: string;
  orgId: string;
  config: unknown;
}

type ResolveResult =
  | { ok: true; config: RecipeConfig }
  | { ok: false; error: string };

// Pure resolution logic: given a report and (if applicable) its linked recipe,
// decide which RecipeConfig to execute. Kept separate from I/O for testability.
export function resolveReportConfig(
  report: ReportSourceInfo,
  linkedRecipe: RecipeInfo | null
): ResolveResult {
  if (isRecipeBackedReport(report.sourceType)) {
    if (!linkedRecipe) {
      return { ok: false, error: "Linked recipe not found" };
    }
    return { ok: true, config: linkedRecipe.config as RecipeConfig };
  }

  if (report.sourceType === "pre_built") {
    if (!report.preBuiltKey) {
      return { ok: false, error: "Report has no preBuiltKey set" };
    }
    const preBuilt = PRE_BUILT_REPORTS[report.preBuiltKey];
    if (!preBuilt) {
      return { ok: false, error: `Unknown preBuiltKey: ${report.preBuiltKey}` };
    }
    return { ok: true, config: preBuilt.config };
  }

  return { ok: false, error: `Unsupported sourceType: ${report.sourceType}` };
}

// POST /api/reports/:id/run — execute a report and return real results
// role-exempt: running a report is a read for every role; it only writes a report snapshot, and raw SQL still runs in the restricted role through executeRecipeQuery
export async function POST(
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

  let linkedRecipe: RecipeInfo | null = null;
  if (isRecipeBackedReport(report.sourceType) && report.recipeId) {
    const [recipe] = await db
      .select()
      .from(schema.recipes)
      .where(
        and(
          eq(schema.recipes.id, report.recipeId),
          eq(schema.recipes.orgId, ctx.orgId)
        )
      )
      .limit(1);
    linkedRecipe = recipe ?? null;
  }

  const resolved = resolveReportConfig(report, linkedRecipe);
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: 400 });
  }

  const parsed = parseRecipeConfig(resolved.config);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: "Invalid report config", details: parsed.errors },
      { status: 400 }
    );
  }

  const startTime = Date.now();
  try {
    const built = buildRecipeQuery(parsed.config, ctx.orgId);

    let rows: Record<string, unknown>[];
    try {
      rows = await executeRecipeQuery(client, built, ctx.orgId);
    } catch (queryError) {
      const msg =
        queryError instanceof Error ? queryError.message : String(queryError);
      throw new Error(
        describeRecipeSqlError(msg, { sqlMode: parsed.config.sqlMode === true, baseObject: parsed.config.baseObject })
      );
    }

    if (!Array.isArray(rows)) {
      throw new Error(
        "Report query returned unexpected result shape — expected an array of rows."
      );
    }

    const durationMs = Date.now() - startTime;

    await db
      .update(schema.reports)
      .set({
        lastRunAt: new Date(),
        lastRunRowCount: rows.length,
        updatedAt: new Date(),
      })
      .where(eq(schema.reports.id, id));

    try {
      await db.insert(schema.reportSnapshots).values({
        orgId: ctx.orgId,
        reportId: id,
        data: rows,
        rowCount: rows.length,
        durationMs,
      });
    } catch (snapshotError) {
      console.error("Failed to write report snapshot (non-fatal):", snapshotError);
    }

    return NextResponse.json({
      reportId: id,
      status: "success",
      rowCount: rows.length,
      durationMs,
      data: rows,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown execution error";
    return NextResponse.json(
      { reportId: id, status: "error", error: message },
      { status: 500 }
    );
  }
}
