// @vitest-environment node
/**
 * The recipe cron runs under a lease row with a time budget.
 * - a tick that cannot take the lease returns { skipped, reason }, records the
 *   reason in app_config 'cron_tick_status', and does NOT touch the heartbeat;
 * - recipes that do not fit in the budget are deferred (no run, next_run_at kept);
 * - due recipes are interleaved across orgs so one org cannot starve the others.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/app/api/recipes/cron/route.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";

const CRON_SECRET = "test-cron-secret-391";
const ENDPOINT = "/api/recipes/cron";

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

type RouteModule = typeof import("./route");
type CronBody = {
  executed?: number;
  skipped?: number | boolean;
  deferred?: number;
  reason?: string;
  cleanupSkipped?: boolean;
  results?: { recipeId: string; status: string; error?: string }[];
};

describe.skipIf(!hasTestDb)("recipe cron lease, budget and org ordering", () => {
  let t: TestDatabase;
  let closeAppDb: () => Promise<void>;
  let route: RouteModule;
  let orgA: string;
  let orgB: string;

  const cronRequest = () =>
    new Request("http://localhost/api/recipes/cron", { headers: { authorization: `Bearer ${CRON_SECRET}` } });

  async function seedDueRecipe(orgId: string, name: string, minutesAgo: number): Promise<{ id: string; next_run_at: string }> {
    const [row] = await t.sql<{ id: string; next_run_at: string }[]>`
      INSERT INTO recipes (org_id, name, config, schedule, schedule_enabled, next_run_at)
      VALUES (${orgId}, ${name}, ${t.sql.json(CONFIG)}, '0 8 * * *', true,
              (now() AT TIME ZONE 'UTC') - make_interval(mins => ${minutesAgo}))
      RETURNING id, next_run_at::text AS next_run_at`;
    return row;
  }

  async function appConfigJson(key: string): Promise<Record<string, Record<string, unknown> | string> | null> {
    const [row] = await t.sql<{ value: string }[]>`SELECT value FROM app_config WHERE key = ${key}`;
    return row ? JSON.parse(row.value) : null;
  }

  beforeAll(async () => {
    process.env.CRON_SECRET = CRON_SECRET;
    t = await createTestDatabase("revops_cron_budget");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    orgA = await seedOrg(t.sql, { name: "Org A" });
    orgB = await seedOrg(t.sql, { name: "Org B" });
    route = await import("./route");
  }, 120_000);

  beforeEach(async () => {
    await t.sql`DELETE FROM recipe_results`;
    await t.sql`DELETE FROM recipe_runs`;
    await t.sql`DELETE FROM recipes`;
    await t.sql`DELETE FROM cron_leases`;
    await t.sql`DELETE FROM app_config`;
  });

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  it("declares maxDuration = 60 so the platform stops the function after the 45-second budget", () => {
    expect(route.maxDuration).toBe(60);
  });

  it("a skipped tick returns the lease reason, records it in cron_tick_status, and leaves the heartbeat untouched", async () => {
    const recipe = await seedDueRecipe(orgA, "Due While Leased", 60);
    await t.sql`
      INSERT INTO cron_leases (job_key, holder, acquired_at, expires_at)
      VALUES ('recipes/cron', 'other-tick', now() AT TIME ZONE 'UTC', (now() AT TIME ZONE 'UTC') + interval '60 seconds')`;
    const oldBeat = "2026-01-01T00:00:00.000Z";
    await t.sql`
      INSERT INTO app_config (key, value) VALUES ('cron_heartbeats', ${JSON.stringify({ [ENDPOINT]: oldBeat })})`;

    const res = await route.GET(cronRequest());
    expect(res.status).toBe(200);
    const body = (await res.json()) as CronBody;

    expect(body.skipped).toBe(true);
    // The holder token stays in the JSON response for operators, never in the stored, user-facing reason.
    expect(body.reason).toMatch(/^lease held by other-tick until \d{4}-\d{2}-\d{2}T/);
    expect((await appConfigJson("cron_heartbeats"))?.[ENDPOINT]).toBe(oldBeat);
    const status = (await appConfigJson("cron_tick_status"))?.[ENDPOINT] as Record<string, unknown> | undefined;
    expect(status?.lastSkipReason).toBe("another recipe tick already held the lease");
    expect(JSON.stringify(status)).not.toContain("other-tick");
    expect(status?.lastSkipLeaseUntil).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(typeof status?.lastSkippedAt).toBe("string");
    const runs = await t.sql`SELECT id FROM recipe_runs WHERE recipe_id = ${recipe.id}`;
    expect(runs).toHaveLength(0);
  });

  it("a leased tick records the heartbeat and releases the lease afterwards", async () => {
    const before = Date.now();
    const res = await route.GET(cronRequest());
    const body = (await res.json()) as CronBody;
    expect(body.skipped).not.toBe(true);
    const beat = (await appConfigJson("cron_heartbeats"))?.[ENDPOINT];
    expect(typeof beat).toBe("string");
    expect(Date.parse(beat as string)).toBeGreaterThanOrEqual(before - 1000);
    const [lease] = await t.sql<{ live: boolean }[]>`
      SELECT expires_at > (now() AT TIME ZONE 'UTC') AS live FROM cron_leases WHERE job_key = 'recipes/cron'`;
    expect(lease.live).toBe(false);
  });

  it("a clean tick after a skip overwrites the stored skip fields with null", async () => {
    await t.sql`
      INSERT INTO app_config (key, value) VALUES ('cron_tick_status', ${JSON.stringify({
        [ENDPOINT]: {
          lastSkippedAt: "2026-11-07T10:00:00.000Z",
          lastSkipReason: "another recipe tick already held the lease",
          lastSkipLeaseUntil: "2026-11-07T10:01:30.000Z",
        },
      })})`;
    const res = await route.GET(cronRequest());
    expect(((await res.json()) as CronBody).skipped).not.toBe(true);
    const status = (await appConfigJson("cron_tick_status"))?.[ENDPOINT] as Record<string, unknown> | undefined;
    expect(status).toEqual(
      expect.objectContaining({ lastSkippedAt: null, lastSkipReason: null, lastSkipLeaseUntil: null, lastTickAt: expect.any(String) })
    );
  });

  it("a budget of 0 defers every due recipe: no run row, next_run_at kept, deferral recorded", async () => {
    const r1 = await seedDueRecipe(orgA, "Deferred One", 60);
    const r2 = await seedDueRecipe(orgB, "Deferred Two", 30);

    const res = await route.executeRecipeCron({ budgetMs: 0 });
    const body = (await res.json()) as CronBody;

    expect(body.deferred).toBe(2);
    expect(body.executed).toBe(0);
    for (const r of [r1, r2]) {
      const entry = body.results?.find((x) => x.recipeId === r.id);
      expect(entry).toEqual(expect.objectContaining({ status: "deferred", error: expect.stringMatching(/time budget/) }));
    }
    const runs = await t.sql`SELECT id FROM recipe_runs`;
    expect(runs).toHaveLength(0);
    const after = await t.sql<{ id: string; next_run_at: string }[]>`
      SELECT id, next_run_at::text AS next_run_at FROM recipes ORDER BY next_run_at`;
    expect(after).toEqual([
      { id: r1.id, next_run_at: r1.next_run_at },
      { id: r2.id, next_run_at: r2.next_run_at },
    ]);
    const status = (await appConfigJson("cron_tick_status"))?.[ENDPOINT] as Record<string, unknown> | undefined;
    expect(status?.lastDeferredCount).toBe(2);
    expect(status?.lastDeferredByOrg).toEqual({ [orgA]: 1, [orgB]: 1 });
    // No reader used lastDeferredAt, and it went stale after a tick with no deferrals; it is no longer written.
    expect(status).not.toHaveProperty("lastDeferredAt");
    // With no budget left the idempotent cleanup sweep waits for the next tick.
    expect(body.cleanupSkipped).toBe(true);
  });

  it("stops before a recipe when less than the 30-second statement timeout remains", async () => {
    const r1 = await seedDueRecipe(orgA, "Runs", 60);
    const r2 = await seedDueRecipe(orgA, "Deferred", 30);
    let remaining = 45_000;
    const budget = {
      deadline: Date.now() + remaining,
      remainingMs: () => remaining,
      exhausted: () => remaining <= 0,
    };
    // After the first recipe starts, only 29.999s are left.
    const res = await route.executeRecipeCron({
      budget: { ...budget, remainingMs: () => { const r = remaining; remaining = 29_999; return r; } },
    });
    const body = (await res.json()) as CronBody;
    expect(body.results?.map((r) => [r.recipeId, r.status])).toEqual([
      [r1.id, "success"],
      [r2.id, "deferred"],
    ]);
    expect(body.deferred).toBe(1);
  });

  it("interleaves due recipes across orgs instead of running one org's backlog first", async () => {
    const a1 = await seedDueRecipe(orgA, "A1", 180);
    const a2 = await seedDueRecipe(orgA, "A2", 120);
    const a3 = await seedDueRecipe(orgA, "A3", 90);
    const b1 = await seedDueRecipe(orgB, "B1", 30);

    const res = await route.executeRecipeCron({});
    const body = (await res.json()) as CronBody;

    expect(body.results?.map((r) => r.recipeId)).toEqual([a1.id, b1.id, a2.id, a3.id]);
    expect(body.results?.every((r) => r.status === "success")).toBe(true);
    expect(body.cleanupSkipped).toBe(false);
    const status = (await appConfigJson("cron_tick_status"))?.[ENDPOINT] as Record<string, unknown> | undefined;
    expect(status?.lastDeferredCount).toBe(0);
  });
});
