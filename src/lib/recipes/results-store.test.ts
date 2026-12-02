import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { upsertRecipeResult, deriveRecipeRowLimit } from "./results-store";
import type { RecipeConfig } from "@/types";

/**
 * Integration test for dataset UUID stability (research D-F1).
 *
 * A "dataset" is one `recipe_results` row keyed by (recipe_id, org_id); its `id`
 * is the UUID every dashboard widget binds to. The cron path historically did
 * `db.delete(...)` then `db.insert(...)`, which minted a fresh UUID on every
 * scheduled run and silently killed every widget bound to the dataset (plus a
 * mid-run 404 window). This suite:
 *   (a) RED — reproduces the OLD delete+insert behavior with raw SQL and proves
 *       the UUID changes (documents the defect).
 *   (b) GREEN — the shared `upsertRecipeResult` helper (INSERT ... ON CONFLICT)
 *       preserves the UUID across runs, refreshing data/rowCount in place.
 *
 * Runs against the real dev Postgres — the pooled-connection + ON CONFLICT
 * semantics cannot be exercised by a mock.
 */

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://revops:revops_dev_password@localhost:5433/revops";

const sql = postgres(DATABASE_URL, { max: 3 });

let orgId: string;
let recipeId: string;

// Each upsert carries the run's start time; later calls must be later runs.
let clock = Date.UTC(2026, 0, 1);
const nextRunStart = () => new Date((clock += 60_000));

beforeAll(async () => {
  await sql.unsafe("SELECT 1");

  const [org] = await sql.unsafe(
    `INSERT INTO organizations (name, hub_id, plan, access_token_encrypted, refresh_token_encrypted, token_expires_at)
     VALUES ($1, $2, 'free', 'x', 'x', NOW() + INTERVAL '1 day') RETURNING id`,
    [`results-store-test-org-${Date.now()}`, `results-store-test-hub-${Date.now()}`]
  );
  orgId = org.id as string;

  const [recipe] = await sql.unsafe(
    `INSERT INTO recipes (org_id, name, config)
     VALUES ($1, $2, '{}'::jsonb) RETURNING id`,
    [orgId, "results-store-test-recipe"]
  );
  recipeId = recipe.id as string;
});

afterAll(async () => {
  if (recipeId) {
    await sql.unsafe(`DELETE FROM recipe_results WHERE recipe_id = $1`, [recipeId]);
    await sql.unsafe(`DELETE FROM recipes WHERE id = $1`, [recipeId]);
  }
  if (orgId) {
    await sql.unsafe(`DELETE FROM organizations WHERE id = $1`, [orgId]);
  }
  await sql.end();
});

