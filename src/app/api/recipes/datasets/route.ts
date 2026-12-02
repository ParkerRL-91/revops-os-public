import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { recipes, recipeResults, dashboards } from "@/lib/db/schema";
import { eq, desc, and, notInArray } from "drizzle-orm";
import type { DashboardConfig } from "@/types";
import { recipeSchemaWarnings } from "@/lib/recipes/schema-drift";
import { loadOrgSchemaSnapshot } from "@/lib/recipes/org-schema-snapshot";

// GET /api/recipes/datasets — list all recipe datasets (results)
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const results = await db
    .select({
      id: recipeResults.id,
      recipeId: recipeResults.recipeId,
      recipeName: recipes.name,
      rowCount: recipeResults.rowCount,
      truncated: recipeResults.truncated,
      executedAt: recipeResults.executedAt,
      lastRunStatus: recipes.lastRunStatus,
      // expose the recipe's error so the list can explain a badge that
      // disagrees with the served data's freshness.
      lastRunError: recipes.lastRunError,
      schedule: recipes.schedule,
      scheduleEnabled: recipes.scheduleEnabled,
      nextRunAt: recipes.nextRunAt,
      recipeConfig: recipes.config,
    })
    .from(recipeResults)
    .innerJoin(recipes, eq(recipeResults.recipeId, recipes.id))
    .where(eq(recipeResults.orgId, ctx.orgId))
    .orderBy(desc(recipeResults.executedAt));

  // count how many dashboard widgets consume each dataset. One org-scoped
  // query over the dashboards' config JSONB; widgets carry `datasetId` at the
  // widget level (dataSource === "dataset").
  const orgDashboards = await db
    .select({ config: dashboards.config })
    .from(dashboards)
    .where(eq(dashboards.orgId, ctx.orgId));

  const widgetCountByDataset = new Map<string, number>();
  for (const d of orgDashboards) {
    const cfg = d.config as DashboardConfig | null;
    for (const w of cfg?.widgets ?? []) {
      const dsId = (w as { datasetId?: string }).datasetId;
      if (!dsId) continue;
      widgetCountByDataset.set(dsId, (widgetCountByDataset.get(dsId) ?? 0) + 1);
    }
  }

  // properties the recipe reads that the org's schema no longer has.
  const snapshot = await loadOrgSchemaSnapshot(ctx.orgId);
  const datasets = results.map(({ recipeConfig, ...r }) => ({
    ...r,
    widgetCount: widgetCountByDataset.get(r.id) ?? 0,
    schemaWarnings: recipeSchemaWarnings(recipeConfig, snapshot),
  }));

  // recipes with no dataset yet (never succeeded). Kept in a separate
  // key so consumers that treat every `datasets` entry as a bindable dataset
  // (widget drawer, recipes page) are unaffected.
  const withDataset = results.map((r) => r.recipeId);
  const pendingRecipes = await db
    .select({
      recipeId: recipes.id,
      recipeName: recipes.name,
      lastRunStatus: recipes.lastRunStatus,
      lastRunError: recipes.lastRunError,
      lastRunAt: recipes.lastRunAt,
      schedule: recipes.schedule,
      scheduleEnabled: recipes.scheduleEnabled,
      nextRunAt: recipes.nextRunAt,
    })
    .from(recipes)
    .where(
      withDataset.length > 0
        ? and(eq(recipes.orgId, ctx.orgId), notInArray(recipes.id, withDataset))
        : eq(recipes.orgId, ctx.orgId)
    )
    .orderBy(desc(recipes.createdAt));

  return NextResponse.json({ datasets, pendingRecipes });
}
