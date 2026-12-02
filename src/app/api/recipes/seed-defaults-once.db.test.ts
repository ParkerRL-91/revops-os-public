// @vitest-environment node
/**
 * The six default recipes are seeded once per org. Before this,
 * GET /api/recipes reseeded whenever an org had zero recipes, so deleting the
 * defaults brought them back, and two concurrent first GETs seeded twice.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/app/api/recipes/seed-defaults-once.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

const tenant: { ctx: TenantContext | null } = { ctx: null };
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: async () => tenant.ctx }));

describe.skipIf(!hasTestDb)("default recipes are seeded once per org", () => {
  let t: TestDatabase;
  let closeAppDb: () => Promise<void>;
  let GET: () => Promise<Response>;
  let defaults: typeof import("@/lib/recipes/defaults");

  beforeAll(async () => {
    t = await createTestDatabase("revops_seed_once");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    GET = (await import("./route")).GET as unknown as () => Promise<Response>;
    defaults = await import("@/lib/recipes/defaults");
  }, 120_000);

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  const count = async (orgId: string) => {
    const [r] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM recipes WHERE org_id = ${orgId}`;
    return r.n;
  };
  const list = async (orgId: string) => {
    tenant.ctx = { orgId, userId: "u", hubId: "hub", role: "viewer", ownerHubspotId: null };
    const res = await GET();
    expect(res.status).toBe(200);
    return ((await res.json()) as { recipes: unknown[] }).recipes;
  };

  it("seeds the six defaults on the first GET, and deleted defaults stay deleted", async () => {
    const orgId = await seedOrg(t.sql);

    expect(await list(orgId)).toHaveLength(6);
    const [org] = await t.sql<{ recipes_seeded_at: Date | null }[]>`
      SELECT recipes_seeded_at FROM organizations WHERE id = ${orgId}`;
    expect(org.recipes_seeded_at).not.toBeNull();

    await t.sql`DELETE FROM recipes WHERE org_id = ${orgId}`;
    expect(await list(orgId)).toHaveLength(0);
    expect(await count(orgId)).toBe(0);
  });

  it("two concurrent seeds for one org create six recipes, not twelve", async () => {
    const orgId = await seedOrg(t.sql);

    const [a, b] = await Promise.all([defaults.createDefaultRecipes(orgId), defaults.createDefaultRecipes(orgId)]);

    expect(await count(orgId)).toBe(6);
    const sizes = [Object.keys(a).length, Object.keys(b).length].sort();
    expect(sizes).toEqual([0, 6]);
  });

  it("an org that already has a recipe but no seeded marker gets nothing added", async () => {
    const orgId = await seedOrg(t.sql);
    await t.sql`INSERT INTO recipes (org_id, name, config) VALUES (${orgId}, 'Mine', '{}'::jsonb)`;

    expect(await defaults.createDefaultRecipes(orgId)).toEqual({});
    expect(await count(orgId)).toBe(1);
  });

  it("createDefaultReports with the empty map a repeat seed returns is a no-op", async () => {
    const orgId = await seedOrg(t.sql);
    await defaults.createDefaultRecipes(orgId);
    const again = await defaults.createDefaultRecipes(orgId);
    expect(again).toEqual({});
    await defaults.createDefaultReports(orgId, again);
    const [r] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM reports WHERE org_id = ${orgId}`;
    expect(r.n).toBe(0);
  });
});
