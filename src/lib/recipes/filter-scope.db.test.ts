// @vitest-environment node
/**
 * Filters must never widen the org scope.
 *
 * 1. A top-level OR filter was appended to `org_id = $1 AND object_type = $2`
 *    without parentheses, so `A OR B` returned every org's rows of every
 *    object type.
 * 2. Metric definitions reached buildRecipeQuery unparsed, and the filter
 *    group operator was interpolated raw, so a saved metric could run any SQL.
 *
 * Real Postgres, two orgs, through the recipe engine, the report run route
 * and the metrics routes and registry.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/recipes/filter-scope.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { RecipeConfig, TenantContext } from "@/types";

const tenant: { ctx: TenantContext | null } = { ctx: null };
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: async () => tenant.ctx }));

const SECRET_DEAL = "ORG-B-SECRET-DEAL";
const SECRET_CONTACT = "ORG-B-SECRET-CONTACT";
const OR_FILTERS = {
  operator: "OR" as const,
  rules: [
    { field: "deals.dealname", op: "eq", value: "Alpha" },
    { field: "deals.dealname", op: "is_not_null", value: "" },
  ],
};
const INJECTED_OPERATOR = "AND false OR (SELECT count(*) FROM organizations) >= 2 OR";

function config(overrides: Partial<RecipeConfig> = {}): RecipeConfig {
  return {
    baseObject: "deals",
    joins: [],
    fields: [{ object: "deals", property: "dealname", alias: "dealname" }],
    computedFields: [],
    filters: OR_FILTERS,
    groupBy: [],
    orderBy: [],
    aggregations: [],
    having: null,
    limit: null,
    schedule: null,
    changeAlertThreshold: null,
    ...overrides,
  };
}

describe.skipIf(!hasTestDb)("filters never widen the org scope", () => {
  let t: TestDatabase;
  let orgA: string;
  let managerId: string;
  let closeAppDb: () => Promise<void>;
  let engine: typeof import("./engine");
  let execute: typeof import("./execute");

  beforeAll(async () => {
    t = await createTestDatabase("revops_filter_scope");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    orgA = await seedOrg(t.sql, { name: "Org A" });
    const orgB = await seedOrg(t.sql, { name: "Org B" });
    managerId = await seedUser(t.sql, orgA, { role: "manager" });
    await seedCrmObjects(t.sql, orgA, "deals", [
      { hubspotId: "a1", properties: { dealname: "Alpha", amount: "100" }, associations: { contacts: ["ac1"] } },
      { hubspotId: "a2", properties: { dealname: "Beta", amount: "50" }, associations: { contacts: ["ac1"] } },
    ]);
    await seedCrmObjects(t.sql, orgA, "contacts", [{ hubspotId: "ac1", properties: { firstname: "Ann" } }]);
    await seedCrmObjects(t.sql, orgB, "deals", [{ hubspotId: "b1", properties: { dealname: SECRET_DEAL, amount: "999" } }]);
    await seedCrmObjects(t.sql, orgB, "contacts", [{ hubspotId: "bc1", properties: { dealname: SECRET_CONTACT } }]);
    engine = await import("./engine");
    execute = await import("./execute");
  }, 120_000);

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  function as(role: TenantContext["role"], userId = managerId) {
    tenant.ctx = { orgId: orgA, userId, hubId: "hub", role, ownerHubspotId: null };
  }

  async function run(cfg: RecipeConfig) {
    return execute.executeRecipeQuery(t.sql, engine.buildRecipeQuery(cfg, orgA), orgA);
  }

  it("flat path: an OR filter returns only org A's deals", async () => {
    const rows = await run(config());
    expect(rows.map((r) => r.dealname).sort()).toEqual(["Alpha", "Beta"]);
  });

  it("dedup aggregation path (join + base aggregation): an OR filter stays in org A", async () => {
    const rows = await run(
      config({
        fields: [],
        joins: [{ object: "contacts", via: "associations", joinType: "LEFT" }],
        aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
      })
    );
    expect(rows).toEqual([{ total: "150" }]);
  });

  it("the builder refuses a group operator other than AND or OR, even unvalidated", () => {
    const bad = config({ filters: { operator: INJECTED_OPERATOR as "AND", rules: OR_FILTERS.rules } });
    expect(() => engine.buildRecipeQuery(bad, orgA)).toThrow(/operator/i);
    const nested = config({
      filters: { operator: "AND", rules: [{ operator: INJECTED_OPERATOR as "AND", rules: OR_FILTERS.rules }] },
    });
    expect(() => engine.buildRecipeQuery(nested, orgA)).toThrow(/operator/i);
  });

  it("report run route: a recipe-backed report with an OR filter returns only org A's rows", async () => {
    const [recipe] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config) VALUES (${orgA}, 'OR recipe', ${t.sql.json(config() as never)}) RETURNING id`;
    const [report] = await t.sql<{ id: string }[]>`
      INSERT INTO reports (org_id, name, source_type, recipe_id) VALUES (${orgA}, 'OR report', 'recipe', ${recipe.id}) RETURNING id`;
    as("viewer");
    const { POST } = await import("@/app/api/reports/[id]/run/route");
    const res = await POST(new NextRequest("http://test", { method: "POST" }), { params: Promise.resolve({ id: report.id }) });
    const text = JSON.stringify(await res.json());
    expect(res.status).toBe(200);
    expect(text).not.toContain(SECRET_DEAL);
    expect(text).not.toContain(SECRET_CONTACT);
  });

  describe("metrics", () => {
    const definition = (filters: unknown) => ({
      objectType: "deals",
      aggregation: { field: "hs_object_id", function: "COUNT" },
      filters,
    });

    it("an OR-filtered metric counts only org A's deals", async () => {
      as("manager");
      const { POST } = await import("@/app/api/metrics/route");
      const res = await POST(
        new NextRequest("http://test/api/metrics", {
          method: "POST",
          body: JSON.stringify({ key: "or_count", name: "OR count", definition: definition(OR_FILTERS) }),
        })
      );
      expect(res.status).toBe(201);
      const registry = await import("@/lib/metrics/registry");
      const metric = await registry.getEffectiveMetric(orgA, "or_count");
      expect(await registry.computeMetric(orgA, metric!)).toBe(2);
    });

    it("POST rejects an injected filter operator with 400", async () => {
      as("manager");
      const { POST } = await import("@/app/api/metrics/route");
      const res = await POST(
        new NextRequest("http://test/api/metrics", {
          method: "POST",
          body: JSON.stringify({ key: "evil_post", name: "Evil", definition: definition({ operator: INJECTED_OPERATOR, rules: OR_FILTERS.rules }) }),
        })
      );
      expect(res.status).toBe(400);
    });

    it("PUT rejects an injected filter operator with 400", async () => {
      as("manager");
      const { PUT } = await import("@/app/api/metrics/[key]/route");
      const res = await PUT(
        new NextRequest("http://test/api/metrics/or_count", {
          method: "PUT",
          body: JSON.stringify({ definition: definition({ operator: INJECTED_OPERATOR, rules: OR_FILTERS.rules }) }),
        }),
        { params: Promise.resolve({ key: "or_count" }) }
      );
      expect(res.status).toBe(400);
    });

    it("a legacy stored metric with an injected operator is refused at compute time", async () => {
      await t.sql`
        INSERT INTO metric_definitions (org_id, key, name, object_type, definition)
        VALUES (${orgA}, 'legacy_evil', 'Legacy evil', 'deals',
                ${t.sql.json(definition({ operator: INJECTED_OPERATOR, rules: OR_FILTERS.rules }) as never)})`;
      const registry = await import("@/lib/metrics/registry");
      const metric = await registry.getEffectiveMetric(orgA, "legacy_evil");
      await expect(registry.computeMetric(orgA, metric!)).rejects.toThrow(/invalid metric definition/i);
    });

    it("viewers cannot create metrics", async () => {
      as("viewer");
      const { POST } = await import("@/app/api/metrics/route");
      const res = await POST(
        new NextRequest("http://test/api/metrics", {
          method: "POST",
          body: JSON.stringify({ key: "viewer_metric", name: "V", definition: definition(OR_FILTERS) }),
        })
      );
      expect(res.status).toBe(403);
    });
  });
});
