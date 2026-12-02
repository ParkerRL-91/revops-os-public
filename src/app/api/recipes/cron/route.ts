import { NextResponse } from "next/server";
import { db, client } from "@/lib/db";
import { recipes, recipeRuns } from "@/lib/db/schema";
import { eq, and, lte, asc } from "drizzle-orm";
import { buildRecipeQuery, describeRecipeSqlError } from "@/lib/recipes/engine";
import { executeRecipeQuery, RECIPE_RUN_TIMEOUT_MS } from "@/lib/recipes/execute";
import { parseRecipeConfig } from "@/lib/recipes/config-schema";
import { upsertRecipeResult, deriveRecipeRowLimit } from "@/lib/recipes/results-store";
import { reapStuckRuns, deleteExpiredRuns } from "@/lib/recipes/reaper";
import { startRecipeRun } from "@/lib/recipes/run-lifecycle";
import { computeNextRun } from "@/lib/data-quality/engine";
import { withCronLease, createCronBudget, type CronBudget } from "@/lib/cron/lease";
import { recordCronHeartbeat, recordCronTickStatus } from "@/lib/cron/heartbeat";
import { interleaveByOrg } from "@/lib/cron/round-robin";

const ENDPOINT = "/api/recipes/cron";

// Invariants that hold on both deploy targets:
// - The budget gate runs before every startRecipeRun, so a lease holder never
//   starts a recipe with less than 30s (the statement timeout) of its 45s
//   budget left.
// - The 90s lease TTL exceeds the budget plus the longest admitted statement,
//   so a live holder is not taken over while it works.
// - If a holder freezes and a later tick takes the lease over, the partial
//   unique index idx_recipe_runs_one_running makes the new tick skip any recipe
//   the stale holder is still inside, and the 35-minute reaper bound clears
//   that run if the holder never finishes.
// - maxDuration = 60 is Vercel-only slack; the Docker/self-hosted target
//   ignores it.
export const maxDuration = 60;
const LEASE_TTL_MS = 90_000;
const TICK_BUDGET_MS = 45_000;
// The cleanup sweep is idempotent, so a tick this close to its deadline leaves it to the next tick.
const CLEANUP_RESERVE_MS = 5_000;
const SKIP_REASON = "another recipe tick already held the lease";

/**
 * GET/POST /api/recipes/cron — execute scheduled recipes and clean up expired results.
 * Called by an external cron service. Requires CRON_SECRET for authentication.
 *
 * Both methods run the identical handler — GET exists because Vercel Cron
 * only ever issues GET requests; POST is kept for non-Vercel schedulers/manual
 * invocation that already target it.
 */
async function runRecipeCron(request: Request): Promise<NextResponse> {
  // Authenticate with CRON_SECRET — reject if secret is missing or doesn't match
  const authHeader = request.headers.get("authorization");
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const leased = await withCronLease("recipes/cron", { ttlMs: LEASE_TTL_MS, budgetMs: TICK_BUDGET_MS }, async (budget) => {
    // Only a tick that holds the lease counts as the scheduler being alive: a
    // skipped tick must not mask a frozen holder on the automation page.
    await recordCronHeartbeat(ENDPOINT).catch(() => {});
    return executeRecipeCron({ budget });
  });
  if ("skipped" in leased) {
    const detail = leased.holder
      ? `lease held by ${leased.holder} until ${leased.leaseUntil}`
      : "lease held by another tick";
    console.warn(`Recipe cron tick skipped: ${detail}`);
    await recordCronTickStatus(ENDPOINT, {
      lastSkippedAt: new Date().toISOString(),
      lastSkipReason: SKIP_REASON,
      lastSkipLeaseUntil: leased.leaseUntil,
    }).catch((e) => console.error("Failed to record skipped recipe cron tick:", e));
    return NextResponse.json({ skipped: true, reason: detail });
  }
  return leased;
}

