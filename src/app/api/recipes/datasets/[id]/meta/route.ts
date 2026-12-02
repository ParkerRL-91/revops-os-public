import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { organizations, recipes, recipeResults } from "@/lib/db/schema";
import { eq, and, sql } from "drizzle-orm";
import { recipeSchemaWarnings } from "@/lib/recipes/schema-drift";
import type { SchemaSnapshot } from "@/types";

// GET /api/recipes/datasets/:id/meta — the dataset without its rows.
// Columns are the first row's keys, read inside Postgres so `data` never
// crosses the wire; jsonb key order matches what the full payload's
// data[0] parses to.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { id } = await params;

  const [result] = await db
    .select({
      id: recipeResults.id,
      recipeId: recipeResults.recipeId,
      recipeName: recipes.name,
      rowCount: recipeResults.rowCount,
      truncated: recipeResults.truncated,
      executedAt: recipeResults.executedAt,
      lastRunStatus: recipes.lastRunStatus,
      lastRunError: recipes.lastRunError,
      recipeConfig: recipes.config,
      schemaSnapshot: organizations.schemaSnapshot,
      columns: sql<string[]>`coalesce((
        SELECT array_agg(k ORDER BY ord)
        FROM jsonb_object_keys(
          CASE WHEN jsonb_typeof(${recipeResults.data} -> 0) = 'object' THEN ${recipeResults.data} -> 0 END
        ) WITH ORDINALITY AS keys(k, ord)
      ), '{}'::text[])`,
    })
    .from(recipeResults)
    .innerJoin(recipes, eq(recipeResults.recipeId, recipes.id))
    .innerJoin(organizations, eq(recipeResults.orgId, organizations.id))
    .where(and(eq(recipeResults.id, id), eq(recipeResults.orgId, ctx.orgId)));

  if (!result) {
    return NextResponse.json(
      {
        error: "dataset_deleted",
        message:
          "This dataset no longer exists. Its recipe may have been deleted or has not been run.",
      },
      { status: 404 }
    );
  }

  // drift against the org's current schema, checked at read time.
  const { recipeConfig, schemaSnapshot, ...dataset } = result;
  const schemaWarnings = recipeSchemaWarnings(recipeConfig, schemaSnapshot as SchemaSnapshot | null);
  return NextResponse.json({ dataset: { ...dataset, schemaWarnings } });
}
