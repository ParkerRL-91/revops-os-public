// @vitest-environment node
/**
 * One running run per recipe, and a recipe's lastRunStatus tracks
 * the run. Before this, two clicks (or a click during a cron tick) started two
 * runs of one recipe, the slower one overwrote the newer dataset, and a run
 * that crashed left the recipe showing its previous status forever.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/recipes/run-lifecycle.db.test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

describe.skipIf(!hasTestDb)("startRecipeRun allows one running run per recipe", () => {
  let t: TestDatabase;
  let orgId: string;
  let recipeId: string;
  let closeAppDb: () => Promise<void>;
  let lifecycle: typeof import("./run-lifecycle");
  let reaper: typeof import("./reaper");
  let appClient: typeof import("@/lib/db")["client"];

  beforeAll(async () => {
    t = await createTestDatabase("revops_run_lifecycle");
    const appDb = await bindAppDb(t.url);
    appClient = appDb.client;
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    orgId = await seedOrg(t.sql);
    lifecycle = await import("./run-lifecycle");
    reaper = await import("./reaper");
  }, 120_000);

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM recipe_results WHERE org_id = ${orgId}`;
    await t.sql`DELETE FROM recipe_runs WHERE org_id = ${orgId}`;
    await t.sql`DELETE FROM recipes WHERE org_id = ${orgId}`;
    const [row] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config, last_run_status)
      VALUES (${orgId}, 'Lifecycle', '{}'::jsonb, 'success') RETURNING id`;
    recipeId = row.id;
  });

  const runs = () =>
    t.sql<{ id: string; status: string; error: string | null }[]>`
      SELECT id, status, error FROM recipe_runs WHERE recipe_id = ${recipeId} ORDER BY started_at`;
  const recipe = async () => {
    const [r] = await t.sql<{ last_run_status: string | null; last_run_error: string | null; last_run_at: Date | null }[]>`
      SELECT last_run_status, last_run_error, last_run_at FROM recipes WHERE id = ${recipeId}`;
    return r;
  };

  it("a second start while the first is running is a conflict and creates no row", async () => {
    const first = await lifecycle.startRecipeRun({ recipeId, orgId });
    expect("run" in first).toBe(true);

    const second = await lifecycle.startRecipeRun({ recipeId, orgId });
    expect(second).toEqual({ conflict: true });

    const rows = await runs();
    expect(rows.filter((r) => r.status === "running")).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });

  it("two simultaneous starts produce exactly one running run", async () => {
    const outcomes = await Promise.all([
      lifecycle.startRecipeRun({ recipeId, orgId }),
      lifecycle.startRecipeRun({ recipeId, orgId }),
    ]);
    expect(outcomes.filter((o) => "run" in o)).toHaveLength(1);
    expect(outcomes.filter((o) => "conflict" in o)).toHaveLength(1);
    expect((await runs()).filter((r) => r.status === "running")).toHaveLength(1);
  });

  it("a run abandoned 40 minutes ago does not block a new run and is marked failed", async () => {
    const [stale] = await t.sql<{ id: string }[]>`
      INSERT INTO recipe_runs (org_id, recipe_id, status, started_at)
      VALUES (${orgId}, ${recipeId}, 'running', now() - interval '40 minutes') RETURNING id`;

    const started = await lifecycle.startRecipeRun({ recipeId, orgId });
    expect("run" in started).toBe(true);

    const rows = await runs();
    const old = rows.find((r) => r.id === stale.id)!;
    expect(old.status).toBe("error");
    expect(old.error).toContain("run abandoned");
    expect(rows.filter((r) => r.status === "running")).toHaveLength(1);
  });

  it("sets the recipe's lastRunStatus to 'running' at start without touching lastRunAt", async () => {
    const before = await recipe();
    const started = await lifecycle.startRecipeRun({ recipeId, orgId });
    expect("run" in started).toBe(true);
    if ("run" in started) expect(started.run.startedAt).toBeInstanceOf(Date);

    const after = await recipe();
    expect(after.last_run_status).toBe("running");
    expect(after.last_run_at).toEqual(before.last_run_at);
  });

  it("the reaper moves a recipe stuck at 'running' with no running run to 'error'", async () => {
    await t.sql`UPDATE recipes SET last_run_status = 'running' WHERE id = ${recipeId}`;
    await t.sql`
      INSERT INTO recipe_runs (org_id, recipe_id, status, started_at)
      VALUES (${orgId}, ${recipeId}, 'running', now() - interval '2 hours')`;

    await reaper.reapStuckRuns(appClient, new Date());

    const r = await recipe();
    expect(r.last_run_status).toBe("error");
    expect(r.last_run_error ?? "").not.toBe("");
    expect((await runs()).every((x) => x.status === "error")).toBe(true);
  });

  it("the reaper leaves a recipe whose run is still in flight at 'running'", async () => {
    const started = await lifecycle.startRecipeRun({ recipeId, orgId });
    expect("run" in started).toBe(true);

    await reaper.reapStuckRuns(appClient, new Date());

    expect((await recipe()).last_run_status).toBe("running");
  });

  describe("upsertRecipeResult keeps only the newest run's data", () => {
    it("an older run that finishes last does not overwrite a newer dataset", async () => {
      const store = await import("./results-store");
      const t0 = Date.UTC(2026, 0, 1);
      const newer = await store.upsertRecipeResult({
        recipeId, orgId, data: [{ x: "new" }], rowCount: 1, executedAt: new Date(t0 + 2_000),
      });
      expect(newer.applied).toBe(true);

      const older = await store.upsertRecipeResult({
        recipeId, orgId, data: [{ x: "old" }, { x: "old" }], rowCount: 2, executedAt: new Date(t0 + 1_000),
      });
      expect(older).toEqual({ id: newer.id, applied: false });

      const rows = await t.sql<{ id: string; data: unknown; row_count: number; executed_at: string }[]>`
        SELECT id, data, row_count, to_char(executed_at, 'YYYY-MM-DD"T"HH24:MI:SS') AS executed_at
          FROM recipe_results WHERE recipe_id = ${recipeId} AND org_id = ${orgId}`;
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(newer.id);
      expect(rows[0].data).toEqual([{ x: "new" }]);
      expect(rows[0].row_count).toBe(1);
      expect(rows[0].executed_at).toBe("2026-01-01T00:00:02");

      const latest = await store.upsertRecipeResult({
        recipeId, orgId, data: [{ x: "latest" }], rowCount: 1, executedAt: new Date(t0 + 3_000),
      });
      expect(latest).toEqual({ id: newer.id, applied: true });
    });
  });
});

/**
 * Migration 0021 builds the one-running-run index, so it must also leave no
 * recipe showing 'running' without a running run behind it (a crashed run
 * would otherwise show 'running' until the next cron tick).
 */
