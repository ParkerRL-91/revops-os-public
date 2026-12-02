// @vitest-environment node
/**
 * GET /api/settings/hubspot-scopes — role gate and org isolation on a fresh migrated database.
 * Opt-in: TEST_DATABASE_URL=... npx vitest run src/app/api/settings/hubspot-scopes/route.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

const tenant: { ctx: TenantContext | null } = { ctx: null };
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: async () => tenant.ctx }));

const as = (orgId: string, role: TenantContext["role"]) => {
  tenant.ctx = { orgId, userId: "u", hubId: "h", role, ownerHubspotId: null } as TenantContext;
};

describe.skipIf(!hasTestDb)("GET /api/settings/hubspot-scopes", () => {
  let t: TestDatabase;
  let GET: () => Promise<Response>;
  let closeAppDb: () => Promise<void>;
  let full: string, partial: string, unrecorded: string;
  let required: readonly string[];

  beforeAll(async () => {
    t = await createTestDatabase("revops_hs_scopes");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    required = (await import("@/lib/hubspot/quoting-scopes")).requiredQuotingScopes;
    full = await seedOrg(t.sql);
    partial = await seedOrg(t.sql);
    unrecorded = await seedOrg(t.sql);
    await t.sql`UPDATE organizations SET hubspot_granted_scopes = ${t.sql.array(["oauth", ...required])} WHERE id = ${full}`;
    await t.sql`UPDATE organizations SET hubspot_granted_scopes = ${t.sql.array(["files", "oauth"])} WHERE id = ${partial}`;
    GET = (await import("./route")).GET;
  });

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  it("rejects viewers", async () => {
    as(full, "viewer");
    expect((await GET()).status).toBe(403);
  });

  it("returns each org's own grant (two orgs)", async () => {
    as(full, "manager");
    const a = await (await GET()).json();
    expect(a).toMatchObject({ recorded: true, missing: [], reconnectRequired: false });
    as(partial, "admin");
    const b = await (await GET()).json();
    expect(b.granted).toEqual(["files", "oauth"]);
    expect(b.missing).toContain("crm.objects.quotes.write");
    expect(b.missing).not.toContain("files");
    expect(b.reconnectRequired).toBe(true);
  });

  it("flags reconnect when no grant was recorded yet", async () => {
    as(unrecorded, "admin");
    const c = await (await GET()).json();
    expect(c).toMatchObject({ granted: [], recorded: false, reconnectRequired: true });
    expect(c.missing).toEqual([...required]);
  });
});
