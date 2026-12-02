import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db } from "@/lib/db";
import { organizations, recipes, recipeResults } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { createHash } from "node:crypto";
import { datasetEtag, etagMatches, type DatasetEtagFields } from "@/lib/recipes/dataset-etag";
import { recipeSchemaWarnings } from "@/lib/recipes/schema-drift";
import type { SchemaSnapshot } from "@/types";

const etagFields = {
  id: recipeResults.id,
  updatedAt: recipeResults.updatedAt,
  executedAt: recipeResults.executedAt,
  rowCount: recipeResults.rowCount,
  truncated: recipeResults.truncated,
  recipeName: recipes.name,
  // the served data is from the last SUCCESSFUL run (executedAt); the
  // recipe's live run state can be newer and failed. Surfacing both lets the
  // UI say "the most recent run failed; showing data from {executedAt}".
  lastRunStatus: recipes.lastRunStatus,
  lastRunError: recipes.lastRunError,
  recipeConfig: recipes.config,
  schemaSnapshot: organizations.schemaSnapshot,
};

/**
 * Schema-drift warnings come from the org's current snapshot, not from the
 * dataset row, so they are folded into the tag: a snapshot change
 * that adds or clears a warning must not be answered with a 304.
 */
function taggedDataset(
  fields: DatasetEtagFields & { recipeConfig: unknown; schemaSnapshot: unknown }
): { etag: string; schemaWarnings: string[] } {
  const schemaWarnings = recipeSchemaWarnings(
    fields.recipeConfig,
    fields.schemaSnapshot as SchemaSnapshot | null
  );
  const base = datasetEtag(fields);
  if (schemaWarnings.length === 0) return { etag: base, schemaWarnings };
  const hash = createHash("sha1").update(JSON.stringify([base, schemaWarnings])).digest("hex");
  return { etag: `W/"${hash}"`, schemaWarnings };
}

function datasetDeleted() {
  // Explicit machine-readable reason so widget error handling can
  // distinguish a deleted/never-run dataset from a generic empty result.
  return NextResponse.json(
    {
      error: "dataset_deleted",
      message:
        "This dataset no longer exists. Its recipe may have been deleted or has not been run.",
    },
    { status: 404 }
  );
}

// GET /api/recipes/datasets/:id — get a specific dataset. Revalidates with a
// weak ETag: the dashboard's per-minute poll gets 304 and no body
// while nothing changed, and the data column is only read on a miss.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const { id } = await params;
  const scope = and(eq(recipeResults.id, id), eq(recipeResults.orgId, ctx.orgId));

  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch) {
    const [current] = await db
      .select(etagFields)
      .from(recipeResults)
      .innerJoin(recipes, eq(recipeResults.recipeId, recipes.id))
      .innerJoin(organizations, eq(recipeResults.orgId, organizations.id))
      .where(scope);
    if (!current) return datasetDeleted();
    const { etag } = taggedDataset(current);
    if (etagMatches(ifNoneMatch, etag)) {
      return new NextResponse(null, { status: 304, headers: cacheHeaders(etag) });
    }
  }

  const [result] = await db
    .select({ ...etagFields, recipeId: recipeResults.recipeId, data: recipeResults.data })
    .from(recipeResults)
    .innerJoin(recipes, eq(recipeResults.recipeId, recipes.id))
    .innerJoin(organizations, eq(recipeResults.orgId, organizations.id))
    .where(scope);

  if (!result) return datasetDeleted();

  const { etag, schemaWarnings } = taggedDataset(result);
  return NextResponse.json(
    {
      dataset: {
        id: result.id,
        recipeId: result.recipeId,
        recipeName: result.recipeName,
        data: result.data,
        rowCount: result.rowCount,
        truncated: result.truncated,
        executedAt: result.executedAt,
        lastRunStatus: result.lastRunStatus,
        lastRunError: result.lastRunError,
        schemaWarnings,
      },
    },
    { headers: cacheHeaders(etag) }
  );
}

function cacheHeaders(etag: string) {
  return { ETag: etag, "Cache-Control": "private, no-cache" };
}
