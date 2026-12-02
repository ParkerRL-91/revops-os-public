// @vitest-environment node
/**
 * The recipe permission matrix, through the real route handlers and
 * a fresh migrated database. Viewers and API keys (always role "viewer") may
 * only read; managers and admins create, edit, validate and run; only admins
 * delete and apply bulk updates. A denied request must leave the database
 * untouched.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/app/api/recipes/recipe-roles.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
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

type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

describe.skipIf(!hasTestDb)("recipe routes enforce the role matrix", () => {
  let t: TestDatabase;
  let orgId: string;
  let recipeId: string;
  let routes: {
    create: Handler;
    update: Handler;
    remove: Handler;
    run: Handler;
    validate: Handler;
    bulk: Handler;
  };
  let closeAppDb: () => Promise<void>;
  const users: Record<TenantContext["role"], string> = { viewer: "", manager: "", admin: "" };

  beforeAll(async () => {
    t = await createTestDatabase("revops_recipe_roles");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    orgId = await seedOrg(t.sql);
    for (const role of ["viewer", "manager", "admin"] as const) users[role] = await seedUser(t.sql, orgId, { role });
    await seedCrmObjects(t.sql, orgId, "deals", [{ hubspotId: "d1", properties: { dealname: "Alpha", dealstage: "open" } }]);
    const list = await import("./route");
    const byId = await import("./[id]/route");
    const run = await import("./[id]/run/route");
    const validate = await import("./validate/route");
    const bulk = await import("./bulk-update/route");
    routes = {
      create: list.POST as unknown as Handler,
      update: byId.PUT as unknown as Handler,
      remove: byId.DELETE as unknown as Handler,
      run: run.POST as unknown as Handler,
      validate: validate.POST as unknown as Handler,
      bulk: bulk.POST as unknown as Handler,
    };
  }, 120_000);

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM recipe_runs WHERE org_id = ${orgId}`;
    await t.sql`DELETE FROM recipe_results WHERE org_id = ${orgId}`;
    await t.sql`DELETE FROM recipes WHERE org_id = ${orgId}`;
    const [row] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config) VALUES (${orgId}, 'Seeded', ${t.sql.json(CONFIG)}) RETURNING id`;
    recipeId = row.id;
  });

  function as(role: TenantContext["role"], userId?: string) {
    tenant.ctx = { orgId, userId: userId ?? users[role], hubId: "hub", role, ownerHubspotId: null };
  }

  const json = (body: unknown) =>
    new NextRequest("http://test/api/recipes", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  const params = () => ({ params: Promise.resolve({ id: recipeId }) });

  const calls = {
    create: () => routes.create(json({ name: "New", config: CONFIG }), params()),
    update: () => routes.update(json({ name: "Renamed" }), params()),
    remove: () => routes.remove(json({}), params()),
    run: () => routes.run(json({}), params()),
    validate: () => routes.validate(json({ config: CONFIG }), params()),
    bulkPreview: () =>
      routes.bulk(json({ mode: "preview", data: [{ id: "d1", v: "won" }], mapping: { identifierColumn: "id", objectType: "deals", fieldColumn: "v", targetField: "dealstage" } }), params()),
    bulkApply: () =>
      routes.bulk(json({ mode: "apply", data: [{ id: "d1", v: "won" }], mapping: { identifierColumn: "id", objectType: "deals", fieldColumn: "v", targetField: "dealstage" } }), params()),
  };

  async function state() {
    const [r] = await t.sql<{ recipes: number; runs: number; name: string; stage: string }[]>`
      SELECT (SELECT count(*)::int FROM recipes WHERE org_id = ${orgId}) AS recipes,
             (SELECT count(*)::int FROM recipe_runs WHERE org_id = ${orgId}) AS runs,
             (SELECT name FROM recipes WHERE id = ${recipeId}) AS name,
             (SELECT properties->>'dealstage' FROM crm_objects WHERE org_id = ${orgId} AND hubspot_id = 'd1') AS stage`;
    return r;
  }

  for (const [label, role, userId] of [
    ["viewer", "viewer", undefined],
    ["API key", "viewer", "api-key-00000000"],
  ] as const) {
    it(`${label}: every mutation is 403 and nothing changes`, async () => {
      as(role, userId);
      const before = await state();
      for (const [name, call] of Object.entries(calls)) {
        const res = await call();
        expect(res.status, name).toBe(403);
      }
      expect(await state()).toEqual(before);
    });
  }

  it("manager: creates, edits, validates, runs and previews; cannot delete or apply", async () => {
    as("manager");
    expect((await calls.create()).status).toBe(201);
    expect((await calls.update()).status).toBe(200);
    expect((await calls.validate()).status).toBe(200);
    expect((await calls.run()).status).toBe(200);
    expect((await calls.bulkPreview()).status).toBe(200);
    expect((await calls.remove()).status).toBe(403);
    expect((await calls.bulkApply()).status).toBe(403);
    const after = await state();
    expect(after.recipes).toBe(2);
    expect(after.name).toBe("Renamed");
    expect(after.stage).toBe("open");
  });

  it("admin: deletes and applies bulk updates", async () => {
    as("admin");
    expect((await calls.bulkApply()).status).toBe(200);
    expect((await calls.remove()).status).toBe(200);
    const after = await state();
    expect(after.recipes).toBe(0);
    expect(after.stage).toBe("won");
  });

  it("a malformed stored config returns 400 and marks its run row error, never left running", async () => {
    as("manager");
    for (const config of [
      { ...CONFIG, fields: "nope" },
      { ...CONFIG, filters: { operator: "AND", rules: [{ field: "deals.dealname", op: "eq", value: "x", operator: "AND", rules: "abc" }] } },
      { ...CONFIG, filters: { operator: "AND", rules: [{ field: "deals.dealname", op: "eq", value: "x", operator: "AND", rules: {} }] } },
    ]) {
      await t.sql`UPDATE recipes SET config = ${t.sql.json(config as never)} WHERE id = ${recipeId}`;
      await t.sql`DELETE FROM recipe_runs WHERE recipe_id = ${recipeId}`;
      const res = await calls.run();
      expect([200, 400]).toContain(res.status);
      const runs = await t.sql<{ status: string }[]>`SELECT status FROM recipe_runs WHERE recipe_id = ${recipeId}`;
      expect(runs.map((r) => r.status)).not.toContain("running");
      if (res.status === 400) expect(runs.map((r) => r.status)).toEqual(["error"]);
    }
    await t.sql`UPDATE recipes SET config = ${t.sql.json({ ...CONFIG, fields: "nope" } as never)} WHERE id = ${recipeId}`;
    expect((await calls.run()).status).toBe(400);
  });

  it("a run request while the recipe is already running is 409 with an error and adds no run", async () => {
    as("manager");
    await t.sql`INSERT INTO recipe_runs (org_id, recipe_id, status) VALUES (${orgId}, ${recipeId}, 'running')`;

    const busy = await calls.run();
    expect(busy.status).toBe(409);
    const body = (await busy.json()) as { error?: string };
    expect(typeof body.error).toBe("string");
    expect(body.error!.trim()).not.toBe("");
    expect((await state()).runs).toBe(1);

    await t.sql`DELETE FROM recipe_runs WHERE recipe_id = ${recipeId}`;
    const ok = await calls.run();
    expect(ok.status).toBe(200);
    const okBody = (await ok.json()) as { status: string; superseded?: boolean; data?: unknown[] };
    expect(okBody.status).toBe("success");
    expect(okBody.superseded).toBe(false);
    expect(Array.isArray(okBody.data)).toBe(true);
    const [r] = await t.sql<{ last_run_status: string }[]>`SELECT last_run_status FROM recipes WHERE id = ${recipeId}`;
    expect(r.last_run_status).toBe("success");

    // The dataset is stamped with its run's start, not the finish, so an older
    // run that finishes last can never overwrite a newer dataset.
    const [stamp] = await t.sql<{ executed_ms: string; started_ms: string }[]>`
      SELECT floor(extract(epoch FROM rr.executed_at) * 1000)::bigint::text AS executed_ms,
             floor(extract(epoch FROM ru.started_at) * 1000)::bigint::text AS started_ms
        FROM recipe_results rr JOIN recipe_runs ru ON ru.recipe_id = rr.recipe_id
       WHERE rr.recipe_id = ${recipeId}`;
    expect(stamp.executed_ms).toBe(stamp.started_ms);
  });

  it("reads stay open to viewers", async () => {
    as("viewer");
    const list = await import("./route");
    const res = await list.GET();
    expect(res.status).toBe(200);
  });
});
