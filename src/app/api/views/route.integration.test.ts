import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import postgres from "postgres";

/**
 * Integration test against a real Postgres connection.
 *
 * `/api/views` reads/writes through drizzle's query builder (db.query.*,
 * db.insert/update/delete), not `client.unsafe`, so a `client.unsafe` mock
 * (the pattern used by most route unit tests here) would not exercise the
 * real generated SQL or the `saved_views` table's actual constraints. This
 * follows the same real-DB pattern as
 * src/app/api/rev-rec/generate/route.integration.test.ts.
 *
 * Covers:
 *  - config round-trip: a saved view written then read back is unchanged
 *  - validation: a malformed filters/sort/visibility payload is rejected
 *    before it reaches the database
 *  - audit: every create/update/delete calls logAuditEvent with actor and
 *    before/after
 * Backward compatibility needs no test here: the table is purely additive and
 * no existing route reads `saved_views`.
 */

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://revops:revops_dev_password@localhost:5433/revops";

process.env.DATABASE_URL = DATABASE_URL;

const withTenantMock = vi.fn();
vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

const logAuditEventMock = vi.fn();
vi.mock("@/lib/audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/audit")>("@/lib/audit");
  return { ...actual, logAuditEvent: logAuditEventMock };
});

const sql = postgres(DATABASE_URL, { max: 1 });

const orgId = "00000000-0000-4000-8000-000000000002";
const userId = "00000000-0000-4000-8000-000000000003";

async function seedFixtures() {
  await sql`
    INSERT INTO organizations (
      id, name, hub_id, access_token_encrypted, refresh_token_encrypted, token_expires_at
    ) VALUES (
      ${orgId}, 'Views Integration Test Org', 'test-hub-views',
      'enc', 'enc', now() + interval '1 hour'
    )
    ON CONFLICT (id) DO NOTHING
  `;
  await sql`
    INSERT INTO users (id, org_id, email, role)
    VALUES (${userId}, ${orgId}, 'views-test@example.com', 'admin')
    ON CONFLICT (id) DO NOTHING
  `;
}

async function cleanupFixtures() {
  await sql`DELETE FROM saved_views WHERE org_id = ${orgId}`;
  await sql`DELETE FROM users WHERE org_id = ${orgId}`;
  await sql`DELETE FROM organizations WHERE id = ${orgId}`;
}

