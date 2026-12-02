// @vitest-environment node
/**
 * GET /api/recipes/:id/runs and the trigger column written by startRecipeRun.
 * Opt-in: TEST_DATABASE_URL=... npx vitest run "src/app/api/recipes/[id]/runs"
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

const tenant: { ctx: TenantContext | NextResponse | null } = { ctx: null };
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: async () => tenant.ctx }));

type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

describe.skipIf(!hasTestDb)("recipe run history", () => {
  let t: TestDatabase;
  let orgId: string;
  let otherOrgId: string;
  let recipeId: string;
  let GET: Handler;
  let startRecipeRun: typeof import("@/lib/recipes/run-lifecycle").startRecipeRun;
  let reapStuckRunsForRecipe: typeof import("@/lib/recipes/reaper").reapStuckRunsForRecipe;
  let appClient: Awaited<ReturnType<typeof bindAppDb>>["client"];
  const ctxFor = (org: string, role: TenantContext["role"]) =>
    ({ orgId: org, userId: null, hubId: "h", role, ownerHubspotId: null }) as unknown as TenantContext;
  const call = (id = recipeId) =>
    GET(new NextRequest(`http://x/api/recipes/${id}/runs`), { params: Promise.resolve({ id }) });

  beforeAll(async () => {
    t = await createTestDatabase("revops_run_history");
    const appDb = await bindAppDb(t.url);
    appClient = appDb.client;
    orgId = await seedOrg(t.sql);
    otherOrgId = await seedOrg(t.sql);
    const [r] = await t.sql`INSERT INTO recipes (org_id, name, config) VALUES (${orgId}, 'R', '{}'::jsonb) RETURNING id`;
    recipeId = r.id;
    GET = (await import("./route")).GET as unknown as Handler;
    startRecipeRun = (await import("@/lib/recipes/run-lifecycle")).startRecipeRun;
    reapStuckRunsForRecipe = (await import("@/lib/recipes/reaper")).reapStuckRunsForRecipe;
  }, 120_000);

  afterAll(async () => {
    await appClient?.end({ timeout: 5 });
    await t?.drop();
  });

  it("returns runs newest-first with trigger, truncated and the stored error", async () => {
    await t.sql`INSERT INTO recipe_runs (org_id, recipe_id, status, row_count, duration_ms, started_at, completed_at, trigger, truncated)
      VALUES (${orgId}, ${recipeId}, 'success', 5000, 900, NOW() - INTERVAL '3 hours', NOW() - INTERVAL '3 hours', 'cron', true)`;
    await t.sql`INSERT INTO recipe_runs (org_id, recipe_id, status, error, started_at, completed_at)
      VALUES (${orgId}, ${recipeId}, 'error', 'The recipe references a property that no longer exists.', NOW() - INTERVAL '1 hour', NOW() - INTERVAL '1 hour')`;
    tenant.ctx = ctxFor(orgId, "viewer");
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.runs.map((r: { status: string }) => r.status)).toEqual(["error", "success"]);
    expect(body.runs[0]).toMatchObject({ trigger: "manual", truncated: false, error: "The recipe references a property that no longer exists." });
    expect(body.runs[1]).toMatchObject({ trigger: "cron", truncated: true, rowCount: 5000, durationMs: 900 });
  });

  it("shows a reaper-failed run with its plain-text reason", async () => {
    const [stuck] = await t.sql`INSERT INTO recipe_runs (org_id, recipe_id, status, started_at)
      VALUES (${orgId}, ${recipeId}, 'running', NOW() - INTERVAL '2 hours') RETURNING id`;
    await reapStuckRunsForRecipe(appClient, recipeId);
    const body = await (await call()).json();
    const row = body.runs.find((r: { id: string }) => r.id === stuck.id);
    expect(row.status).toBe("error");
    expect(row.error).toMatch(/abandoned/);
  });

  it("caps the list at the latest 20 runs", async () => {
    for (let i = 0; i < 25; i++) {
      await t.sql`INSERT INTO recipe_runs (org_id, recipe_id, status, row_count, started_at, completed_at)
        VALUES (${orgId}, ${recipeId}, 'success', 1, NOW() - ${i + 10} * INTERVAL '1 minute', NOW())`;
    }
    const body = await (await call()).json();
    expect(body.runs).toHaveLength(20);
  });

  it("404s for a recipe in another org", async () => {
    tenant.ctx = ctxFor(otherOrgId, "admin");
    expect((await call()).status).toBe(404);
  });

  it("passes through the unauthenticated response", async () => {
    tenant.ctx = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    expect((await call()).status).toBe(401);
  });

  it("rejects a caller below viewer with 403", async () => {
    tenant.ctx = ctxFor(orgId, "none" as TenantContext["role"]);
    expect((await call()).status).toBe(403);
  });

  it("startRecipeRun persists the trigger", async () => {
    const [r2] = await t.sql`INSERT INTO recipes (org_id, name, config) VALUES (${orgId}, 'R2', '{}'::jsonb) RETURNING id`;
    const started = await startRecipeRun({ recipeId: r2.id, orgId, trigger: "cron" });
    expect("run" in started && started.run.trigger).toBe("cron");
    await t.sql`UPDATE recipe_runs SET status = 'success' WHERE recipe_id = ${r2.id}`;
    const manual = await startRecipeRun({ recipeId: r2.id, orgId });
    expect("run" in manual && manual.run.trigger).toBe("manual");
  });

  it("returns 500 with an error body when the query fails", async () => {
    tenant.ctx = ctxFor(orgId, "viewer");
    const res = await call("not-a-uuid");
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBeTruthy();
  });
});
