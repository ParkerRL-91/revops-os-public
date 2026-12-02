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
const orgId = "00000000-0000-4000-8000-000000000637";
const userId = "00000000-0000-4000-8000-000000000638";

async function cleanup() {
  await sql`DELETE FROM forecast_roles WHERE org_id = ${orgId}`;
  await sql`DELETE FROM forecast_segments WHERE org_id = ${orgId}`;
  await sql`DELETE FROM users WHERE org_id = ${orgId}`;
  await sql`DELETE FROM organizations WHERE id = ${orgId}`;
}

const req = (method: string, body: unknown, raw = false) =>
  new Request("http://localhost/api/forecast/test", {
    method,
    headers: { "Content-Type": "application/json" },
    body: raw ? (body as string) : JSON.stringify(body),
  });

describe("PUT keeps stored fields the request omits (real Postgres)", () => {
  beforeAll(async () => {
    await import("./route");
    await import("../segments/route");
    await cleanup();
    await sql`
      INSERT INTO organizations (id, name, hub_id, access_token_encrypted, refresh_token_encrypted, token_expires_at)
      VALUES (${orgId}, 'Roles Preserve Test Org', 'test-hub-637', 'enc', 'enc', now() + interval '1 hour')`;
    await sql`INSERT INTO users (id, org_id, email, role) VALUES (${userId}, ${orgId}, 'roles-test@example.com', 'admin')`;
  });
  afterAll(async () => {
    await cleanup();
    await sql.end();
  });
  beforeEach(async () => {
    await sql`DELETE FROM forecast_roles WHERE org_id = ${orgId}`;
    await sql`DELETE FROM forecast_segments WHERE org_id = ${orgId}`;
    await sql`
      INSERT INTO forecast_roles (org_id, key, display_name, role_type, sort_order, ramp_schedule, monthly_cost)
      VALUES (${orgId}, 'ae', 'Account Executive', 'support', 4, ${sql.json([0, 0.5, 1])}, 5000),
             (${orgId}, 'csm', 'CSM', 'seller', 5, NULL, NULL)`;
    await sql`
      INSERT INTO forecast_segments (org_id, key, display_name, color, sort_order)
      VALUES (${orgId}, 'na', 'North America', '#112233', 7), (${orgId}, 'emea', 'EMEA', '#445566', 8)`;
    withTenantMock.mockResolvedValue({ orgId, userId, hubId: "test-hub-637", role: "admin" as const, ownerHubspotId: null });
  });

  const storedRole = async (key: string) => (await sql`SELECT * FROM forecast_roles WHERE org_id = ${orgId} AND key = ${key}`)[0];
  const storedSegment = async (key: string) => (await sql`SELECT * FROM forecast_segments WHERE org_id = ${orgId} AND key = ${key}`)[0];

  it("roles: a PUT with only key and displayName keeps ramp, cost, type and sort order", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(req("PUT", { roles: [{ key: "ae", displayName: "AE Renamed" }] }));
    expect(res.status).toBe(200);
    const row = await storedRole("ae");
    expect(row.display_name).toBe("AE Renamed");
    expect(row.ramp_schedule).toEqual([0, 0.5, 1]);
    expect(row.monthly_cost).toBe(5000);
    expect(row.role_type).toBe("support");
    expect(row.sort_order).toBe(4);
  });

  it("roles: an explicit null clears rampSchedule and monthlyCost", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(req("PUT", { roles: [{ key: "ae", displayName: "AE", rampSchedule: null, monthlyCost: null }] }));
    expect(res.status).toBe(200);
    const row = await storedRole("ae");
    expect(row.ramp_schedule).toBeNull();
    expect(row.monthly_cost).toBeNull();
  });

  it("roles: a key that is not sent is still removed", async () => {
    const { PUT } = await import("./route");
    await PUT(req("PUT", { roles: [{ key: "ae", displayName: "AE" }] }));
    expect(await storedRole("csm")).toBeUndefined();
  });

  it("roles: a malformed JSON body answers 400", async () => {
    const { PUT, POST } = await import("./route");
    expect((await PUT(req("PUT", "{not json", true))).status).toBe(400);
    expect((await POST(req("POST", "", true))).status).toBe(400);
  });

  it("segments: a PUT with only key and displayName keeps color and sort order", async () => {
    const { PUT } = await import("../segments/route");
    const res = await PUT(req("PUT", { segments: [{ key: "na", displayName: "NA Renamed" }] }));
    expect(res.status).toBe(200);
    const row = await storedSegment("na");
    expect(row.display_name).toBe("NA Renamed");
    expect(row.color).toBe("#112233");
    expect(row.sort_order).toBe(7);
  });

  it("segments: a key that is not sent is still removed", async () => {
    const { PUT } = await import("../segments/route");
    await PUT(req("PUT", { segments: [{ key: "na", displayName: "NA" }] }));
    expect(await storedSegment("emea")).toBeUndefined();
  });

  it("segments: a malformed JSON body answers 400", async () => {
    const { PUT, POST } = await import("../segments/route");
    expect((await PUT(req("PUT", "{not json", true))).status).toBe(400);
    expect((await POST(req("POST", "", true))).status).toBe(400);
  });
});
