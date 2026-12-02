// @vitest-environment node
/**
 * The cron never starts a second run of a recipe that is already
 * running, and migration 0021 leaves recipe_runs as history only, with the
 * indexes that enforce one running run per recipe.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/app/api/recipes/cron/route.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

const CRON_SECRET = "test-cron-secret-390";

const CONFIG = {
  baseObject: "deals",
  joins: [],
  fields: [],
  computedFields: [],
  filters: { operator: "AND", rules: [] },
  groupBy: ["deals.dealstage"],
  orderBy: [],
  aggregations: [{ field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" }],
  having: null,
  limit: null,
  schedule: { cron: "0 8 * * *", enabled: true },
  changeAlertThreshold: null,
};

describe.skipIf(!hasTestDb)("GET /api/recipes/cron and recipe_runs storage", () => {
  let t: TestDatabase;
  let orgId: string;
  let closeAppDb: () => Promise<void>;
  let cronGet: (req: Request) => Promise<Response>;

  beforeAll(async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    t = await createTestDatabase("revops_cron_running");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    orgId = await seedOrg(t.sql);
    cronGet = (await import("./route")).GET;
  }, 120_000);

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  it("skips a due recipe that is already running: one run, no dataset, next_run_at kept", async () => {
    const [recipe] = await t.sql<{ id: string; next_run_at: string }[]>`
      INSERT INTO recipes (org_id, name, config, schedule, schedule_enabled, next_run_at)
      VALUES (${orgId}, 'Due But Running', ${t.sql.json(CONFIG)}, '0 8 * * *', true,
              (now() AT TIME ZONE 'UTC') - interval '1 hour')
      RETURNING id, next_run_at::text AS next_run_at`;
    await t.sql`
      INSERT INTO recipe_runs (org_id, recipe_id, status, started_at)
      VALUES (${orgId}, ${recipe.id}, 'running', now() AT TIME ZONE 'UTC')`;

    const res = await cronGet(
      new Request("http://localhost/api/recipes/cron", { headers: { authorization: `Bearer ${CRON_SECRET}` } })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      executed: number;
      skipped: number;
      results: { recipeId: string; status: string; error?: string }[];
    };

    expect(body.results.find((r) => r.recipeId === recipe.id)).toEqual(
      expect.objectContaining({ status: "skipped", error: "already running" })
    );
    expect(body.executed).toBe(0);
    expect(body.skipped).toBe(1);
    const runs = await t.sql`SELECT status FROM recipe_runs WHERE recipe_id = ${recipe.id}`;
    expect(runs.map((r) => r.status)).toEqual(["running"]);
    const results = await t.sql`SELECT id FROM recipe_results WHERE recipe_id = ${recipe.id}`;
    expect(results).toHaveLength(0);
    const [after] = await t.sql<{ next_run_at: string }[]>`
      SELECT next_run_at::text AS next_run_at FROM recipes WHERE id = ${recipe.id}`;
    expect(after.next_run_at).toBe(recipe.next_run_at);
  }, 60_000);

  it("stamps a scheduled run's dataset with the run's start time", async () => {
    const [recipe] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config, schedule, schedule_enabled, next_run_at)
      VALUES (${orgId}, 'Due And Idle', ${t.sql.json(CONFIG)}, '0 8 * * *', true,
              (now() AT TIME ZONE 'UTC') - interval '1 hour')
      RETURNING id`;

    const res = await cronGet(
      new Request("http://localhost/api/recipes/cron", { headers: { authorization: `Bearer ${CRON_SECRET}` } })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: { recipeId: string; status: string }[] };
    expect(body.results.find((r) => r.recipeId === recipe.id)?.status).toBe("success");

    const [stamp] = await t.sql<{ executed_ms: string; started_ms: string }[]>`
      SELECT floor(extract(epoch FROM rr.executed_at) * 1000)::bigint::text AS executed_ms,
             floor(extract(epoch FROM ru.started_at) * 1000)::bigint::text AS started_ms
        FROM recipe_results rr JOIN recipe_runs ru ON ru.recipe_id = rr.recipe_id
       WHERE rr.recipe_id = ${recipe.id}`;
    expect(stamp.executed_ms).toBe(stamp.started_ms);
  }, 60_000);

  it("recipe_runs has no data column", async () => {
    const cols = await t.sql<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'recipe_runs'`;
    const names = cols.map((c) => c.column_name);
    expect(names).toContain("row_count");
    expect(names).not.toContain("data");
  });

  it("recipe_runs has both history indexes and a unique partial index on running runs", async () => {
    const rows = await t.sql<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
       WHERE schemaname = current_schema() AND tablename = 'recipe_runs'`;
    const defs = Object.fromEntries(rows.map((r) => [r.indexname, r.indexdef]));
    expect(defs.idx_recipe_runs_recipe_started).toMatch(/\(recipe_id, started_at\)/);
    expect(defs.idx_recipe_runs_status_started).toMatch(/\(status, started_at\)/);
    expect(defs.idx_recipe_runs_one_running).toMatch(/^CREATE UNIQUE INDEX/);
    expect(defs.idx_recipe_runs_one_running).toMatch(/\(recipe_id\) WHERE \(\(?status\)?::text = 'running'::text\)/);
  });
});
