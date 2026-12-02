import { eq } from "drizzle-orm";
import { db, client } from "@/lib/db";
import { recipes, recipeRuns } from "@/lib/db/schema";
import { reapStuckRunsForRecipe } from "./reaper";

export type RecipeRun = typeof recipeRuns.$inferSelect;
export type StartRecipeRunResult = { run: RecipeRun } | { conflict: true };

const ONE_RUNNING_INDEX = "idx_recipe_runs_one_running";

/** drizzle wraps driver errors in DrizzleQueryError; the Postgres error is its cause. */
function isOneRunningConflict(error: unknown): boolean {
  for (let e: unknown = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    const pg = e as { code?: string; constraint_name?: string };
    if (pg.code === "23505") return pg.constraint_name === ONE_RUNNING_INDEX;
  }
  return false;
}

/**
 * Starts a run of one recipe, or reports a conflict when it is already running.
 * A run abandoned past the reaper bound is failed first so it does not hold the
 * slot. The unique partial index idx_recipe_runs_one_running is what makes two
 * simultaneous starts safe: the second insert fails with 23505.
 */
export async function startRecipeRun({
  recipeId,
  orgId,
  trigger = "manual",
}: {
  recipeId: string;
  orgId: string;
  trigger?: "manual" | "cron";
}): Promise<StartRecipeRunResult> {
  await reapStuckRunsForRecipe(client, recipeId);

  let run: RecipeRun;
  try {
    [run] = await db.insert(recipeRuns).values({ orgId, recipeId, status: "running", trigger }).returning();
  } catch (error) {
    if (isOneRunningConflict(error)) return { conflict: true };
    throw error;
  }

  await db.update(recipes).set({ lastRunStatus: "running" }).where(eq(recipes.id, recipeId));
  return { run };
}
