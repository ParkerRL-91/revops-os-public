import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { recipes, recipeRuns } from "@/lib/db/schema";

const RUN_HISTORY_LIMIT = 20;

// GET /api/recipes/:id/runs — the latest runs of one recipe, newest first.
// Errors are stored already mapped (describeRecipeSqlError / reaper text), never raw SQL.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const denied = requireRole(ctx, "viewer", "view recipe runs");
  if (denied) return denied;

  const { id } = await params;

  try {
    const recipe = await db.query.recipes.findFirst({ where: eq(recipes.id, id), columns: { id: true, orgId: true } });
    if (!recipe || recipe.orgId !== ctx.orgId) {
      return NextResponse.json({ error: "Recipe not found" }, { status: 404 });
    }

    const rows = await db
      .select({
        id: recipeRuns.id,
        status: recipeRuns.status,
        startedAt: recipeRuns.startedAt,
        completedAt: recipeRuns.completedAt,
        durationMs: recipeRuns.durationMs,
        rowCount: recipeRuns.rowCount,
        truncated: recipeRuns.truncated,
        trigger: recipeRuns.trigger,
        error: recipeRuns.error,
      })
      .from(recipeRuns)
      .where(eq(recipeRuns.recipeId, id))
      .orderBy(desc(recipeRuns.startedAt))
      .limit(RUN_HISTORY_LIMIT);

    return NextResponse.json({ runs: rows });
  } catch {
    return NextResponse.json({ error: "Could not load run history. Try again." }, { status: 500 });
  }
}
