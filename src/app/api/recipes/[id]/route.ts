import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { requireRole } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { recipes, recipeResults, recipeRuns } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { computeNextRun } from "@/lib/data-quality/engine";
import { validateScheduleInput } from "@/lib/recipes/cron-validation";
import { readJson } from "@/lib/api/read-json";

// PUT /api/recipes/:id — update a recipe
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const denied = requireRole(ctx, "manager", "edit recipes");
  if (denied) return denied;

  const { id } = await params;

  // Verify recipe exists and belongs to org
  const recipe = await db.query.recipes.findFirst({
    where: eq(recipes.id, id),
  });

  if (!recipe || recipe.orgId !== ctx.orgId) {
    return NextResponse.json({ error: "Recipe not found" }, { status: 404 });
  }

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { name, description, config, schedule, scheduleEnabled } = body;

  // Raw SQL mode is admin-only. Checked on the raw body, before validation,
  // so a non-admin never gets raw-SQL validation feedback.
  if ((config as { sqlMode?: unknown } | undefined)?.sqlMode) {
    const sqlDenied = requireRole(ctx, "admin", "save raw SQL recipes");
    if (sqlDenied) return sqlDenied;
  }
  const parsed = config !== undefined ? parseRecipeConfig(config) : null;
  if (parsed && !parsed.ok) {
    return NextResponse.json(
      { error: "Invalid recipe config", errors: parsed.errors },
      { status: 400 }
    );
  }

  if (schedule !== undefined || scheduleEnabled !== undefined || config !== undefined) {
    const scheduleError = validateScheduleInput({
      schedule: schedule !== undefined ? schedule : recipe.schedule,
      scheduleEnabled: scheduleEnabled !== undefined ? scheduleEnabled : recipe.scheduleEnabled,
      config,
    });
    if (scheduleError) {
      return NextResponse.json({ error: scheduleError }, { status: 400 });
    }
  }

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (name !== undefined) updates.name = name;
  if (description !== undefined) updates.description = description;
  if (parsed?.ok) updates.config = parsed.config;
  if (schedule !== undefined) updates.schedule = schedule;
  if (scheduleEnabled !== undefined) updates.scheduleEnabled = scheduleEnabled === true;

  // Recompute (or clear) nextRunAt whenever the cron string or the enabled flag
  // is touched, so toggling scheduleEnabled actually arms/disarms the schedule
  // and a cron change reschedules the next fire.
  if (schedule !== undefined || scheduleEnabled !== undefined) {
    const effectiveCron = schedule !== undefined ? schedule : recipe.schedule;
    const effectiveEnabled =
      scheduleEnabled !== undefined ? scheduleEnabled === true : recipe.scheduleEnabled;
    const armed =
      effectiveEnabled && typeof effectiveCron === "string" && effectiveCron.trim().length > 0;
    updates.nextRunAt = armed ? computeNextRun(effectiveCron) : null;
  }

  const [updated] = await db
    .update(recipes)
    .set(updates)
    .where(eq(recipes.id, id))
    .returning();

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.RECIPE_UPDATE,
    entityType: "recipe",
    entityId: id,
    changes: { name: { before: recipe.name, after: updated.name } },
    request,
  });

  return NextResponse.json({ recipe: updated });
}

// DELETE /api/recipes/:id — delete a recipe and its results
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const denied = requireRole(ctx, "admin", "delete recipes");
  if (denied) return denied;

  const { id } = await params;

  // Verify recipe exists and belongs to org
  const recipe = await db.query.recipes.findFirst({
    where: eq(recipes.id, id),
  });

  if (!recipe || recipe.orgId !== ctx.orgId) {
    return NextResponse.json({ error: "Recipe not found" }, { status: 404 });
  }

  // Children first: recipe_runs and recipe_results both FK recipes.id with
  // ON DELETE no action, and every run inserts a recipe_runs row — skipping
  // runs made deleting any ever-run recipe a guaranteed FK 500 (D-F9).
  await db.transaction(async (tx) => {
    await tx.delete(recipeRuns).where(eq(recipeRuns.recipeId, id));
    await tx.delete(recipeResults).where(eq(recipeResults.recipeId, id));
    await tx.delete(recipes).where(eq(recipes.id, id));
  });

  await logAuditEvent({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: AUDIT_ACTIONS.RECIPE_DELETE,
    entityType: "recipe",
    entityId: id,
    changes: { recipe: { before: { name: recipe.name }, after: null } },
    request,
  });

  return NextResponse.json({ deleted: true });
}
