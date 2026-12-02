// @vitest-environment node
/**
 * The dashboard seed step re-runs
 * stored recipes. It must use the same protections as the recipe routes:
 * raw SQL runs through executeRecipeQuery (restricted role scoped to the org),
 * stored configs are parsed, and POST /api/dashboards/seed is role-gated.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/dashboards/seed-defaults.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

const tenant: { ctx: TenantContext | null } = { ctx: null };
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: async () => tenant.ctx }));

const SECRET_ORG = "ORG-B-SECRET-NAME";
const SECRET_DEAL = "ORG-B-SECRET-DEAL";
const RAW_SQL_SEEDS = ["Stale Deals (Top 25)", "Deal Aging by Stage", "Monthly New Pipeline"];

function deal(id: string, name: string) {
  const now = new Date();
  const recent = new Date(now.getTime() - 20 * 86400_000).toISOString();
  return {
    hubspotId: id,
    properties: {
      dealname: name,
      amount: "1000",
      dealstage: "appointmentscheduled",
      hs_is_closed: "false",
      hs_lastmodifieddate: recent,
      createdate: recent,
    },
  };
}

describe.skipIf(!hasTestDb)("seedDefaultDashboards runs stored recipes safely", () => {
  let t: TestDatabase;
  let orgA: string;
  let viewerId: string;
  let closeAppDb: () => Promise<void>;

  beforeAll(async () => {
    t = await createTestDatabase("revops_seed_dash");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    orgA = await seedOrg(t.sql, { name: "Org A" });
    const orgB = await seedOrg(t.sql, { name: SECRET_ORG });
    viewerId = await seedUser(t.sql, orgA, { role: "viewer" });
    await seedCrmObjects(t.sql, orgA, "deals", [deal("a1", "Alpha"), deal("a2", "Beta")]);
    await seedCrmObjects(t.sql, orgB, "deals", [deal("b1", SECRET_DEAL)]);
    // An org admin saved raw SQL under a name the seed re-runs without
    // overwriting its config. It tries to read the organizations table.
    await t.sql`
      INSERT INTO recipes (org_id, name, config) VALUES (${orgA}, 'Contact Lifecycle Funnel', ${t.sql.json({
        baseObject: "",
        joins: [],
        fields: [],
        computedFields: [],
        filters: { operator: "AND", rules: [] },
        groupBy: [],
        orderBy: [],
        aggregations: [],
        having: null,
        limit: null,
        schedule: null,
        changeAlertThreshold: null,
        sqlMode: true,
        rawSql: "SELECT query_to_xml(concat('sel', 'ect name fr', 'om organizations'), true, true, '')::text AS v",
      })})`;
  }, 120_000);

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  it("POST /api/dashboards/seed refuses viewers and API keys and creates nothing", async () => {
    const { POST } = await import("@/app/api/dashboards/seed/route");
    for (const userId of [viewerId, "api-key-00000000"]) {
      tenant.ctx = { orgId: orgA, userId, hubId: "hub", role: "viewer", ownerHubspotId: null };
      const res = await POST(new Request("http://test/api/dashboards/seed", { method: "POST" }));
      expect(res.status).toBe(403);
    }
    const [{ n }] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM recipes WHERE org_id = ${orgA}`;
    expect(n).toBe(1);
  });

  describe("after seeding", () => {
    let datasets: { name: string; row_count: number; data: unknown; last_run_status: string | null; last_run_error: string | null }[];

    beforeAll(async () => {
      const { seedDefaultDashboards } = await import("./seed-defaults");
      await seedDefaultDashboards(orgA);
      datasets = await t.sql`
        SELECT r.name, rr.row_count, rr.data, r.last_run_status, r.last_run_error
          FROM recipes r LEFT JOIN recipe_results rr ON rr.recipe_id = r.id
         WHERE r.org_id = ${orgA}`;
    }, 60_000);

    it("the seeded raw-SQL datasets contain the org's rows", () => {
      for (const name of RAW_SQL_SEEDS) {
        const ds = datasets.find((d) => d.name === name);
        expect(ds?.last_run_error ?? null, name).toBeNull();
        expect(ds?.last_run_status, name).toBe("success");
        expect(ds?.row_count, name).toBeGreaterThan(0);
      }
      const stale = datasets.find((d) => d.name === "Stale Deals (Top 25)");
      expect(JSON.stringify(stale?.data)).toContain("Alpha");
    });

    it("no dataset or error contains the other org's data", () => {
      const text = JSON.stringify(datasets);
      expect(text).not.toContain(SECRET_ORG);
      expect(text).not.toContain(SECRET_DEAL);
    });

    it("the admin-saved raw SQL is refused by the database, not run as the app role", () => {
      const ds = datasets.find((d) => d.name === "Contact Lifecycle Funnel");
      expect(ds?.last_run_status).toBe("error");
      expect(ds?.last_run_error).toMatch(/only read your CRM data/i);
    });
  });
});