describe("/api/views (real Postgres round-trip)", () => {
  beforeAll(async () => {
    await cleanupFixtures();
    await seedFixtures();
  });

  afterAll(async () => {
    await cleanupFixtures();
    await sql.end();
  });

  beforeEach(() => {
    withTenantMock.mockReset();
    withTenantMock.mockResolvedValue({
      orgId,
      userId,
      hubId: "test-hub-views",
      role: "admin" as const,
      ownerHubspotId: null,
    });
    logAuditEventMock.mockReset();
  });

  function makeRequest(method: string, body?: unknown, url = "http://localhost/api/views") {
    return new Request(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  it("round-trips a saved view: created fields are unchanged on read-back", async () => {
    const { POST, GET } = await import("./route");

    const createRes = await POST(
      makeRequest("POST", {
        module: "pipeline",
        name: "My Enterprise View",
        filters: { match: "all", rules: [{ field: "amount", operator: "gte", value: 100000 }] },
        columns: ["dealname", "amount", "dealstage"],
        sort: { field: "amount", direction: "desc" },
        visibility: "org",
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()).view;
    expect(created.id).toBeTruthy();

    const listRes = await GET(makeRequest("GET", undefined, "http://localhost/api/views?module=pipeline"));
    const { views } = await listRes.json();
    const found = views.find((v: { id: string }) => v.id === created.id);

    expect(found).toBeDefined();
    expect(found.module).toBe("pipeline");
    expect(found.name).toBe("My Enterprise View");
    expect(found.filters).toEqual({ match: "all", rules: [{ field: "amount", operator: "gte", value: 100000 }] });
    expect(found.columns).toEqual(["dealname", "amount", "dealstage"]);
    expect(found.sort).toEqual({ field: "amount", direction: "desc" });
    expect(found.visibility).toBe("org");
  });

  it("creating a view with no optional fields writes the documented legacy-equivalent defaults", async () => {
    const { POST } = await import("./route");
    const res = await POST(makeRequest("POST", { module: "deals", name: "Bare View" }));
    expect(res.status).toBe(201);
    const { view } = await res.json();
    expect(view.filters).toEqual({ match: "all", rules: [] });
    expect(view.columns).toEqual([]);
    expect(view.sort).toBeNull();
    expect(view.visibility).toBe("private");
    expect(view.isDefault).toBe(false);
  });

  it("rejects an invalid filters shape before it reaches the database", async () => {
    const { POST } = await import("./route");
    const res = await POST(
      makeRequest("POST", { module: "pipeline", name: "Bad", filters: { match: "xor", rules: [] } })
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("FilterGroup");
  });

  it("rejects an invalid visibility value", async () => {
    const { POST } = await import("./route");
    const res = await POST(makeRequest("POST", { module: "pipeline", name: "Bad", visibility: "public" }));
    expect(res.status).toBe(400);
  });

  it("rejects an invalid sort shape", async () => {
    const { POST } = await import("./route");
    const res = await POST(makeRequest("POST", { module: "pipeline", name: "Bad", sort: { field: "amount" } }));
    expect(res.status).toBe(400);
  });

  it("audit-logs create, update, and delete with actor and before/after", async () => {
    const { POST, PUT, DELETE } = await import("./route");

    const createRes = await POST(makeRequest("POST", { module: "forecast", name: "Audited View" }));
    const created = (await createRes.json()).view;

    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId,
        userId,
        action: "view.create",
        entityType: "saved_view",
        entityId: created.id,
        changes: { view: { before: null, after: expect.objectContaining({ name: "Audited View" }) } },
      })
    );

    logAuditEventMock.mockClear();
    await PUT(makeRequest("PUT", { id: created.id, name: "Renamed View" }));
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "view.update",
        entityId: created.id,
        changes: expect.objectContaining({
          view: expect.objectContaining({
            before: expect.objectContaining({ name: "Audited View" }),
            after: expect.objectContaining({ name: "Renamed View" }),
          }),
        }),
      })
    );

    logAuditEventMock.mockClear();
    await DELETE(makeRequest("DELETE", undefined, `http://localhost/api/views?id=${created.id}`));
    expect(logAuditEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "view.delete", entityId: created.id })
    );
  });

  it("at most one default view per (org, module, creator): creating a second default clears the first", async () => {
    const { POST } = await import("./route");

    const first = await POST(makeRequest("POST", { module: "quota", name: "Default 1", isDefault: true }));
    const firstView = (await first.json()).view;

    const second = await POST(makeRequest("POST", { module: "quota", name: "Default 2", isDefault: true }));
    const secondView = (await second.json()).view;

    const rows = await sql`SELECT id, is_default FROM saved_views WHERE org_id = ${orgId} AND module = 'quota'`;
    const firstRow = rows.find((r) => r.id === firstView.id);
    const secondRow = rows.find((r) => r.id === secondView.id);

    expect(firstRow?.is_default).toBe(false);
    expect(secondRow?.is_default).toBe(true);
  });

  it("only the creator can update or delete their view", async () => {
    const { POST, PUT, DELETE } = await import("./route");

    const created = (await (await POST(makeRequest("POST", { module: "pipeline", name: "Owned" }))).json()).view;

    withTenantMock.mockResolvedValue({
      orgId,
      userId: "00000000-0000-4000-8000-000000000099",
      hubId: "test-hub-views",
      role: "admin" as const,
      ownerHubspotId: null,
    });

    const updateRes = await PUT(makeRequest("PUT", { id: created.id, name: "Hijacked" }));
    expect(updateRes.status).toBe(404);

    const deleteRes = await DELETE(makeRequest("DELETE", undefined, `http://localhost/api/views?id=${created.id}`));
    expect(deleteRes.status).toBe(404);
  });
});
