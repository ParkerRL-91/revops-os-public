import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { recipes } from "@/lib/db/schema";
import { eq, desc } from "drizzle-orm";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { recipeSchemaWarnings } from "@/lib/recipes/schema-drift";
import { loadOrgSchemaSnapshot } from "@/lib/recipes/org-schema-snapshot";
import { createDefaultRecipes } from "@/lib/recipes/defaults";
import { computeNextRun } from "@/lib/data-quality/engine";
import { validateScheduleInput } from "@/lib/recipes/cron-validation";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { readJson } from "@/lib/api/read-json";

// GET /api/recipes — list all recipes for the org
// Seeds the default recipes once per org; createDefaultRecipes is a no-op once
// organizations.recipes_seeded_at is set, so deleted defaults stay deleted.
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const orgId = ctx.orgId;

  let results = await db
    .select()
    .from(recipes)
    .where(eq(recipes.orgId, orgId))
    .orderBy(desc(recipes.createdAt));

  if (results.length === 0) {
    try {
      await createDefaultRecipes(orgId);
      results = await db
        .select()
        .from(recipes)
        .where(eq(recipes.orgId, orgId))
        .orderBy(desc(recipes.createdAt));
    } catch (e) {
      console.error("Failed to seed default recipes:", e);
    }
  }

  // Schema drift is checked against the org's current snapshot at read time,
  // so a property deleted after the last run is still flagged.
  const snapshot = await loadOrgSchemaSnapshot(orgId);
  const withWarnings = results.map((r) => ({
    ...r,
    schemaWarnings: recipeSchemaWarnings(r.config, snapshot),
  }));

  // `role` is the caller's effective role (session, dev fallback or API key),
  // so the page can hide controls the server would refuse.
  return NextResponse.json({ recipes: withWarnings, orgId, role: ctx.role });
}

// POST /api/recipes — create a new recipe
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const denied = requireRole(ctx, "manager", "create recipes");
  if (denied) return denied;

  const orgId = ctx.orgId;
  const userId = ctx.userId;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { name, description, config, schedule, scheduleEnabled } = body;

  if (!name || !config) {
    return NextResponse.json(
      { error: "Name and config are required" },
      { status: 400 }
    );
  }

  // Raw SQL mode is admin-only. Checked on the raw body, before validation,
  // so a non-admin never gets raw-SQL validation feedback.
  if ((config as { sqlMode?: unknown }).sqlMode) {
    const sqlDenied = requireRole(ctx, "admin", "save raw SQL recipes");
    if (sqlDenied) return sqlDenied;
  }

  const parsed = parseRecipeConfig(config);
  if (!parsed.ok) {
    return NextResponse.json({ error: "Invalid recipe config", errors: parsed.errors }, { status: 400 });
  }

  const scheduleError = validateScheduleInput({ schedule, scheduleEnabled, config });
  if (scheduleError) {
    return NextResponse.json({ error: scheduleError }, { status: 400 });
  }

  // Scheduling is only live when scheduleEnabled is true AND a cron string is
  // present. nextRunAt is the trigger the cron endpoint queries on — without it
  // a schedule can never become due.
  const enabled = scheduleEnabled === true && typeof schedule === "string" && schedule.trim().length > 0;
  const nextRunAt = enabled ? computeNextRun(schedule) : null;

  const [recipe] = await db
    .insert(recipes)
    .values({
      orgId,
      name,
      description: description ?? null,
      config: parsed.config,
      schedule: schedule ?? null,
      scheduleEnabled: enabled,
      nextRunAt,
      createdBy: userId ?? null,
    })
    .returning();

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.RECIPE_CREATE,
    entityType: "recipe",
    entityId: recipe.id,
    changes: { recipe: { before: null, after: { name: recipe.name } } },
    request,
  });

  return NextResponse.json({ recipe, created: true }, { status: 201 });
}
