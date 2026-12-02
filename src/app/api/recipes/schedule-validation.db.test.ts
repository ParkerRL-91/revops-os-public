// @vitest-environment node
/**
 * POST /api/recipes and PUT /api/recipes/:id reject an invalid cron
 * with 400 before any write, and GET /api/recipes/datasets lists recipes that
 * have never produced a dataset (with their last failure) without changing the
 * existing `datasets` array.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/app/api/recipes/schedule-validation.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

const tenant: { ctx: TenantContext | null } = { ctx: null };
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: async () => tenant.ctx }));

const CONFIG = {
  baseObject: "deals",
  joins: [],
  fields: [{ object: "deals", property: "dealname", alias: "Deal" }],
  computedFields: [],
  filters: { operator: "AND", rules: [] },
  groupBy: [],
  orderBy: [],
  aggregations: [],
  having: null,
  limit: null,
  schedule: null,
  changeAlertThreshold: null,
};

const req = (body: unknown) =>
  new NextRequest("http://localhost/api/recipes", { method: "POST", body: JSON.stringify(body) });

describe.skipIf(!hasTestDb)("recipe schedule validation and never-succeeded datasets", () => {
  let t: TestDatabase;
  let closeAppDb: () => Promise<void>;
  let list: typeof import("./route");
  let byId: typeof import("./[id]/route");
  let datasets: typeof import("./datasets/route");
  let orgId: string;

  const count = async () => (await t.sql`SELECT count(*)::int AS n FROM recipes WHERE org_id = ${orgId}`)[0].n as number;
  const put = (id: string, body: unknown) =>
    byId.PUT(req(body), { params: Promise.resolve({ id }) });

  beforeAll(async () => {
    t = await createTestDatabase("revops_recipe_schedule");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    orgId = await seedOrg(t.sql);
    const userId = await seedUser(t.sql, orgId, { role: "manager" });
    tenant.ctx = { orgId, userId, hubId: "hub", role: "manager", ownerHubspotId: null };
    list = await import("./route");
    byId = await import("./[id]/route");
    datasets = await import("./datasets/route");
  }, 120_000);

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  it("POST rejects an invalid cron with 400 and creates no row", async () => {
    const before = await count();
    const res = await list.POST(req({ name: "Bad", config: CONFIG, schedule: "not a cron", scheduleEnabled: true }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/five fields/);
    expect(await count()).toBe(before);
  });

  it("POST rejects an invalid cron even when the schedule is disabled", async () => {
    const res = await list.POST(req({ name: "Bad2", config: CONFIG, schedule: "61 * * * *", scheduleEnabled: false }));
    expect(res.status).toBe(400);
  });

  it("POST rejects an invalid cron carried in config.schedule", async () => {
    const res = await list.POST(
      req({ name: "Bad3", config: { ...CONFIG, schedule: { cron: "bad", enabled: true } }, schedule: null, scheduleEnabled: false })
    );
    expect(res.status).toBe(400);
  });

  it("POST accepts a valid cron and arms nextRunAt", async () => {
    const res = await list.POST(req({ name: "Good", config: CONFIG, schedule: "*/5 * * * *", scheduleEnabled: true }));
    expect(res.status).toBe(201);
    const { recipe } = await res.json();
    expect(recipe.nextRunAt).not.toBeNull();
  });

  it("PUT rejects an invalid cron with 400 and leaves the recipe unchanged", async () => {
    const [r] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config, schedule, schedule_enabled)
      VALUES (${orgId}, 'Put target', ${t.sql.json(CONFIG as never)}, '0 6 * * *', true) RETURNING id`;
    const res = await put(r.id, { schedule: "every day", scheduleEnabled: true });
    expect(res.status).toBe(400);
    const [row] = await t.sql`SELECT schedule FROM recipes WHERE id = ${r.id}`;
    expect(row.schedule).toBe("0 6 * * *");
    expect((await put(r.id, { schedule: "0 7 * * *", scheduleEnabled: true })).status).toBe(200);
  });

  it("PUT rejects enabling a recipe that has no cron", async () => {
    const [r] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config) VALUES (${orgId}, 'No cron', ${t.sql.json(CONFIG as never)}) RETURNING id`;
    expect((await put(r.id, { scheduleEnabled: true })).status).toBe(400);
  });

  it("lists a never-succeeded recipe with its failure and keeps existing datasets unchanged", async () => {
    const [ok] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config, last_run_status, schedule, schedule_enabled)
      VALUES (${orgId}, 'Has data', ${t.sql.json(CONFIG as never)}, 'success', '0 6 * * *', true) RETURNING id`;
    await t.sql`INSERT INTO recipe_results (org_id, recipe_id, data, row_count)
      VALUES (${orgId}, ${ok.id}, ${t.sql.json([{ Deal: "A" }])}, 1)`;
    const [bad] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config, last_run_status, last_run_error)
      VALUES (${orgId}, 'Never worked', ${t.sql.json(CONFIG as never)}, 'error', 'column "x" does not exist') RETURNING id`;

    const body = await (await datasets.GET()).json();
    expect(body.datasets.map((d: { recipeId: string }) => d.recipeId)).toEqual([ok.id]);
    expect(body.datasets[0]).toMatchObject({ recipeName: "Has data", schedule: "0 6 * * *", scheduleEnabled: true });
    expect(body.datasets[0].nextRunAt).toBeDefined();
    const pending = body.pendingRecipes as { recipeId: string }[];
    expect(pending.map((p) => p.recipeId)).not.toContain(ok.id);
    expect(pending.find((p) => p.recipeId === bad.id)).toMatchObject({
      recipeId: bad.id,
      recipeName: "Never worked",
      lastRunStatus: "error",
      lastRunError: 'column "x" does not exist',
    });
  });
});