describe("recipe_results dataset UUID stability", () => {
  it("RED: the old cron delete+insert mints a NEW UUID on every run (the defect)", async () => {
    // First "run"
    const [first] = await sql.unsafe(
      `INSERT INTO recipe_results (org_id, recipe_id, data, row_count)
       VALUES ($1, $2, '[]'::jsonb, 0) RETURNING id`,
      [orgId, recipeId]
    );

    // Second "run" — replicate cron/route.ts:102-110 delete+insert exactly.
    await sql.unsafe(
      `DELETE FROM recipe_results WHERE recipe_id = $1 AND org_id = $2`,
      [recipeId, orgId]
    );
    const [second] = await sql.unsafe(
      `INSERT INTO recipe_results (org_id, recipe_id, data, row_count)
       VALUES ($1, $2, '[]'::jsonb, 0) RETURNING id`,
      [orgId, recipeId]
    );

    // The UUID changed — every widget bound to `first.id` is now orphaned.
    expect(second.id).not.toBe(first.id);

    // Clean up so the GREEN test starts from a known single row.
    await sql.unsafe(`DELETE FROM recipe_results WHERE recipe_id = $1`, [recipeId]);
  });

  it("GREEN: upsertRecipeResult preserves the UUID across two runs", async () => {
    const firstRun = await upsertRecipeResult({
      recipeId,
      orgId,
      data: [{ a: 1 }],
      rowCount: 1,
      executedAt: nextRunStart(),
    });

    const secondRun = await upsertRecipeResult({
      recipeId,
      orgId,
      data: [{ a: 1 }, { a: 2 }, { a: 3 }],
      rowCount: 3,
      executedAt: nextRunStart(),
    });

    // UUID stability — the whole point.
    expect(secondRun.id).toBe(firstRun.id);

    // Exactly one row survives, and it holds the latest data.
    const rows = await sql.unsafe(
      `SELECT id, row_count FROM recipe_results WHERE recipe_id = $1 AND org_id = $2`,
      [recipeId, orgId]
    );
    expect(rows.length).toBe(1);
    expect(rows[0].id).toBe(firstRun.id);
    expect(Number(rows[0].row_count)).toBe(3);
  });

  it("enforces the (recipe_id, org_id) single-row invariant under conflict", async () => {
    // Two concurrent upserts race on the same key; the unique index guarantees
    // one row, not two, and the UUID stays the one already stored.
    const seed = await upsertRecipeResult({
      recipeId,
      orgId,
      data: [{ x: 1 }],
      rowCount: 1,
      executedAt: nextRunStart(),
    });

    await Promise.all([
      upsertRecipeResult({ recipeId, orgId, data: [{ x: 2 }], rowCount: 1, executedAt: nextRunStart() }),
      upsertRecipeResult({ recipeId, orgId, data: [{ x: 3 }], rowCount: 1, executedAt: nextRunStart() }),
    ]);

    const rows = await sql.unsafe(
      `SELECT id FROM recipe_results WHERE recipe_id = $1 AND org_id = $2`,
      [recipeId, orgId]
    );
    expect(rows.length).toBe(1);
    expect(rows[0].id).toBe(seed.id);
  });

  it("persists the truncated flag and clears it on the next full run (D-F7)", async () => {
    // A run that hit its LIMIT stores truncated = true.
    const first = await upsertRecipeResult({
      recipeId,
      orgId,
      data: [{ a: 1 }],
      rowCount: 1,
      truncated: true,
      executedAt: nextRunStart(),
    });

    let rows = await sql.unsafe(
      `SELECT truncated FROM recipe_results WHERE recipe_id = $1 AND org_id = $2`,
      [recipeId, orgId]
    );
    expect(rows[0].truncated).toBe(true);

    // The next run comes in under the limit — the flag must reset, not stick.
    const second = await upsertRecipeResult({
      recipeId,
      orgId,
      data: [{ a: 1 }],
      rowCount: 1,
      executedAt: nextRunStart(),
    });
    expect(second.id).toBe(first.id);

    rows = await sql.unsafe(
      `SELECT truncated FROM recipe_results WHERE recipe_id = $1 AND org_id = $2`,
      [recipeId, orgId]
    );
    expect(rows[0].truncated).toBe(false);
  });
});

describe("deriveRecipeRowLimit (mirrors the engine's LIMIT derivation)", () => {
  const base = { baseObject: "deals" } as RecipeConfig;

  it("defaults to 10000 when no limit is configured", () => {
    expect(deriveRecipeRowLimit(base)).toBe(10000);
    expect(deriveRecipeRowLimit({ ...base, limit: null })).toBe(10000);
  });

  it("uses config.limit and caps it at 50000", () => {
    expect(deriveRecipeRowLimit({ ...base, limit: 500 })).toBe(500);
    expect(deriveRecipeRowLimit({ ...base, limit: 50000 })).toBe(50000);
    expect(deriveRecipeRowLimit({ ...base, limit: 99999 })).toBe(50000);
  });

  it("raw SQL mode is always the hard 10000 regardless of config.limit", () => {
    expect(
      deriveRecipeRowLimit({ ...base, sqlMode: true, rawSql: "SELECT 1", limit: 50000 })
    ).toBe(10000);
  });
});
