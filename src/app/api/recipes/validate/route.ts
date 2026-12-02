import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { hasRole } from "@/lib/auth/roles";
import { client } from "@/lib/db";
import { dryRunRecipe } from "@/lib/recipes/engine";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { loadOrgSchemaSnapshot } from "@/lib/recipes/org-schema-snapshot";
import { readJson } from "@/lib/api/read-json";

/**
 * POST /api/recipes/validate
 *
 * Dry-runs a recipe config to validate it will execute successfully.
 * Returns errors (blocking), warnings (advisory, including properties missing
 * from the org's HubSpot schema), a row count preview, and the first sample rows.
 *
 * Body: { config: RecipeConfig }
 * Response: { valid, errors, warnings, rowPreview, sampleRows, sampleTruncated }
 */
// audit-exempt: read-only validation — compiles/validates a recipe config, mutates nothing
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  // A dry-run executes the query; viewers cannot save recipes, so they have no need to.
  const denied = requireRole(ctx, "manager", "validate recipes");
  if (denied) return denied;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { config } = body as { config: unknown };

  if (!config) {
    return NextResponse.json(
      { error: "config is required" },
      { status: 400 }
    );
  }

  // Raw SQL is admin-only. A dry-run executes the query, so the gate
  // sits here as well as on save and run; it reads the raw body so a
  // non-admin never gets raw-SQL validation feedback.
  if ((config as { sqlMode?: unknown }).sqlMode) {
    const sqlDenied = requireRole(ctx, "admin", "validate raw SQL recipes");
    if (sqlDenied) return sqlDenied;
  }

  // Quick structural validation
  const parsed = parseRecipeConfig(config);
  if (!parsed.ok) {
    return NextResponse.json({
      valid: false,
      errors: parsed.errors,
      warnings: [],
      rowPreview: 0,
    });
  }

  // Full dry-run validation (checks data, associations, SQL execution)
  const result = await dryRunRecipe(parsed.config, ctx.orgId, client, {
    schemaSnapshot: await loadOrgSchemaSnapshot(ctx.orgId),
  });

  // The generated SQL is an admin debugging aid; other roles get the verdict only.
  if (!hasRole(ctx.role, "admin")) {
    return NextResponse.json({ ...result, sqlPreview: undefined });
  }
  return NextResponse.json(result);
}
