// @vitest-environment node
/**
 * User type (persona) routes, tenant isolation, audit, new-user
 * default and migration backfill, through the real handlers and a fresh
 * migrated database.
 *
 * Opt-in: TEST_DATABASE_URL=... npx vitest run src/app/api/settings/users/user-type.db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

const tenant: { ctx: TenantContext | null } = { ctx: null };
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: async () => tenant.ctx }));

type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

function as(orgId: string, userId: string, role: TenantContext["role"]) {
  tenant.ctx = { orgId, userId, hubId: "h", role, ownerHubspotId: null } as TenantContext;
}
function req(url: string, method: string, body?: unknown) {
  return new NextRequest(`http://localhost${url}`, { method, body: body === undefined ? undefined : JSON.stringify(body) });
}
const p = (id: string) => ({ params: Promise.resolve({ id }) });

describe.skipIf(!hasTestDb)("user type routes", () => {
  let t: TestDatabase;
  let putType: Handler;
  let defaults: { GET: () => Promise<Response>; PUT: (r: NextRequest) => Promise<Response> };
  let closeAppDb: () => Promise<void>;
  let org1: string, org2: string;
  const u: Record<string, string> = {};

  const typeOf = async (id: string) =>
    (await t.sql<{ user_type: string }[]>`SELECT user_type FROM users WHERE id = ${id}`)[0].user_type;

  beforeAll(async () => {
    t = await createTestDatabase("revops_user_type");
    const appDb = await bindAppDb(t.url);
    closeAppDb = () => appDb.client.end({ timeout: 5 });
    org1 = await seedOrg(t.sql);
    org2 = await seedOrg(t.sql);
    u.admin = await seedUser(t.sql, org1, { role: "admin" });
    u.manager = await seedUser(t.sql, org1, { role: "manager" });
    u.viewer = await seedUser(t.sql, org1, { role: "viewer" });
    u.other = await seedUser(t.sql, org2, { role: "admin" });
    putType = (await import("./[id]/type/route")).PUT as unknown as Handler;
    defaults = (await import("./default-type/route")) as unknown as typeof defaults;
  });

  afterAll(async () => {
    await closeAppDb?.();
    await t?.drop();
  });

  it("seeded users default to revops", async () => {
    expect(await typeOf(u.viewer)).toBe("revops");
  });

  it("viewers and managers get 403 and nothing changes", async () => {
    for (const role of ["viewer", "manager"] as const) {
      as(org1, u[role], role);
      expect((await putType(req("/x", "PUT", { userType: "finance" }), p(u.viewer))).status).toBe(403);
      expect((await defaults.PUT(req("/d", "PUT", { defaultType: "finance" }))).status).toBe(403);
    }
    expect(await typeOf(u.viewer)).toBe("revops");
  });

  it("admin changes a type, it persists, and an audit row is written", async () => {
    as(org1, u.admin, "admin");
    const res = await putType(req("/x", "PUT", { userType: "finance" }), p(u.viewer));
    expect(res.status).toBe(200);
    expect(await typeOf(u.viewer)).toBe("finance");
    const audit = await t.sql`SELECT * FROM audit_log WHERE action = 'user.type_update' AND entity_id = ${u.viewer}`;
    expect(audit).toHaveLength(1);
    expect(audit[0].org_id).toBe(org1);
    expect(audit[0].changes).toEqual({ userType: { before: "revops", after: "finance" } });
  });

  it("rejects an unknown type with 400 and leaves the user unchanged", async () => {
    as(org1, u.admin, "admin");
    const res = await putType(req("/x", "PUT", { userType: "ceo" }), p(u.viewer));
    expect(res.status).toBe(400);
    expect((await putType(req("/x", "PUT", {}), p(u.viewer))).status).toBe(400);
    expect(await typeOf(u.viewer)).toBe("finance");
  });

  it("an admin cannot retype a user of another org", async () => {
    as(org1, u.admin, "admin");
    const res = await putType(req("/x", "PUT", { userType: "executive" }), p(u.other));
    expect(res.status).toBe(404);
    expect(await typeOf(u.other)).toBe("revops");
  });

  it("default type is org scoped, audited, and listed with user types", async () => {
    as(org1, u.admin, "admin");
    expect((await defaults.PUT(req("/d", "PUT", { defaultType: "rep" }))).status).toBe(200);
    expect((await defaults.PUT(req("/d", "PUT", { defaultType: "nope" }))).status).toBe(400);
    const rows = await t.sql<{ id: string; default_user_type: string }[]>`SELECT id, default_user_type FROM organizations`;
    expect(rows.find((r) => r.id === org1)!.default_user_type).toBe("rep");
    expect(rows.find((r) => r.id === org2)!.default_user_type).toBe("revops");
    expect(await t.sql`SELECT 1 FROM audit_log WHERE action = 'org.default_user_type_update' AND org_id = ${org1}`).toHaveLength(1);

    const body = await (await defaults.GET()).json();
    expect(body.defaultType).toBe("rep");
    expect(body.userTypes[u.viewer]).toBe("finance");
    expect(body.userTypes[u.other]).toBeUndefined();
  });

  it("new users inherit the org default type", async () => {
    const { resolveNewUserType } = await import("@/lib/auth/user-types");
    const [org] = await t.sql<{ default_user_type: string }[]>`SELECT default_user_type FROM organizations WHERE id = ${org1}`;
    const [row] = await t.sql<{ user_type: string }[]>`
      INSERT INTO users (org_id, email, role, user_type)
      VALUES (${org1}, 'new@example.com', 'viewer', ${resolveNewUserType(org.default_user_type)})
      RETURNING user_type`;
    expect(row.user_type).toBe("rep");
  });

  it("the migration backfills a pre-existing user without a user_type value to revops", async () => {
    const fx = await createTestDatabase("revops_user_type_mig", { migrate: false });
    try {
      const { default: fs } = await import("node:fs");
      const path = await import("node:path");
      const dir = path.resolve(process.cwd(), "drizzle");
      const files = fs.readdirSync(dir).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
      const migrationIdx = files.findIndex((f) => /user_type/.test(f));
      expect(migrationIdx).toBeGreaterThan(0);
      const run = async (list: string[]) => {
        for (const f of list) {
          for (const stmt of fs.readFileSync(path.join(dir, f), "utf8").split("--> statement-breakpoint")) {
            if (stmt.trim()) await fx.sql.unsafe(stmt);
          }
        }
      };
      await run(files.slice(0, migrationIdx));
      const { encrypt } = await import("@/lib/crypto");
      const [o] = await fx.sql<{ id: string }[]>`
        INSERT INTO organizations (name, hub_id, access_token_encrypted, refresh_token_encrypted, token_expires_at)
        VALUES ('Legacy', 'legacy-hub', ${encrypt("a")}, ${encrypt("b")}, now()) RETURNING id`;
      await fx.sql`INSERT INTO users (org_id, email, role) VALUES (${o.id}, 'old@example.com', 'viewer')`;
      await run(files.slice(migrationIdx));
      const [after] = await fx.sql<{ user_type: string }[]>`SELECT user_type FROM users WHERE email = 'old@example.com'`;
      expect(after.user_type).toBe("revops");
      const [orgAfter] = await fx.sql<{ default_user_type: string }[]>`SELECT default_user_type FROM organizations`;
      expect(orgAfter.default_user_type).toBe("revops");
    } finally {
      await fx.drop();
    }
  });
});
