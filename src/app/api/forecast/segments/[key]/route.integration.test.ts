import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import postgres from "postgres";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://revops:revops_dev_password@localhost:5433/revops";
process.env.DATABASE_URL = DATABASE_URL;

vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });

const withTenantMock = vi.fn();
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: withTenantMock }));
vi.mock("@/lib/audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/audit")>("@/lib/audit");
  return { ...actual, logAuditEvent: vi.fn() };
});

const sql = postgres(DATABASE_URL, { max: 1 });
const orgId = "00000000-0000-4000-8000-000000000627";
const otherOrgId = "00000000-0000-4000-8000-000000000628";
const userId = "00000000-0000-4000-8000-000000000629";
const scenarioA = "00000000-0000-4000-8000-00000000062a";
const scenarioB = "00000000-0000-4000-8000-00000000062b";
const otherScenario = "00000000-0000-4000-8000-00000000062c";

async function cleanup() {
  for (const org of [orgId, otherOrgId]) {
    await sql`DELETE FROM forecast_scenarios WHERE org_id = ${org}`;
    await sql`DELETE FROM forecast_segments WHERE org_id = ${org}`;
  }
  await sql`DELETE FROM users WHERE org_id IN ${sql([orgId, otherOrgId])}`;
  await sql`DELETE FROM organizations WHERE id IN ${sql([orgId, otherOrgId])}`;
}

async function seedMarketRows(scenarioId: string, segmentKey: string) {
  await sql`INSERT INTO forecast_assumptions (scenario_id, segment_key) VALUES (${scenarioId}, ${segmentKey})`;
  await sql`INSERT INTO forecast_performance_targets (scenario_id, role_key, segment_key) VALUES (${scenarioId}, 'ae', ${segmentKey})`;
  await sql`INSERT INTO forecast_staffing_plans (scenario_id, role_key, segment_key) VALUES (${scenarioId}, 'ae', ${segmentKey})`;
}

async function countRows(scenarioIds: string[], segmentKey: string) {
  const [a] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM forecast_assumptions WHERE scenario_id IN ${sql(scenarioIds)} AND segment_key = ${segmentKey}`;
  const [p] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM forecast_performance_targets WHERE scenario_id IN ${sql(scenarioIds)} AND segment_key = ${segmentKey}`;
  const [s] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM forecast_staffing_plans WHERE scenario_id IN ${sql(scenarioIds)} AND segment_key = ${segmentKey}`;
  return { assumptions: a.n, targets: p.n, staffing: s.n };
}

const call = async (key: string) => {
  const { DELETE } = await import("./route");
  return DELETE(new Request(`http://localhost/api/forecast/segments/${key}`, { method: "DELETE" }), {
    params: Promise.resolve({ key }),
  });
};

describe("DELETE /api/forecast/segments/[key] (real Postgres)", () => {
  beforeAll(async () => {
    await import("./route");
    await cleanup();
    for (const [id, hub] of [[orgId, "test-hub-627"], [otherOrgId, "test-hub-628"]]) {
      await sql`
        INSERT INTO organizations (id, name, hub_id, access_token_encrypted, refresh_token_encrypted, token_expires_at)
        VALUES (${id}, 'Segment Delete Test Org', ${hub}, 'enc', 'enc', now() + interval '1 hour')`;
    }
    await sql`INSERT INTO users (id, org_id, email, role) VALUES (${userId}, ${orgId}, 'seg-delete-test@example.com', 'admin')`;
  });
  afterAll(async () => {
    await cleanup();
    await sql.end();
  });
  beforeEach(async () => {
    for (const org of [orgId, otherOrgId]) {
      await sql`DELETE FROM forecast_scenarios WHERE org_id = ${org}`;
      await sql`DELETE FROM forecast_segments WHERE org_id = ${org}`;
    }
    for (const org of [orgId, otherOrgId]) {
      await sql`INSERT INTO forecast_segments (org_id, key, display_name) VALUES (${org}, 'na', 'North America'), (${org}, 'emea', 'EMEA')`;
    }
    await sql`INSERT INTO forecast_scenarios (id, org_id, name) VALUES (${scenarioA}, ${orgId}, 'A'), (${scenarioB}, ${orgId}, 'B'), (${otherScenario}, ${otherOrgId}, 'Other')`;
    for (const sc of [scenarioA, scenarioB, otherScenario]) {
      await seedMarketRows(sc, "emea");
      await seedMarketRows(sc, "na");
    }
    withTenantMock.mockResolvedValue({ orgId, userId, hubId: "test-hub-627", role: "admin" as const, ownerHubspotId: null });
  });

  it("deletes the market and its dependent rows in both scenarios of the org", async () => {
    const res = await call("emea");
    expect(res.status).toBe(200);
    const remaining = await sql`SELECT key FROM forecast_segments WHERE org_id = ${orgId}`;
    expect(remaining.map((r) => r.key)).toEqual(["na"]);
    expect(await countRows([scenarioA, scenarioB], "emea")).toEqual({ assumptions: 0, targets: 0, staffing: 0 });
    expect(await countRows([scenarioA, scenarioB], "na")).toEqual({ assumptions: 2, targets: 2, staffing: 2 });
  });

  it("leaves another organization's market and rows untouched", async () => {
    await call("emea");
    const other = await sql`SELECT key FROM forecast_segments WHERE org_id = ${otherOrgId} ORDER BY key`;
    expect(other.map((r) => r.key)).toEqual(["emea", "na"]);
    expect(await countRows([otherScenario], "emea")).toEqual({ assumptions: 1, targets: 1, staffing: 1 });
  });

  it("answers 409 with a sentence and changes nothing when it is the last market", async () => {
    await sql`DELETE FROM forecast_segments WHERE org_id = ${orgId} AND key = 'na'`;
    const res = await call("emea");
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/last remaining market/);
    const remaining = await sql`SELECT key FROM forecast_segments WHERE org_id = ${orgId}`;
    expect(remaining).toHaveLength(1);
    expect(await countRows([scenarioA, scenarioB], "emea")).toEqual({ assumptions: 2, targets: 2, staffing: 2 });
  });

  it("answers 403 to a viewer and deletes nothing", async () => {
    withTenantMock.mockResolvedValue({ orgId, userId, hubId: "test-hub-627", role: "viewer" as const, ownerHubspotId: null });
    const res = await call("emea");
    expect(res.status).toBe(403);
    const remaining = await sql`SELECT key FROM forecast_segments WHERE org_id = ${orgId}`;
    expect(remaining).toHaveLength(2);
  });

  it("answers 404 for an unknown market key", async () => {
    const res = await call("apac");
    expect(res.status).toBe(404);
    const remaining = await sql`SELECT key FROM forecast_segments WHERE org_id = ${orgId}`;
    expect(remaining).toHaveLength(2);
  });
});
