// @vitest-environment node
/**
 * Schema drift is reported at read time against the org's current
 * schemaSnapshot by GET /api/recipes and the three dataset read routes.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/app/api/recipes/route.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

const tenant: { ctx: TenantContext | null } = { ctx: null };
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: async () => tenant.ctx }));

const snapshot = {
  objects: ["deals"],
  pipelines: [],
  properties: {
    deals: ["dealname", "amount", "dealstage"].map((name) => ({
      name,
      label: name,
      type: "string",
      fieldType: "text",
      groupName: "dealinformation",
    })),
  },
  associations: [],
  owners: [],
  accountInfo: {},
  discoveredAt: "2026-11-07T00:00:00.000Z",
};

const config = (properties: string[]) => ({
  baseObject: "deals",
  joins: [],
  fields: properties.map((property) => ({ object: "deals", property, alias: property })),
  computedFields: [],
  filters: { operator: "AND", rules: [] },
  groupBy: [],
  orderBy: [],
  aggregations: [],
  having: null,
  limit: 100,
  schedule: null,
  changeAlertThreshold: null,
});

type Warned = { id: string; schemaWarnings: string[] };

describe.skipIf(!hasTestDb)("schema drift warnings on recipe and dataset reads", () => {
  let t: TestDatabase;
  let closeAppDb: () => Promise<void>;
  let list: typeof import("./route");
  let datasets: typeof import("./datasets/route");
  let dataset: typeof import("./datasets/[id]/route");
  let meta: typeof import("./datasets/[id]/meta/route");
  let orgId: string;
  let noSnapshotOrgId: string;
  let driftedRecipeId: string;
  let cleanRecipeId: string;
  let invalidRecipeId: string;
  let driftedDatasetId: string;
  let invalidDatasetId: string;
  let noSnapshotDatasetId: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_schema_drift");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    list = await import("./route");
    datasets = await import("./datasets/route");
    dataset = await import("./datasets/[id]/route");
    meta = await import("./datasets/[id]/meta/route");

    orgId = await seedOrg(t.sql, { schemaSnapshot: snapshot });
    noSnapshotOrgId = await seedOrg(t.sql);
    const userId = await seedUser(t.sql, orgId);
    tenant.ctx = { orgId, userId, hubId: "hub", role: "viewer", ownerHubspotId: null };

    const insertRecipe = async (org: string, name: string, cfg: unknown) => {
      const [r] = await t.sql<{ id: string }[]>`
        INSERT INTO recipes (org_id, name, config) VALUES (${org}, ${name}, ${t.sql.json(cfg as never)}) RETURNING id`;
      return r.id;
    };
    const insertDataset = async (org: string, recipeId: string) => {
      const [d] = await t.sql<{ id: string }[]>`
        INSERT INTO recipe_results (org_id, recipe_id, data, row_count)
        VALUES (${org}, ${recipeId}, ${t.sql.json([{ dealname: "Acme", deal_amount_old: null }])}, 1)
        RETURNING id`;
      return d.id;
    };

    driftedRecipeId = await insertRecipe(orgId, "Drifted", config(["dealname", "deal_amount_old"]));
    cleanRecipeId = await insertRecipe(orgId, "Clean", config(["dealname", "amount"]));
    invalidRecipeId = await insertRecipe(orgId, "Broken", { fields: "nope" });
    driftedDatasetId = await insertDataset(orgId, driftedRecipeId);
    invalidDatasetId = await insertDataset(orgId, invalidRecipeId);
    const otherRecipe = await insertRecipe(noSnapshotOrgId, "No snapshot", config(["deal_amount_old"]));
    noSnapshotDatasetId = await insertDataset(noSnapshotOrgId, otherRecipe);
  }, 120_000);

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  const asOrg = (id: string) => {
    tenant.ctx = { ...tenant.ctx!, orgId: id };
  };

  it("GET /api/recipes attaches a warning naming the missing property to the drifted recipe only", async () => {
    asOrg(orgId);
    const res = await list.GET();
    expect(res.status).toBe(200);
    const { recipes } = (await res.json()) as { recipes: Warned[] };
    const byId = new Map(recipes.map((r) => [r.id, r]));
    expect(byId.get(driftedRecipeId)!.schemaWarnings).toHaveLength(1);
    expect(byId.get(driftedRecipeId)!.schemaWarnings[0]).toContain('"deal_amount_old"');
    expect(byId.get(cleanRecipeId)!.schemaWarnings).toEqual([]);
    expect(byId.get(invalidRecipeId)!.schemaWarnings).toHaveLength(1);
    expect(byId.get(invalidRecipeId)!.schemaWarnings[0]).toMatch(/configuration is invalid/i);
  });

  it("GET /api/recipes/datasets carries the linked recipe's warnings", async () => {
    asOrg(orgId);
    const res = await datasets.GET();
    const body = (await res.json()) as { datasets: Warned[] };
    const byId = new Map(body.datasets.map((d) => [d.id, d]));
    expect(byId.get(driftedDatasetId)!.schemaWarnings[0]).toContain('"deal_amount_old"');
    expect(byId.get(invalidDatasetId)!.schemaWarnings[0]).toMatch(/configuration is invalid/i);
  });

  it("GET /api/recipes/datasets/[id] and its meta carry the warnings", async () => {
    asOrg(orgId);
    const params = { params: Promise.resolve({ id: driftedDatasetId }) };
    const full = await dataset.GET(new Request("http://localhost/x"), params);
    expect(full.status).toBe(200);
    const fullBody = (await full.json()) as { dataset: Warned };
    expect(fullBody.dataset.schemaWarnings[0]).toContain('"deal_amount_old"');

    const m = await meta.GET(new Request("http://localhost/x"), {
      params: Promise.resolve({ id: driftedDatasetId }),
    });
    const metaBody = (await m.json()) as { dataset: Warned };
    expect(metaBody.dataset.schemaWarnings).toEqual(fullBody.dataset.schemaWarnings);
  });

  it("changes the dataset ETag when the drift warnings change, so a 304 never replays stale warnings", async () => {
    asOrg(orgId);
    const get = (headers: Record<string, string> = {}) =>
      dataset.GET(new Request("http://localhost/x", { headers }), {
        params: Promise.resolve({ id: driftedDatasetId }),
      });
    const before = (await get()).headers.get("etag")!;
    const fixedSnapshot = {
      ...snapshot,
      properties: { deals: [...snapshot.properties.deals, { ...snapshot.properties.deals[0], name: "deal_amount_old" }] },
    };
    await t.sql`UPDATE organizations SET schema_snapshot = ${t.sql.json(fixedSnapshot as never)} WHERE id = ${orgId}`;
    try {
      const res = await get({ "if-none-match": before });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { dataset: Warned }).dataset.schemaWarnings).toEqual([]);
    } finally {
      await t.sql`UPDATE organizations SET schema_snapshot = ${t.sql.json(snapshot as never)} WHERE id = ${orgId}`;
    }
  });

  it("reports no drift for an org with no schema snapshot", async () => {
    asOrg(noSnapshotOrgId);
    const res = await meta.GET(new Request("http://localhost/x"), {
      params: Promise.resolve({ id: noSnapshotDatasetId }),
    });
    expect(((await res.json()) as { dataset: Warned }).dataset.schemaWarnings).toEqual([]);
  });
});
