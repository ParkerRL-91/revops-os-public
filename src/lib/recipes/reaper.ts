import type { Sql } from "postgres";

/**
 * A run left in status='running' after a crash or hard timeout never gets a
 * completed_at, so it lives forever and (before this fix) survived TTL cleanup
 * keyed on completed_at. Bound the running window: any run older
 * than this that is still 'running' is presumed abandoned.
 *
 * 35 minutes > the 30s query timeout plus generous scheduling slack, so a
 * genuinely in-flight run is never reaped out from under itself.
 */
export const STUCK_RUN_MAX_AGE_MS = 35 * 60 * 1000;

export interface ReapResult {
  reaped: number;
}

/**
 * Mark runs stuck in 'running' past STUCK_RUN_MAX_AGE_MS as failed. Keyed on
 * started_at because a stuck run has no completed_at. Sets completed_at now so
 * the subsequent TTL sweep can also age these out normally. Then moves any
 * recipe left at last_run_status 'running' with no running run to 'error', so
 * a crashed run's recipe is corrected on the next tick.
 */
export async function reapStuckRuns(
  client: Pick<Sql, "unsafe">,
  now: Date = new Date()
): Promise<ReapResult> {
  const cutoff = new Date(now.getTime() - STUCK_RUN_MAX_AGE_MS);
  const rows = await client.unsafe(
    `UPDATE recipe_runs
        SET status = 'error',
            error = 'run abandoned — process died or timed out',
            completed_at = $1
      WHERE status = 'running'
        AND started_at < $2
      RETURNING id`,
    [now.toISOString(), cutoff.toISOString()]
  );
  await reapStuckRecipeStatuses(client, now);
  return { reaped: Array.isArray(rows) ? rows.length : 0 };
}

/**
 * reapStuckRuns for one recipe, run before starting a new run so an abandoned
 * run does not hold the one-running-run slot (idx_recipe_runs_one_running).
 */
export async function reapStuckRunsForRecipe(
  client: Pick<Sql, "unsafe">,
  recipeId: string,
  now: Date = new Date()
): Promise<ReapResult> {
  const cutoff = new Date(now.getTime() - STUCK_RUN_MAX_AGE_MS);
  const rows = await client.unsafe(
    `UPDATE recipe_runs
        SET status = 'error',
            error = 'run abandoned — process died or timed out',
            completed_at = $1
      WHERE status = 'running'
        AND started_at < $2
        AND recipe_id = $3
      RETURNING id`,
    [now.toISOString(), cutoff.toISOString(), recipeId]
  );
  return { reaped: Array.isArray(rows) ? rows.length : 0 };
}

/** Returns how many recipes were moved from 'running' to 'error'. */
export async function reapStuckRecipeStatuses(
  client: Pick<Sql, "unsafe">,
  now: Date = new Date()
): Promise<number> {
  const rows = await client.unsafe(
    `UPDATE recipes
        SET last_run_status = 'error',
            last_run_error = 'run abandoned — process died or timed out',
            last_run_at = $1,
            updated_at = $1
      WHERE last_run_status = 'running'
        AND NOT EXISTS (
          SELECT 1 FROM recipe_runs r
           WHERE r.recipe_id = recipes.id AND r.status = 'running'
        )
      RETURNING id`,
    [now.toISOString()]
  );
  return Array.isArray(rows) ? rows.length : 0;
}

/**
 * Delete a recipe's runs older than its TTL. Keyed on started_at, not
 * completed_at, so stuck/failed runs whose completed_at is NULL (or that were
 * just reaped) are also cleaned up. started_at is guaranteed
 * non-null (NOT NULL DEFAULT now()).
 */
export async function deleteExpiredRuns(
  client: Pick<Sql, "unsafe">,
  recipeId: string,
  orgId: string,
  cutoff: Date
): Promise<number> {
  const rows = await client.unsafe(
    `DELETE FROM recipe_runs
      WHERE recipe_id = $1 AND org_id = $2 AND started_at < $3
      RETURNING id`,
    [recipeId, orgId, cutoff.toISOString()]
  );
  return Array.isArray(rows) ? rows.length : 0;
}
