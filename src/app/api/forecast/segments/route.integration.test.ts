import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import postgres from "postgres";

// The guided scenario setup adds markets without limit, so neither the create nor the
// bulk-replace route may refuse an eleventh market. Real Postgres, like the scenario route tests.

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
const orgId = "00000000-0000-4000-8000-000000000621";
const userId = "00000000-0000-4000-8000-000000000622";

async function cleanup() {
  await sql`DELETE FROM forecast_segments WHERE org_id = ${orgId}`;
  await sql`DELETE FROM users WHERE org_id = ${orgId}`;
  await sql`DELETE FROM organizations WHERE id = ${orgId}`;
}

const req = (method: string, body: unknown) =>
  new Request("http://localhost/api/forecast/segments", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

describe("forecast segments routes accept more than 10 markets (real Postgres)", () => {
  beforeAll(async () => {
    await import("./route");
    await cleanup();
    await sql`
      INSERT INTO organizations (id, name, hub_id, access_token_encrypted, refresh_token_encrypted, token_expires_at)
      VALUES (${orgId}, 'Segments Limit Test Org', 'test-hub-seg', 'enc', 'enc', now() + interval '1 hour')`;
    await sql`INSERT INTO users (id, org_id, email, role) VALUES (${userId}, ${orgId}, 'seg-test@example.com', 'admin')`;
  });
  afterAll(async () => {
    await cleanup();
    await sql.end();
  });
  beforeEach(async () => {
    await sql`DELETE FROM forecast_segments WHERE org_id = ${orgId}`;
    withTenantMock.mockResolvedValue({ orgId, userId, hubId: "test-hub-seg", role: "admin" as const, ownerHubspotId: null });
  });

  it("creates an eleventh and twelfth market through POST", async () => {
    const { POST } = await import("./route");
    for (let i = 1; i <= 12; i++) {
      const res = await POST(req("POST", { key: `m${i}`, displayName: `Market ${i}` }));
      expect(res.status).toBe(200);
    }
    const [{ count }] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM forecast_segments WHERE org_id = ${orgId}`;
    expect(count).toBe(12);
  });

  it("replaces the list with 15 markets through PUT, keeping each key", async () => {
    const { PUT } = await import("./route");
    const segments = Array.from({ length: 15 }, (_, i) => ({ key: `m${i + 1}`, displayName: `Renamed ${i + 1}`, color: "#123456", sortOrder: i }));
    const res = await PUT(req("PUT", { segments }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { segments: Array<{ key: string; displayName: string }> };
    expect(body.segments).toHaveLength(15);
    expect(body.segments[14]).toMatchObject({ key: "m15", displayName: "Renamed 15" });
  });
});
