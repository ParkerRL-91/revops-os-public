import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import postgres from "postgres";

/**
 * Integration test against a real Postgres connection.
 *
 * The unit test in route.test.ts mocks `client.unsafe` entirely, which is
 * why the missing ON CONFLICT unique index (idx_rev_rec_org_deal_li) went
 * undetected — the mock never exercised the actual SQL Postgres has to plan.
 * This test runs the real upsertSchedule() SQL against a live database so a
 * regression in the ON CONFLICT target (or the index it relies on) fails
 * here instead of only in production.
 */

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://revops:revops_dev_password@localhost:5433/revops";

process.env.DATABASE_URL = DATABASE_URL;

const withTenantMock = vi.fn();
vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: withTenantMock,
}));

const sql = postgres(DATABASE_URL, { max: 1 });

const orgId = "00000000-0000-4000-8000-000000000001";
const dealId = "test-deal-9001";
const lineItemId = "test-li-9001";

async function seedFixtures() {
  await sql`
    INSERT INTO organizations (
      id, name, hub_id, access_token_encrypted, refresh_token_encrypted,
      token_expires_at
    ) VALUES (
      ${orgId}, 'Integration Test Org', 'test-hub-rev-rec-generate',
      'enc', 'enc', now() + interval '1 hour'
    )
    ON CONFLICT (id) DO NOTHING
  `;

  await sql`
    INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties)
    VALUES (
      ${orgId}, 'deals', ${dealId},
      ${sql.json({
        dealname: "Integration Test Deal",
        amount: "12000",
        hs_closed_amount_in_home_currency: "12000",
        closedate: "2026-01-15",
        hubspot_owner_id: "owner-1",
        hs_is_closed_won: "true",
        dealstage: "closedwon",
        hs_deal_stage_probability: "1.0",
        deal_currency_code: "USD",
      })}
    )
    ON CONFLICT (org_id, object_type, hubspot_id) DO UPDATE SET properties = EXCLUDED.properties
  `;

  await sql`
    INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties)
    VALUES (
      ${orgId}, 'line_items', ${lineItemId},
      ${sql.json({
        name: "Integration Test Line Item",
        amount: "12000",
        hs_recurring_billing_period: "P12M",
      })}
    )
    ON CONFLICT (org_id, object_type, hubspot_id) DO UPDATE SET properties = EXCLUDED.properties
  `;

  await sql`
    INSERT INTO crm_associations (org_id, from_object_type, from_object_id, to_object_type, to_object_id)
    VALUES (${orgId}, 'deals', ${dealId}, 'line_items', ${lineItemId})
    ON CONFLICT (org_id, from_object_type, from_object_id, to_object_type, to_object_id) DO NOTHING
  `;
}

async function cleanupFixtures() {
  await sql`DELETE FROM rev_rec_schedules WHERE org_id = ${orgId}`;
  await sql`DELETE FROM crm_associations WHERE org_id = ${orgId}`;
  await sql`DELETE FROM crm_objects WHERE org_id = ${orgId}`;
  await sql`DELETE FROM organizations WHERE id = ${orgId}`;
}

describe("POST /api/rev-rec/generate (real Postgres upsert)", () => {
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
      userId: "test-user",
      hubId: "test-hub-rev-rec-generate",
      role: "admin" as const,
      ownerHubspotId: null,
    });
  });

  function makeRequest() {
    return new Request("http://localhost/api/rev-rec/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "closed" }),
    });
  }

  it("inserts a schedule on first run and upserts (not errors) on the second run", async () => {
    const { POST } = await import("./route");

    const firstRes = await POST(makeRequest());
    const firstBody = await firstRes.json();
    expect(firstRes.status).toBe(200);
    expect(firstBody.generated).toBeGreaterThanOrEqual(1);

    const afterFirst = await sql`
      SELECT id, total_amount FROM rev_rec_schedules
      WHERE org_id = ${orgId} AND deal_hubspot_id = ${dealId} AND line_item_hubspot_id = ${lineItemId}
    `;
    expect(afterFirst).toHaveLength(1);
    const firstRowId = afterFirst[0].id;

    // The actual bug: re-running previously hit
    // "no unique or exclusion constraint matching the ON CONFLICT specification"
    // because idx_rev_rec_org_deal_li didn't exist. This must now succeed and
    // update the same row rather than erroring or duplicating it.
    const secondRes = await POST(makeRequest());
    expect(secondRes.status).toBe(200);
    const secondBody = await secondRes.json();
    expect(secondBody.error).toBeUndefined();

    const afterSecond = await sql`
      SELECT id, total_amount FROM rev_rec_schedules
      WHERE org_id = ${orgId} AND deal_hubspot_id = ${dealId} AND line_item_hubspot_id = ${lineItemId}
    `;
    expect(afterSecond).toHaveLength(1);
    expect(afterSecond[0].id).toBe(firstRowId);
    expect(Number(afterSecond[0].total_amount)).toBe(Number(afterFirst[0].total_amount));
  }, 15000); // two full POST round-trips (each now also querying rev_rec_period_locks) plus 4 direct SQL reads against a real DB under full-suite parallel load can exceed the 5s default.

  it("upserts a deal-level schedule (null line_item_hubspot_id) without erroring on re-run", async () => {
    const noLineItemDealId = "test-deal-9002";
    await sql`
      INSERT INTO crm_objects (org_id, object_type, hubspot_id, properties)
      VALUES (
        ${orgId}, 'deals', ${noLineItemDealId},
        ${sql.json({
          dealname: "Deal With No Line Items",
          amount: "5000",
          hs_closed_amount_in_home_currency: "5000",
          closedate: "2026-01-15",
          hubspot_owner_id: "owner-1",
          hs_is_closed_won: "true",
          dealstage: "closedwon",
          hs_deal_stage_probability: "1.0",
          deal_currency_code: "USD",
        })}
      )
      ON CONFLICT (org_id, object_type, hubspot_id) DO UPDATE SET properties = EXCLUDED.properties
    `;

    const { POST } = await import("./route");

    const firstRes = await POST(makeRequest());
    expect(firstRes.status).toBe(200);

    const secondRes = await POST(makeRequest());
    expect(secondRes.status).toBe(200);
    const secondBody = await secondRes.json();
    expect(secondBody.error).toBeUndefined();

    const rows = await sql`
      SELECT id FROM rev_rec_schedules
      WHERE org_id = ${orgId} AND deal_hubspot_id = ${noLineItemDealId} AND line_item_hubspot_id IS NULL
    `;
    expect(rows).toHaveLength(1);

    await sql`DELETE FROM rev_rec_schedules WHERE org_id = ${orgId} AND deal_hubspot_id = ${noLineItemDealId}`;
    await sql`DELETE FROM crm_objects WHERE org_id = ${orgId} AND hubspot_id = ${noLineItemDealId}`;
  });
});
