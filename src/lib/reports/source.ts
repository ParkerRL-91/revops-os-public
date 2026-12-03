/**
 * Report source types whose config is a linked recipe row.
 *
 * `recipe` reports link a recipe the user built. `guided_metric` reports link
 * the recipe the guided metrics guide generated from a template and the
 * user's answers (stored in `reports.chart_config.guided`). Both run the same
 * way: the linked recipe's config, scoped to the report's org.
 */
export const RECIPE_BACKED_SOURCE_TYPES = ["recipe", "guided_metric"] as const;

export function isRecipeBackedReport(sourceType: string | null | undefined): boolean {
  return (RECIPE_BACKED_SOURCE_TYPES as readonly string[]).includes(String(sourceType));
}