describe.skipIf(!hasTestDb)("migration 0021 corrects recipes stuck at 'running'", () => {
  let t: TestDatabase;

  const migrationStatements = (tag: string) =>
    readFileSync(path.resolve(process.cwd(), "drizzle", `${tag}.sql`), "utf8")
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);

  beforeAll(async () => {
    t = await createTestDatabase("revops_migration_0021", { migrate: false });
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  it("moves a recipe at 'running' with no running run to 'error' and leaves an in-flight one alone", async () => {
    const journal = JSON.parse(
      readFileSync(path.resolve(process.cwd(), "drizzle/meta/_journal.json"), "utf8")
    ) as { entries: { idx: number; tag: string }[] };
    const before = journal.entries.filter((e) => e.idx < 21);
    const m0021 = journal.entries.find((e) => e.idx === 21)!;
    expect(m0021.tag).toBe("0021_recipe_run_storage");
    for (const entry of before) {
      await t.sql.begin(async (tx) => {
        for (const stmt of migrationStatements(entry.tag)) await tx.unsafe(stmt);
      });
    }

    const [org] = await t.sql<{ id: string }[]>`
      INSERT INTO organizations (name, hub_id, access_token_encrypted, refresh_token_encrypted, token_expires_at)
      VALUES ('Migration Org', 'hub-0021', 'x', 'x', now() + interval '1 hour') RETURNING id`;
    const insertRecipe = async (name: string, status: string) => {
      const [r] = await t.sql<{ id: string }[]>`
        INSERT INTO recipes (org_id, name, config, last_run_status)
        VALUES (${org.id}, ${name}, '{}'::jsonb, ${status}) RETURNING id`;
      return r.id;
    };
    const orphaned = await insertRecipe("Orphaned", "running");
    const inFlight = await insertRecipe("In flight", "running");
    const settled = await insertRecipe("Settled", "success");
    await t.sql`
      INSERT INTO recipe_runs (org_id, recipe_id, status, started_at)
      VALUES (${org.id}, ${inFlight}, 'running', now())`;

    await t.sql.begin(async (tx) => {
      for (const stmt of migrationStatements(m0021.tag)) await tx.unsafe(stmt);
    });

    const rows = await t.sql<{ id: string; last_run_status: string; last_run_error: string | null }[]>`
      SELECT id, last_run_status, last_run_error FROM recipes WHERE org_id = ${org.id}`;
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId[orphaned].last_run_status).toBe("error");
    expect(byId[orphaned].last_run_error ?? "").not.toBe("");
    expect(byId[inFlight].last_run_status).toBe("running");
    expect(byId[settled].last_run_status).toBe("success");
  }, 120_000);
});
