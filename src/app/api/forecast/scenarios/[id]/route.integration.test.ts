import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import postgres from "postgres";

/**
 * Integration test against a real Postgres connection.
 *
 * Covers two scenario-planner bugs:
 *  - Archiving a scenario via PUT { status: "archived" } must honor
 *    the baseline invariant exactly as DELETE does — clear isBaseline
 *    on the archived row and reassign it to the oldest remaining non-archived
 *    scenario. Before the fix, PUT set status without touching isBaseline,
 *    leaving an archived scenario flagged baseline and the org with no active
 *    baseline.
 *  - The per-scenario contractedNrr override (column, read
 *    by the orchestrator) had no write path — the PUT dropped it silently.
 *
 * Uses a real DB (like route.integration.test.ts siblings) because the fix is
 * about generated UPDATE/SELECT round-trips and cross-row baseline reassignment
 * that a client.unsafe mock would not exercise.
 */

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://revops:revops_dev_password@localhost:5433/revops";

process.env.DATABASE_URL = DATABASE_URL;

const withTenantMock = vi.fn();
vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: withTenantMock }));

const logAuditEventMock = vi.fn();
vi.mock("@/lib/audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/audit")>("@/lib/audit");
  return { ...actual, logAuditEvent: logAuditEventMock };
});

const sql = postgres(DATABASE_URL, { max: 1 });

const orgId = "00000000-0000-4000-8000-000000000004";
const userId = "00000000-0000-4000-8000-000000000005";
const S1 = "00000000-0000-4000-8000-0000000000a1"; // oldest, baseline
const S2 = "00000000-0000-4000-8000-0000000000a2"; // newer, active

async function seedOrg() {
  await sql`
    INSERT INTO organizations (id, name, hub_id, access_token_encrypted, refresh_token_encrypted, token_expires_at)
    VALUES (${orgId}, 'Scenario Integration Test Org', 'test-hub-scn', 'enc', 'enc', now() + interval '1 hour')
    ON CONFLICT (id) DO NOTHING`;
  await sql`
    INSERT INTO users (id, org_id, email, role)
    VALUES (${userId}, ${orgId}, 'scn-test@example.com', 'admin')
    ON CONFLICT (id) DO NOTHING`;
}

async function seedScenarios() {
  await sql`DELETE FROM forecast_scenarios WHERE org_id = ${orgId}`;
  await sql`
    INSERT INTO forecast_scenarios (id, org_id, name, status, is_baseline, created_by, created_at, updated_at)
    VALUES (${S1}, ${orgId}, 'S1 Baseline', 'active', true, ${userId}, now() - interval '2 days', now()),
           (${S2}, ${orgId}, 'S2 Active',   'active', false, ${userId}, now() - interval '1 day', now())`;
}

async function cleanup() {
  await sql`DELETE FROM forecast_scenarios WHERE org_id = ${orgId}`;
  await sql`DELETE FROM users WHERE org_id = ${orgId}`;
  await sql`DELETE FROM organizations WHERE id = ${orgId}`;
}

function req(method: string, body?: unknown) {
  return new Request("http://localhost/api/forecast/scenarios/x", {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }) as unknown as import("next/server").NextRequest;
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("PUT /api/forecast/scenarios/:id (real Postgres)", () => {
  beforeAll(async () => {
    await cleanup();
    await seedOrg();
  });
  afterAll(async () => {
    await cleanup();
    await sql.end();
  });
  beforeEach(async () => {
    withTenantMock.mockReset();
    withTenantMock.mockResolvedValue({ orgId, userId, hubId: "test-hub-scn", role: "admin" as const, ownerHubspotId: null });
    logAuditEventMock.mockReset();
    await seedScenarios();
  });

  // ── Archive via PUT ──────────────────────────────────────────────────
  it("archiving the baseline via PUT clears its isBaseline and reassigns to the oldest active", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(req("PUT", { status: "archived" }), ctx(S1));
    const updated = (await res.json()).scenario;

    expect(updated.status).toBe("archived");
    expect(updated.isBaseline).toBe(false); // archived can never be baseline

    const rows = await sql`SELECT id, status, is_baseline FROM forecast_scenarios WHERE org_id = ${orgId}`;
    const s1 = rows.find((r) => r.id === S1);
    const s2 = rows.find((r) => r.id === S2);
    expect(s1?.is_baseline).toBe(false);
    expect(s2?.is_baseline).toBe(true); // reassigned to the only remaining active
    // Invariant: exactly one baseline among non-archived, none among archived.
    expect(rows.filter((r) => r.status !== "archived" && r.is_baseline)).toHaveLength(1);
    expect(rows.filter((r) => r.status === "archived" && r.is_baseline)).toHaveLength(0);
  });

  it("a contradictory PUT { status: archived, isBaseline: true } lets archived win (isBaseline false)", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(req("PUT", { status: "archived", isBaseline: true }), ctx(S2));
    const updated = (await res.json()).scenario;
    expect(updated.status).toBe("archived");
    expect(updated.isBaseline).toBe(false);
    // S1 was baseline and is untouched (S2 wasn't baseline, so no reassignment needed).
    const [s1] = await sql`SELECT is_baseline FROM forecast_scenarios WHERE id = ${S1}`;
    expect(s1.is_baseline).toBe(true);
  });

  // ── contractedNrr write path ──────────────────────────────────────────────────
  it("persists a per-scenario contractedNrr override (round-trip)", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(req("PUT", { contractedNrr: 1.5 }), ctx(S1));
    expect((await res.json()).scenario.contractedNrr).toBe(1.5);
    const [row] = await sql`SELECT contracted_nrr FROM forecast_scenarios WHERE id = ${S1}`;
    expect(Number(row.contracted_nrr)).toBe(1.5);
  });

  it("clears the override when contractedNrr is null", async () => {
    const { PUT } = await import("./route");
    await PUT(req("PUT", { contractedNrr: 1.2 }), ctx(S1));
    const res = await PUT(req("PUT", { contractedNrr: null }), ctx(S1));
    expect((await res.json()).scenario.contractedNrr).toBeNull();
  });

  it("rejects an out-of-range contractedNrr (>5) with 400 and does not write it", async () => {
    const { PUT } = await import("./route");
    const res = await PUT(req("PUT", { contractedNrr: 9 }), ctx(S1));
    expect(res.status).toBe(400);
    const [row] = await sql`SELECT contracted_nrr FROM forecast_scenarios WHERE id = ${S1}`;
    expect(row.contracted_nrr).toBeNull();
  });
});
