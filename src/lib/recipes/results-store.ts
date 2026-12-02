import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { recipeResults } from "@/lib/db/schema";
import type { RecipeConfig } from "@/types";

/**
 * The row LIMIT the engine appends to a recipe's SQL, mirrored here so the run
 * and cron routes can detect truncation (rows.length >= limit) without parsing
 * SQL. Must stay in lockstep with the engine: buildRecipeQuery uses
 * `config.limit ? Math.min(config.limit, 50000) : 10000` (engine.ts LIMIT
 * clauses) and buildRawSqlQuery appends a hard `LIMIT 10000`.
 */
export function deriveRecipeRowLimit(config: RecipeConfig): number {
  if (config.sqlMode && config.rawSql) return 10000;
  return config.limit ? Math.min(config.limit, 50000) : 10000;
}

export interface UpsertRecipeResultArgs {
  recipeId: string;
  orgId: string;
  data: Record<string, unknown>[];
  rowCount: number;
  /**
   * true when the run hit its row LIMIT — the stored data is the first N rows,
   * not the full result set (D-F7). Exposed on the dataset routes so
   * the UI can flag partial results instead of presenting them as complete.
   */
  truncated?: boolean;
  /** When the run that produced `data` started; stored as the dataset's executed_at. */
  executedAt: Date;
}

export interface UpsertedRecipeResult {
  id: string;
  /** false when a run that started later already wrote the dataset, so this data was discarded. */
  applied: boolean;
}

/**
 * Atomically upsert the single dataset row for a recipe.
 *
 * A "dataset" is one `recipe_results` row keyed by (recipe_id, org_id). Its `id`
 * (UUID) is the stable handle every dashboard widget binds to. The manual run
 * route and the scheduled cron path MUST both refresh that row in place so the
 * UUID survives across runs — a delete+insert mints a fresh UUID and silently
 * kills every bound widget (research D-F1).
 *
 * INSERT ... ON CONFLICT (recipe_id, org_id) DO UPDATE is atomic: no delete
 * window (no mid-run 404 race) and no check-then-write race (backstopped by the
 * unique index idx_recipe_results_recipe_org). On conflict the existing row is
 * updated and its `id` is preserved.
 *
 * The update applies only when this run started after the run that wrote the
 * stored data, so a slow older run that finishes last cannot
 * replace a newer dataset.
 */
export async function upsertRecipeResult({
  recipeId,
  orgId,
  data,
  rowCount,
  truncated = false,
  executedAt,
}: UpsertRecipeResultArgs): Promise<UpsertedRecipeResult> {
  const now = new Date();
  const [row] = await db
    .insert(recipeResults)
    .values({
      orgId,
      recipeId,
      data,
      rowCount,
      truncated,
      executedAt,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [recipeResults.recipeId, recipeResults.orgId],
      set: {
        data,
        rowCount,
        truncated,
        executedAt,
        updatedAt: now,
      },
      setWhere: sql`${recipeResults.executedAt} < excluded.executed_at`,
    })
    .returning({ id: recipeResults.id });

  if (row) return { id: row.id, applied: true };

  const [existing] = await db
    .select({ id: recipeResults.id })
    .from(recipeResults)
    .where(and(eq(recipeResults.recipeId, recipeId), eq(recipeResults.orgId, orgId)));
  if (!existing) throw new Error(`recipe result for recipe ${recipeId} disappeared during upsert`);
  return { id: existing.id, applied: false };
}
