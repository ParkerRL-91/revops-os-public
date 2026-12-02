// @vitest-environment node
/**
 * GET /api/dashboards/menu against Postgres.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/app/api/dashboards/menu
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";

describe.skipIf(!hasTestDb)("the dashboards menu endpoint", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let route: typeof import("./route");
  let orgA: string;
  let orgB: string;
  let me: string;
  let colleague: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_dash_menu");
    appDb = await bindAppDb(t.url);
    route = await import("./route");
    orgA = await seedOrg(t.sql, { name: "A" });
    orgB = await seedOrg(t.sql, { name: "B" });
    me = await seedUser(t.sql, orgA);
    colleague = await seedUser(t.sql, orgA);
    const other = await seedUser(t.sql, orgB);
    await t.sql`INSERT INTO dashboards (org_id, name, config, is_default, created_by) VALUES
      (${orgA}, 'Sales overview', '{}'::jsonb, true, null),
      (${orgA}, 'Board pack', '{}'::jsonb, false, ${me}),
      (${orgA}, 'Alex deals', '{}'::jsonb, false, ${colleague}),
      (${orgB}, 'Other org secret', '{}'::jsonb, false, ${other})`;
  }, 120_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  it("returns only the caller org's dashboards, split into premade, yours and shared", async () => {
    vi.mocked(withTenant).mockResolvedValue({ orgId: orgA, userId: me, hubId: "h", role: "viewer", ownerHubspotId: null });
    const body = (await (await route.GET()).json()) as Record<string, { name: string }[]>;
    expect(body.premade.map((d) => d.name)).toEqual(["Sales overview"]);
    expect(body.yours.map((d) => d.name)).toEqual(["Board pack"]);
    expect(body.shared.map((d) => d.name)).toEqual(["Alex deals"]);
    expect(JSON.stringify(body)).not.toContain("Other org secret");
  });
});