export async function executeRecipeCron(
  opts: { now?: Date; budgetMs?: number; budget?: CronBudget } = {}
): Promise<NextResponse> {
  const now = opts.now ?? new Date();
  const budget = opts.budget ?? createCronBudget(opts.budgetMs ?? TICK_BUDGET_MS);
  const results: { recipeId: string; name: string; status: string; rowCount?: number; error?: string }[] = [];
  const deferredByOrg: Record<string, number> = {};

  // 0. Reap runs stuck in 'running' from a crashed/timed-out prior invocation.
  // A stuck run never gets completed_at, so before this it lived forever and
  // survived the completed_at-keyed TTL sweep. Recipes left at
  // lastRunStatus 'running' by a crashed run are moved to 'error'.
  let reaped = 0;
  try {
    ({ reaped } = await reapStuckRuns(client, now));
  } catch (e) {
    console.error("Stuck-run reaper failed (non-fatal):", e);
  }

  // 1. Find all scheduled recipes that are due, one org at a time in turn so a
  // single org's backlog cannot starve the others of the tick's budget.
  const dueRecipes = interleaveByOrg(
    await db.query.recipes.findMany({
      where: and(
        eq(recipes.scheduleEnabled, true),
        lte(recipes.nextRunAt, now)
      ),
      orderBy: [asc(recipes.nextRunAt), asc(recipes.id)],
    })
  );

  // 2. Execute each due recipe
  let outOfBudget = false;
  for (const recipe of dueRecipes) {
    // A recipe may run up to the statement timeout; one that could not finish
    // inside the budget is deferred with nextRunAt untouched, so the next tick
    // picks it up first in its org's turn.
    if (outOfBudget || budget.remainingMs() < RECIPE_RUN_TIMEOUT_MS) {
      outOfBudget = true;
      deferredByOrg[recipe.orgId] = (deferredByOrg[recipe.orgId] ?? 0) + 1;
      results.push({
        recipeId: recipe.id,
        name: recipe.name,
        status: "deferred",
        error: `deferred to the next tick: less than ${RECIPE_RUN_TIMEOUT_MS / 1000}s of the tick's time budget was left`,
      });
      continue;
    }
    const startTime = Date.now();

    // Create a run record; a recipe that is already running is skipped and
    // keeps its nextRunAt, so the next tick retries it.
    const started = await startRecipeRun({ recipeId: recipe.id, orgId: recipe.orgId, trigger: "cron" });
    if ("conflict" in started) {
      results.push({ recipeId: recipe.id, name: recipe.name, status: "skipped", error: "already running" });
      continue;
    }
    const { run } = started;

    try {
      // Re-validate the STORED config at execution time — a legacy config
      // saved before the security hardening could still carry malicious
      // segments. Throwing here routes through the existing per-recipe catch,
      // which marks this run failed and moves on to the next recipe.
      const parsed = parseRecipeConfig(recipe.config);
      if (!parsed.ok) {
        throw new Error(`Invalid recipe config: ${parsed.errors.join("; ")}`);
      }

      const built = buildRecipeQuery(parsed.config, recipe.orgId);

      // Shared executor: 30s statement timeout inside a transaction, and the
      // restricted read-only role for raw SQL. Mirrors the manual
      // run route's error mapping.
      let rows: Record<string, unknown>[];
      try {
        rows = await executeRecipeQuery(client, built, recipe.orgId);
      } catch (queryError) {
        const msg = queryError instanceof Error ? queryError.message : String(queryError);
        throw new Error(
          describeRecipeSqlError(msg, { sqlMode: parsed.config.sqlMode === true, baseObject: parsed.config.baseObject })
        );
      }

      if (!Array.isArray(rows)) {
        throw new Error("Recipe query returned unexpected result shape — expected an array of rows.");
      }

      const durationMs = Date.now() - startTime;

      // Truncation detection (D-F7): the engine always appends a
      // LIMIT; rows.length filling it means rows beyond it were dropped.
      const truncated =
        rows.length >= deriveRecipeRowLimit(parsed.config);

      // Update run record
      await db
        .update(recipeRuns)
        .set({
          status: "success",
          rowCount: rows.length,
          truncated,
          durationMs,
          completedAt: new Date(),
        })
        .where(eq(recipeRuns.id, run.id));

      // Atomic upsert into recipeResults — same shared helper as the manual run
      // route. Preserves the stable dataset UUID (no delete+insert), so widgets
      // bound to a scheduled dataset keep working and there is no mid-run 404
      // window (D-F1).
      await upsertRecipeResult({
        recipeId: recipe.id,
        orgId: recipe.orgId,
        data: rows as unknown as Record<string, unknown>[],
        rowCount: rows.length,
        truncated,
        executedAt: run.startedAt,
      });

      // Compute next run time
      const nextRun = recipe.schedule ? computeNextRun(recipe.schedule, now) : null;

      // Update recipe metadata
      await db
        .update(recipes)
        .set({
          lastRunAt: now,
          lastRunStatus: "success",
          lastRunDurationMs: durationMs,
          lastRunError: null,
          nextRunAt: nextRun,
          updatedAt: now,
        })
        .where(eq(recipes.id, recipe.id));

      results.push({ recipeId: recipe.id, name: recipe.name, status: "success", rowCount: rows.length });
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const message = error instanceof Error ? error.message : "Unknown error";

      // Update run record with error
      await db
        .update(recipeRuns)
        .set({ status: "error", error: message, durationMs, completedAt: new Date() })
        .where(eq(recipeRuns.id, run.id));

      // Compute next run time even on error
      const nextRun = recipe.schedule ? computeNextRun(recipe.schedule, now) : null;

      await db
        .update(recipes)
        .set({
          lastRunAt: now,
          lastRunStatus: "error",
          lastRunDurationMs: durationMs,
          lastRunError: message,
          nextRunAt: nextRun,
          updatedAt: now,
        })
        .where(eq(recipes.id, recipe.id));

      results.push({ recipeId: recipe.id, name: recipe.name, status: "error", error: message });
    }
  }

  // 3. Clean up expired runs (TTL-based). Keyed on started_at so reaped/stuck
  // runs whose completed_at is NULL are also aged out.
  let cleanedUp = 0;
  let cleanupSkipped = budget.remainingMs() < CLEANUP_RESERVE_MS;
  try {
    const allRecipes = cleanupSkipped ? [] : await db.query.recipes.findMany();
    for (const recipe of allRecipes) {
      if (budget.remainingMs() < CLEANUP_RESERVE_MS) {
        cleanupSkipped = true;
        break;
      }
      const ttlDays = recipe.resultTtlDays ?? 30;
      const cutoff = new Date(Date.now() - ttlDays * 24 * 60 * 60 * 1000);
      cleanedUp += await deleteExpiredRuns(client, recipe.id, recipe.orgId, cutoff);
    }
  } catch (e) {
    console.error("Recipe result cleanup failed (non-fatal):", e);
  }

  const skipped = results.filter((r) => r.status === "skipped").length;
  const deferred = results.filter((r) => r.status === "deferred").length;
  const tickAt = new Date().toISOString();
  // A completed tick supersedes any earlier skip, so the stored row stops reporting it.
  await recordCronTickStatus(ENDPOINT, {
    lastTickAt: tickAt,
    lastDeferredCount: deferred,
    lastDeferredByOrg: deferredByOrg,
    lastSkippedAt: null,
    lastSkipReason: null,
    lastSkipLeaseUntil: null,
  }).catch((e) => console.error("Failed to record recipe cron tick status:", e));

  return NextResponse.json({
    executed: results.length - skipped - deferred,
    skipped,
    deferred,
    results,
    reaped,
    cleanedUp,
    cleanupSkipped,
    timestamp: now.toISOString(),
  });
}

export async function GET(request: Request) {
  return runRecipeCron(request);
}

// audit-exempt: system/cron-triggered execution with no human actor; outcomes recorded on recipes.lastRunStatus
// role-exempt: authenticated by CRON_SECRET, not a user session
export async function POST(request: Request) {
  return runRecipeCron(request);
}
