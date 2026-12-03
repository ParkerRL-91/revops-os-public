// @vitest-environment node
/**
 * The guided metrics routes on a fresh
 * migrated database, through the real handlers.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/app/api/guided-metrics/guided-metrics.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { bindAppDb, createTestDatabase, hasTestDb, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

const tenant: { ctx: TenantContext | null } = { ctx: null };
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: async () => tenant.ctx }));

type Handler = (req: NextRequest, ctx?: { params: Promise<{ id: string }> }) => Promise<Response>;

describe.skipIf(!hasTestDb)("guided metrics routes", () => {
  let t: TestDatabase;
  let orgId: string;
  let otherOrg: string;
  let closeAppDb: () => Promise<void>;
  const users: Record<TenantContext["role"], string> = { viewer: "", manager: "", admin: "" };
  let routes: { context: () => Promise<Response>; preview: Handler; save: Handler; runReport: Handler };

  beforeAll(async () => {
    t = await createTestDatabase("revops_guided_routes");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    const { seedGuidedOrg, seedNoiseOrg } = await import("@/lib/guided-metrics/seed.test-helper");
    orgId = await seedGuidedOrg(t.sql);
    otherOrg = await seedNoiseOrg(t.sql);
    for (const role of ["viewer", "manager", "admin"] as const) users[role] = await seedUser(t.sql, orgId, { role });
    const context = await import("./route");
    const preview = await import("./preview/route");
    const save = await import("./save/route");
    const run = await import("../reports/[id]/run/route");
    routes = {
      context: context.GET as unknown as () => Promise<Response>,
      preview: preview.POST as unknown as Handler,
      save: save.POST as unknown as Handler,
      runReport: run.POST as unknown as Handler,
    };
  }, 120_000);

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  const as = (role: TenantContext["role"], org = orgId) => {
    tenant.ctx = { orgId: org, userId: users[role] || users.admin, hubId: "hub", role, ownerHubspotId: null };
  };
  const post = (body: unknown) =>
    new NextRequest("http://localhost/api/guided-metrics", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

  it("returns the org's readiness context", async () => {
    as("viewer");
    const res = await routes.context();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.context.objectCounts.deals).toBe(9);
    expect(body.context.pipelines[0].id).toBe("default");
  });

  it("previews for any role, row-limited, with columns and the definition", async () => {
    as("viewer");
    const res = await routes.preview(post({ templateId: "win_rate", answers: { window: "all_time", breakdown: "rep" } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.title).toBe("Win rate by rep");
    expect(body.rows.map((r: Record<string, unknown>) => [r.hubspot_owner_id, Number(r.win_rate)])).toEqual([
      ["A", 75],
      ["B", 50],
    ]);
    expect(body.columns[0]).toEqual({ key: "hubspot_owner_id", label: "Rep", format: "owner" });
    expect(body.definition).toContain("Win rate = won deals / closed deals (won + lost).");
  });

  it("answers 422 with the pending question or the reason instead of running", async () => {
    as("viewer");
    const pending = await routes.preview(post({ templateId: "nrr", answers: { renewalValues: "" } }));
    expect(pending.status).toBe(422);
    expect(await pending.json()).toMatchObject({ code: "needs_answer", pending: ["renewalValues"] });
    const unavailable = await routes.preview(post({ templateId: "meetings_logged", answers: {} }));
    expect(unavailable.status).toBe(422);
    expect(await unavailable.json()).toMatchObject({ code: "unavailable", error: "No meetings have synced from HubSpot yet." });
    expect((await routes.preview(post({ templateId: "nope" }))).status).toBe(404);
    expect((await routes.preview(post({}))).status).toBe(400);
  });

  let reportId: string;
  let recipeId: string;

  it("lets only managers and admins save", async () => {
    as("viewer");
    const denied = await routes.save(post({ templateId: "bookings", answers: {} }));
    expect(denied.status).toBe(403);
    expect((await t.sql`SELECT count(*)::int AS n FROM reports WHERE org_id = ${orgId}`)[0].n).toBe(0);
  });

  it("saves a recipe, a guided_metric report with the answers, a dataset and audit entries", async () => {
    as("manager");
    const res = await routes.save(post({ templateId: "bookings", answers: { window: "all_time", breakdown: "rep" }, name: "Bookings by rep" }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ title: "Bookings by rep", rowCount: 2, runError: null, widget: { type: "bar_chart", xField: "hubspot_owner_id", yField: "won_value" } });
    reportId = body.reportId;
    recipeId = body.recipeId;
    const [report] = await t.sql`SELECT source_type, recipe_id, chart_config, name FROM reports WHERE id = ${reportId}`;
    expect(report.source_type).toBe("guided_metric");
    expect(report.recipe_id).toBe(recipeId);
    expect(report.chart_config.guided).toMatchObject({ templateId: "bookings", answers: { window: "all_time", breakdown: "rep" } });
    const [dataset] = await t.sql`SELECT id, row_count FROM recipe_results WHERE recipe_id = ${recipeId}`;
    expect(dataset.id).toBe(body.datasetId);
    expect(dataset.row_count).toBe(2);
    const audit = await t.sql`SELECT action FROM audit_log WHERE org_id = ${orgId} ORDER BY created_at`;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["recipe.create", "report.create"]));
  });

  it("runs the saved report through the report run route", async () => {
    as("viewer");
    const res = await routes.runReport(new NextRequest("http://localhost/api/reports/x/run", { method: "POST" }), { params: Promise.resolve({ id: reportId }) });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.reduce((s: number, r: Record<string, unknown>) => s + Number(r.won_value), 0)).toBe(7200);
  });

  it("re-saving with the report id updates the same report and recipe", async () => {
    as("admin");
    const res = await routes.save(post({ templateId: "bookings", answers: { window: "all_time", breakdown: "month" }, reportId }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect([body.reportId, body.recipeId]).toEqual([reportId, recipeId]);
    const [report] = await t.sql`SELECT chart_config, name FROM reports WHERE id = ${reportId}`;
    expect(report.chart_config.guided.answers.breakdown).toBe("month");
    expect(report.name).toBe("Bookings by month");
    expect((await t.sql`SELECT count(*)::int AS n FROM reports WHERE org_id = ${orgId}`)[0].n).toBe(1);
    const audit = await t.sql`SELECT action FROM audit_log WHERE org_id = ${orgId}`;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["report.update", "recipe.update"]));
  });

  it("cannot update another org's report", async () => {
    await seedUser(t.sql, otherOrg, { role: "admin" });
    as("admin", otherOrg);
    const res = await routes.save(post({ templateId: "bookings", answers: {}, reportId }));
    expect(res.status).toBe(404);
    const [report] = await t.sql`SELECT chart_config FROM reports WHERE id = ${reportId}`;
    expect(report.chart_config.guided.answers.breakdown).toBe("month");
  });

  it("can save only the dataset (for a dashboard widget) without a report", async () => {
    as("manager");
    const res = await routes.save(post({ templateId: "calls_logged", answers: { breakdown: "rep" }, createReport: false }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.reportId).toBeNull();
    expect(body.datasetId).toBeTruthy();
    expect(body.widget).toMatchObject({ type: "bar_chart", yField: "activities" });
  });
});
