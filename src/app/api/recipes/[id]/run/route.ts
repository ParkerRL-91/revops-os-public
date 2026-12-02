import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { db, client } from "@/lib/db";
import { recipes, recipeRuns } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { buildRecipeQuery, describeRecipeSqlError } from "@/lib/recipes/engine";
import { executeRecipeQuery } from "@/lib/recipes/execute";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { upsertRecipeResult, deriveRecipeRowLimit } from "@/lib/recipes/results-store";
import { startRecipeRun } from "@/lib/recipes/run-lifecycle";

// POST /api/recipes/:id/run — execute a recipe
// audit-exempt: derived-data recompute (recipe results); recipe definition changes are audited on the recipes CRUD routes
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const denied = requireRole(ctx, "manager", "run recipes");
  if (denied) return denied;

  const { id } = await params;

  // 1. Fetch recipe from DB
  const recipe = await db.query.recipes.findFirst({
    where: eq(recipes.id, id),
  });

  if (!recipe || recipe.orgId !== ctx.orgId) {
    return NextResponse.json({ error: "Recipe not found" }, { status: 404 });
  }

  // Raw SQL recipes may only be executed by admins. Read the flag from the raw
  // row so an invalid raw-SQL config still cannot be run by a non-admin.
  if ((recipe.config as { sqlMode?: unknown } | null)?.sqlMode) {
    const sqlDenied = requireRole(ctx, "admin", "run raw SQL recipes");
    if (sqlDenied) return sqlDenied;
  }

  const startTime = Date.now();

  // 2. Create a run record for isolation; one running run per recipe
  const started = await startRecipeRun({ recipeId: id, orgId: ctx.orgId });
  if ("conflict" in started) {
    return NextResponse.json(
      { error: "This recipe is already running. Wait for the current run to finish, then try again." },
      { status: 409 }
    );
  }
  const { run } = started;

  // Re-validate the STORED config at execution time — a legacy config saved
  // before the security hardening (or a hand-edited DB row) could still carry
  // malicious segments. Validation lives here at the route level, not inside
  // buildRecipeQuery, because the reports module calls the engine with
  // internally-built configs that need not re-run user-facing validation.
  const parsed = parseRecipeConfig(recipe.config);
  if (!parsed.ok) {
    const configErrors = parsed.errors;
    const message = `Invalid recipe config: ${configErrors.join("; ")}`;
    await db
      .update(recipeRuns)
      .set({
        status: "error",
        error: message,
        durationMs: Date.now() - startTime,
        completedAt: new Date(),
      })
      .where(eq(recipeRuns.id, run.id));
    await db
      .update(recipes)
      .set({
        lastRunAt: new Date(),
        lastRunStatus: "error",
        lastRunError: message,
        updatedAt: new Date(),
      })
      .where(eq(recipes.id, id));
    return NextResponse.json(
      { recipeId: id, runId: run.id, status: "error", error: message, errors: configErrors },
      { status: 400 }
    );
  }

  try {
    // 3. Build query from recipe config
    const built = buildRecipeQuery(parsed.config, recipe.orgId);

    // 4. Execute through the shared executor: a transaction with the 30s
    // statement timeout, and for raw SQL the restricted read-only role.
    // Postgres errors are mapped so builder recipes never echo
    // stored values back to the user.
    let rows: Record<string, unknown>[];
    try {
      rows = await executeRecipeQuery(client, built, recipe.orgId);
    } catch (queryError) {
      const msg = queryError instanceof Error ? queryError.message : String(queryError);
      throw new Error(
        describeRecipeSqlError(msg, { sqlMode: parsed.config.sqlMode === true, baseObject: parsed.config.baseObject })
      );
    }
    const durationMs = Date.now() - startTime;

    // 4b. Basic shape validation — ensure result is an array of objects
    if (!Array.isArray(rows)) {
      throw new Error("Recipe query returned unexpected result shape — expected an array of rows.");
    }

    // 4c. Truncation detection (D-F7): the engine always appends a
    // LIMIT; if the result filled it, rows beyond the limit were silently
    // dropped. rows.length can never exceed the limit, so >= means "hit it".
    const rowLimit = deriveRecipeRowLimit(parsed.config);
    const truncated = rows.length >= rowLimit;

    // 5. Update the run record with results
    await db
      .update(recipeRuns)
      .set({
        status: "success",
        rowCount: rows.length,
        truncated,
        durationMs,
        completedAt: new Date(),
      })
      .where(eq(recipeRuns.id, run.id));

    // 6. Atomic upsert into recipeResults — shared with the cron path so the
    // UUID-preserving behavior can't diverge again. ON CONFLICT
    // keeps the stable dataset UUID that dashboard widgets bind to, and a run
    // that started later is never overwritten.
    const result = await upsertRecipeResult({
      recipeId: id,
      orgId: ctx.orgId,
      data: rows as unknown as Record<string, unknown>[],
      rowCount: rows.length,
      truncated,
      executedAt: run.startedAt,
    });

    // 7. Update recipe metadata
    await db
      .update(recipes)
      .set({
        lastRunAt: new Date(),
        lastRunStatus: "success",
        lastRunDurationMs: durationMs,
        lastRunError: null,
        updatedAt: new Date(),
      })
      .where(eq(recipes.id, id));

    // 8. Return results with runId for isolation
    return NextResponse.json({
      recipeId: id,
      runId: run.id,
      resultId: result.id,
      status: "success",
      rowCount: rows.length,
      truncated,
      superseded: !result.applied,
      durationMs,
      // The recipes page still reads rows from here; recipe_runs no longer stores them.
      data: rows,
    });
  } catch (error) {
    const durationMs = Date.now() - startTime;
    const message =
      error instanceof Error ? error.message : "Unknown execution error";

    // Update run record with error
    await db
      .update(recipeRuns)
      .set({
        status: "error",
        error: message,
        durationMs,
        completedAt: new Date(),
      })
      .where(eq(recipeRuns.id, run.id));

    // Update recipe with error status and message
    await db
      .update(recipes)
      .set({
        lastRunAt: new Date(),
        lastRunStatus: "error",
        lastRunDurationMs: durationMs,
        lastRunError: message,
        updatedAt: new Date(),
      })
      .where(eq(recipes.id, id));

    return NextResponse.json(
      { recipeId: id, runId: run.id, status: "error", error: message, durationMs },
      { status: 500 }
    );
  }
}
