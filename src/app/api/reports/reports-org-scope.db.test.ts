// @vitest-environment node
/**
 * A report may link only to a recipe of its own org, and report
 * mutations are role-gated. Before the fix, POST /api/reports stored any
 * recipeId (including another org's, or a non-UUID that surfaced as a
 * Postgres 22P02 500) for any role, and the report-delivery cron loaded the
 * linked recipe by id alone, so org A could schedule org B's recipe
 * configuration (raw SQL included) against org A's data.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/app/api/reports/reports-org-scope.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { bindAppDb, createTestDatabase, hasTestDb, seedCrmObjects, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

process.env.CRON_SECRET = "test-cron-secret-430";

const tenant: { ctx: TenantContext | null } = { ctx: null };
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: async () => tenant.ctx }));
vi.mock("@/lib/dashboard/schedule-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/dashboard/schedule-engine")>()),
  sendDeliveryEmail: vi.fn(async () => ({ success: true })),
}));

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

type IdHandler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

describe.skipIf(!hasTestDb)("report recipe links are scoped to the caller's org", () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  let recipeA: string;
  let recipeB: string;
  const usersA: Record<TenantContext["role"], string> = { viewer: "", manager: "", admin: "" };
  let createReport: (req: Request) => Promise<Response>;
  let patchReport: IdHandler;
  let deleteReport: IdHandler;
  let runCron: (req: NextRequest) => Promise<Response>;
  let closeAppDb: () => Promise<void>;

  beforeAll(async () => {
    t = await createTestDatabase("revops_report_scope");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    orgA = await seedOrg(t.sql, { name: "Org A" });
    orgB = await seedOrg(t.sql, { name: "Org B" });
    for (const role of ["viewer", "manager", "admin"] as const) usersA[role] = await seedUser(t.sql, orgA, { role });
    await seedCrmObjects(t.sql, orgA, "deals", [
      { hubspotId: "a1", properties: { dealname: "Alpha" } },
      { hubspotId: "a2", properties: { dealname: "Bravo" } },
    ]);
    await seedCrmObjects(t.sql, orgB, "deals", [{ hubspotId: "b1", properties: { dealname: "Org B secret" } }]);
    [{ id: recipeA }] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config) VALUES (${orgA}, 'A recipe', ${t.sql.json(CONFIG)}) RETURNING id`;
    [{ id: recipeB }] = await t.sql<{ id: string }[]>`
      INSERT INTO recipes (org_id, name, config) VALUES (${orgB}, 'B recipe', ${t.sql.json(CONFIG)}) RETURNING id`;
    const list = await import("./route");
    const byId = await import("./[id]/route");
    const cron = await import("../cron/report-delivery/route");
    createReport = list.POST;
    patchReport = byId.PATCH as unknown as IdHandler;
    deleteReport = byId.DELETE as unknown as IdHandler;
    runCron = cron.POST as unknown as (req: NextRequest) => Promise<Response>;
  }, 120_000);

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM report_snapshots`;
    await t.sql`DELETE FROM reports`;
    as("admin");
  });

  function as(role: TenantContext["role"]) {
    tenant.ctx = { orgId: orgA, userId: usersA[role], hubId: "hub", role, ownerHubspotId: null };
  }

  function post(body: Record<string, unknown>) {
    return createReport(
      new Request("http://localhost/api/reports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    );
  }

  async function reportCount(orgId: string): Promise<number> {
    const [row] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM reports WHERE org_id = ${orgId}`;
    return row.n;
  }

  async function insertReport(recipeId: string, sourceType = "recipe"): Promise<string> {
    const [row] = await t.sql<{ id: string }[]>`
      INSERT INTO reports (org_id, name, source_type, recipe_id, schedule_enabled, schedule_cron, schedule_recipients)
      VALUES (${orgA}, ${"Scheduled " + recipeId.slice(0, 8)}, ${sourceType}, ${recipeId}, true, '0 8 * * *',
              ${t.sql.json(["ops@example.com"])})
      RETURNING id`;
    return row.id;
  }

  describe("POST /api/reports", () => {
    it("refuses another org's recipeId with 404 and stores nothing", async () => {
      const res = await post({ name: "Borrowed", sourceType: "recipe", recipeId: recipeB });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({
        error: "recipe_not_found",
        message: "Recipe not found in this organization",
      });
      expect(await reportCount(orgA)).toBe(0);
    });

    it("refuses an unknown recipe UUID with 404", async () => {
      const res = await post({ name: "Ghost", sourceType: "recipe", recipeId: "6f1c2e2a-1d3b-4c5e-9f00-000000000430" });
      expect(res.status).toBe(404);
      expect(await reportCount(orgA)).toBe(0);
    });

    it("rejects a non-UUID recipeId with 400 instead of a database error", async () => {
      const res = await post({ name: "Bad id", sourceType: "recipe", recipeId: "not-a-uuid" });
      expect(res.status).toBe(400);
      expect(await reportCount(orgA)).toBe(0);
    });

    it("creates a report linked to the caller's own recipe", async () => {
      as("manager");
      const res = await post({ name: "Own", sourceType: "recipe", recipeId: recipeA });
      expect(res.status).toBe(201);
      const { report } = await res.json();
      expect(report.recipeId).toBe(recipeA);
      expect(report.orgId).toBe(orgA);
    });

    it("does not store a recipeId on a pre-built report", async () => {
      const res = await post({ name: "Pre-built", sourceType: "pre_built", preBuiltKey: "pipeline_by_stage", recipeId: recipeB });
      expect(res.status).toBe(201);
      const [row] = await t.sql<{ recipe_id: string | null }[]>`SELECT recipe_id FROM reports WHERE org_id = ${orgA}`;
      expect(row.recipe_id).toBeNull();
    });

    it("refuses a viewer with 403 and stores nothing", async () => {
      as("viewer");
      const res = await post({ name: "Viewer", sourceType: "recipe", recipeId: recipeA });
      expect(res.status).toBe(403);
      expect((await res.json()).requiredRole).toBe("manager");
      expect(await reportCount(orgA)).toBe(0);
    });
  });

  describe("PATCH and DELETE /api/reports/:id", () => {
    it("lets a manager update and refuses a viewer through requireRole", async () => {
      const id = await insertReport(recipeA);
      const params = { params: Promise.resolve({ id }) };
      const patch = (name: string) =>
        patchReport(
          new Request(`http://localhost/api/reports/${id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name }),
          }),
          params
        );

      as("viewer");
      const denied = await patch("Viewer rename");
      expect(denied.status).toBe(403);
      expect((await denied.json()).requiredRole).toBe("manager");

      as("manager");
      expect((await patch("Manager rename")).status).toBe(200);
      const [row] = await t.sql<{ name: string }[]>`SELECT name FROM reports WHERE id = ${id}`;
      expect(row.name).toBe("Manager rename");
    });

    it("regression guard (passes on old code): keeps the stored recipeId when PATCH sends a different recipe of the same org", async () => {
      const [{ id: otherRecipeA }] = await t.sql<{ id: string }[]>`
        INSERT INTO recipes (org_id, name, config) VALUES (${orgA}, 'A second recipe', ${t.sql.json(CONFIG)}) RETURNING id`;
      const id = await insertReport(recipeA);
      as("manager");
      const res = await patchReport(
        new Request(`http://localhost/api/reports/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Relinked?", recipeId: otherRecipeA }),
        }),
        { params: Promise.resolve({ id }) }
      );
      expect(res.status).toBe(200);
      const [row] = await t.sql<{ name: string; recipe_id: string }[]>`SELECT name, recipe_id FROM reports WHERE id = ${id}`;
      expect(row.name).toBe("Relinked?");
      expect(row.recipe_id).toBe(recipeA);
    });

    it("lets only an admin delete", async () => {
      const id = await insertReport(recipeA);
      const params = { params: Promise.resolve({ id }) };
      const del = () => deleteReport(new Request(`http://localhost/api/reports/${id}`, { method: "DELETE" }), params);

      as("manager");
      const denied = await del();
      expect(denied.status).toBe(403);
      expect((await denied.json()).requiredRole).toBe("admin");
      expect(await reportCount(orgA)).toBe(1);

      as("admin");
      expect((await del()).status).toBe(200);
      expect(await reportCount(orgA)).toBe(0);
    });
  });

  describe("report-delivery cron", () => {
    function cronRequest() {
      return new NextRequest("http://localhost/api/cron/report-delivery", {
        method: "POST",
        headers: { authorization: "Bearer test-cron-secret-430" },
      });
    }

    it("refuses a report linked to another org's recipe and stores no snapshot", async () => {
      const id = await insertReport(recipeB);
      const res = await runCron(cronRequest());
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.results).toEqual([
        expect.objectContaining({ id, status: "failed", error: "Linked recipe not found in this organization" }),
      ]);
      const [row] = await t.sql<{ last_schedule_status: string; last_schedule_error: string }[]>`
        SELECT last_schedule_status, last_schedule_error FROM reports WHERE id = ${id}`;
      expect(row.last_schedule_status).toBe("failed");
      expect(row.last_schedule_error).toBe("Linked recipe not found in this organization");
      const snapshots = await t.sql`SELECT 1 FROM report_snapshots WHERE report_id = ${id}`;
      expect(snapshots).toHaveLength(0);
    });

    it("records the failing report and still delivers the next due report in the same run", async () => {
      const bad = await insertReport(recipeB);
      const good = await insertReport(recipeA);
      const res = await runCron(cronRequest());
      expect(res.status).toBe(200);
      const { results } = (await res.json()) as { results: { id: string; status: string; error?: string }[] };
      expect(results).toHaveLength(2);
      expect(results.find((r) => r.id === bad)).toMatchObject({
        status: "failed",
        error: "Linked recipe not found in this organization",
      });
      expect(results.find((r) => r.id === good)).toMatchObject({ status: "delivered" });
      const rows = await t.sql<{ id: string; last_schedule_status: string; last_schedule_error: string | null }[]>`
        SELECT id, last_schedule_status, last_schedule_error FROM reports WHERE id IN (${bad}, ${good})`;
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      expect(byId[bad].last_schedule_status).toBe("failed");
      expect(byId[bad].last_schedule_error).toBe("Linked recipe not found in this organization");
      expect(byId[good].last_schedule_status).toBe("success");
      expect(byId[good].last_schedule_error).toBeNull();
      const snaps = await t.sql<{ report_id: string }[]>`SELECT report_id FROM report_snapshots`;
      expect(snaps.map((s) => s.report_id)).toEqual([good]);
    });

    it("still delivers a report linked to its own org's recipe", async () => {
      const id = await insertReport(recipeA);
      const res = await runCron(cronRequest());
      const body = await res.json();
      expect(body.results).toEqual([expect.objectContaining({ id, status: "delivered" })]);
      const [snap] = await t.sql<{ row_count: number }[]>`SELECT row_count FROM report_snapshots WHERE report_id = ${id}`;
      expect(snap.row_count).toBe(2);
    });
  });
});
