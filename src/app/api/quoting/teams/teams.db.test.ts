// @vitest-environment node
/**
 * The /api/quoting/teams routes the Access page needs.
 * Opt-in: TEST_DATABASE_URL=... npx vitest run src/app/api/quoting/teams
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Role = TenantContext["role"];

describe.skipIf(!hasTestDb)("quoting teams routes (Postgres)", () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  let orgOff: string;
  const u: Record<string, string> = {};
  const tenantMock = vi.mocked(withTenant);
  const as = (role: Role, orgId: string) =>
    tenantMock.mockResolvedValue({ orgId, userId: u[`${role}:${orgId}`], hubId: "hub", role, ownerHubspotId: null });

  async function call(rel: "" | "[id]", method: string, opts: { body?: unknown; id?: string } = {}) {
    const mod = (await (rel === "" ? import("./route") : import("./[id]/route"))) as unknown as Record<string, Handler>;
    return mod[method](
      new Request(`http://localhost/api/quoting/teams/${opts.id ?? ""}`, {
        method,
        headers: { "content-type": "application/json" },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }),
      { params: Promise.resolve(opts.id ? { id: opts.id } : ({} as Record<string, string>)) }
    );
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json = async (res: Response) => (await res.json()) as Record<string, any>;
  const audits = async (orgId: string, action: string) =>
    (await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE org_id = ${orgId} AND action = ${action}`)[0].n;

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_teams");
    await bindAppDb(t.url);
    orgA = await seedOrg(t.sql, { name: "Org A" });
    orgB = await seedOrg(t.sql, { name: "Org B" });
    orgOff = await seedOrg(t.sql, { name: "Org Off" });
    for (const org of [orgA, orgB, orgOff]) {
      for (const role of ["viewer", "manager", "admin"] as const) u[`${role}:${org}`] = await seedUser(t.sql, org, { role });
    }
    for (const [org, on] of [[orgA, true], [orgB, true], [orgOff, false]] as const) {
      await t.sql`UPDATE organizations SET org_config = ${t.sql.json({
        modules: { enabled: { revops: true, gtm: false, quoting: on }, quotingPricing: false },
      })} WHERE id = ${org}`;
    }
  });
  afterAll(async () => {
    await t?.drop();
  });

  it("answers 404 when the module is off and 403 below admin", async () => {
    as("admin", orgOff);
    expect((await call("", "GET")).status).toBe(404);
    for (const role of ["viewer", "manager"] as const) {
      as(role, orgA);
      expect((await call("", "GET")).status).toBe(403);
      expect((await call("", "POST", { body: { name: "x" } })).status).toBe(403);
    }
  });

  it("answers 404 when the module is off and 403 below admin on PUT and DELETE /teams/[id]", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    as("admin", orgOff);
    expect((await call("[id]", "PUT", { id, body: { name: "x" } })).status).toBe(404);
    expect((await call("[id]", "DELETE", { id })).status).toBe(404);
    for (const role of ["viewer", "manager"] as const) {
      as(role, orgA);
      expect((await call("[id]", "PUT", { id, body: { name: "x" } })).status).toBe(403);
      expect((await call("[id]", "DELETE", { id })).status).toBe(403);
    }
  });

  it("creates, lists, renames and deletes a team and audits every write", async () => {
    as("admin", orgA);
    const created = await call("", "POST", { body: { name: "East", memberIds: [u[`viewer:${orgA}`]] } });
    expect(created.status).toBe(201);
    const team = (await json(created)).team;
    expect(team.members).toHaveLength(1);
    expect(await audits(orgA, "quoting.team.create")).toBe(1);

    const listed = await json(await call("", "GET"));
    expect(listed.teams.map((x: { name: string }) => x.name)).toContain("East");

    const updated = await call("[id]", "PUT", { id: team.id, body: { name: "East Coast", memberIds: [] } });
    expect(updated.status).toBe(200);
    expect((await json(updated)).team.members).toHaveLength(0);
    expect(await audits(orgA, "quoting.team.update")).toBe(1);

    expect((await call("[id]", "DELETE", { id: team.id })).status).toBe(200);
    expect(await audits(orgA, "quoting.team.delete")).toBe(1);
  });

  it("validates the name and refuses members from another org", async () => {
    as("admin", orgA);
    expect((await call("", "POST", { body: { name: "" } })).status).toBe(400);
    const res = await call("", "POST", { body: { name: "Mixed", memberIds: [u[`viewer:${orgB}`]] } });
    expect(res.status).toBe(400);
    expect((await json(res)).fieldErrors.memberIds).toBeDefined();
  });

  it("is isolated per org: another org's team is invisible, not editable, not deletable", async () => {
    as("admin", orgB);
    const teamB = (await json(await call("", "POST", { body: { name: "Only B" } }))).team;
    as("admin", orgA);
    const names = (await json(await call("", "GET"))).teams.map((x: { name: string }) => x.name);
    expect(names).not.toContain("Only B");
    expect((await call("[id]", "PUT", { id: teamB.id, body: { name: "Hijack" } })).status).toBe(404);
    expect((await call("[id]", "DELETE", { id: teamB.id })).status).toBe(404);
    expect(await audits(orgA, "quoting.team.delete")).toBe(1);
  });

  it("answers a duplicate team name with a field error, not a 500", async () => {
    as("admin", orgA);
    await call("", "POST", { body: { name: "Dup" } });
    const res = await call("", "POST", { body: { name: "Dup" } });
    expect(res.status).toBe(409);
    expect((await json(res)).fieldErrors.name).toBeDefined();
  });
});
