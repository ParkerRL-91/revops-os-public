// @vitest-environment node
/**
 * The navigation context the server sidebar resolves from, on a fresh migrated database
 * with two orgs: role views, modules and the user row never cross tenants.
 *
 * Opt-in: TEST_DATABASE_URL=... npx vitest run src/lib/navigation/server.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

const tenant: { ctx: TenantContext | null } = { ctx: null };
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: async () => tenant.ctx }));

describe.skipIf(!hasTestDb)("loadNavigationContext", () => {
  let t: TestDatabase;
  let closeAppDb: () => Promise<void>;
  let load: typeof import("./server").loadNavigationContext;
  let org1: string, org2: string;
  const u: Record<string, string> = {};

  const as = (orgId: string, userId: string, role: TenantContext["role"]) => {
    tenant.ctx = { orgId, userId, hubId: "h", role, ownerHubspotId: null } as TenantContext;
  };

  beforeAll(async () => {
    t = await createTestDatabase("revops_nav");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    org1 = await seedOrg(t.sql);
    org2 = await seedOrg(t.sql);
    u.viewer1 = await seedUser(t.sql, org1, { role: "viewer" });
    u.admin1 = await seedUser(t.sql, org1, { role: "admin" });
    u.viewer2 = await seedUser(t.sql, org2, { role: "viewer" });
    await t.sql`UPDATE users SET user_type = 'finance' WHERE id = ${u.viewer1}`;
    await t.sql`UPDATE organizations SET org_config = ${t.sql.json({ modules: { enabled: { revops: true, gtm: true, quoting: false } }, roleViews: { manager: { hiddenPages: ["/goals"] } } })} WHERE id = ${org1}`;
    load = (await import("./server")).loadNavigationContext;
  });

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  it("returns null without a session", async () => {
    tenant.ctx = null;
    const { NextResponse } = await import("next/server");
    tenant.ctx = NextResponse.json({}, { status: 401 }) as unknown as TenantContext;
    expect(await load()).toBeNull();
  });

  it("reads the user, their type, the org's modules and the default viewer restrictions", async () => {
    as(org1, u.viewer1, "viewer");
    const nav = (await load())!;
    expect(nav.userType).toBe("finance");
    expect(nav.enabledModules).toEqual(["revops", "gtm"]);
    // org1 saved a manager-only roleViews: the viewer default must still apply, as in /api/settings/role-views
    expect(nav.roleRestrictions).toEqual(["/settings", "/audit", "/automation", "/recipes", "/data-quality"]);
  });

  it("never restricts an admin", async () => {
    as(org1, u.admin1, "admin");
    expect((await load())!.roleRestrictions).toEqual([]);
  });

  it("does not leak another org's modules or users", async () => {
    as(org2, u.viewer2, "viewer");
    const nav = (await load())!;
    expect(nav.enabledModules).toEqual(["revops"]);
    as(org2, u.viewer1, "viewer");
    const crossed = (await load())!;
    expect(crossed.userName).toBeNull();
    expect(crossed.userType).toBe("revops");
  });
});
