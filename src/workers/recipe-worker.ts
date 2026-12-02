/**
 * Recipe Execution Worker — REPLACED
 *
 * Recipe scheduling is now handled by the cron endpoint:
 * POST /api/recipes/cron
 *
 * See for details. The BullMQ worker approach was replaced
 * with a simpler cron-based execution pattern matching the data quality system.
 */

export interface RecipeJobData {
  orgId: string;
  recipeId: string;
}

const workerModule = {};
export default workerModule;
