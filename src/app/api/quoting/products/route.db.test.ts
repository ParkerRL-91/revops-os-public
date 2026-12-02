// @vitest-environment node
/**
 * POST /api/quoting/products against Postgres, with HubSpot faked. Covers the admin and
 * module gates, validation before any HubSpot call, the SKU check, the e-commerce scope (recorded
 * grant and HubSpot's own 403) answered as reconnect-required, the crm_objects upsert, the audit
 * row and org isolation.
 *
 * Opt-in:
 *   TEST_DATABASE_URL=... npx vitest run src/app/api/quoting/products
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";
import { HubSpotApiError } from "@/lib/hubspot/client";

type Product = { id: string; properties: Record<string, string | null> };
const library: Product[] = [];
const hs = { createError: null as Error | null, defined: ["name", "price", "hs_sku", "hs_price_eur", "hs_price_usd"] };

function fakeHubspot() {
  return {
    getProperties: vi.fn(async () => ({ results: hs.defined.map((name) => ({ name })) })),
    getObjects: vi.fn(async () => ({ results: library.map((p) => ({ ...p })) })),
    batchReadObjects: vi.fn(async () => []),
    createObject: vi.fn(async (type: string, properties: Record<string, string>) => {
      expect(type).toBe("products");
      if (hs.createError) throw hs.createError;
      const created = { id: String(9000 + library.length), properties: { ...properties, hs_object_id: String(9000 + library.length) } };
      library.push(created);
      return { ...created, createdAt: "2026-12-02T10:00:00Z", updatedAt: "2026-12-02T10:00:00Z", archived: false };
    }),
  };
}

describe.skipIf(!hasTestDb)("POST /api/quoting/products (Postgres)", () => {
  let t: TestDatabase;
  let orgA: string;
  let orgB: string;
  let orgOff: string;
  const u: Record<string, string> = {};
  let fake: ReturnType<typeof fakeHubspot>;
  const tenantMock = vi.mocked(withTenant);
  const as = (role: TenantContext["role"], orgId: string) =>
    tenantMock.mockResolvedValue({ orgId, userId: u[`${role}:${orgId}`], hubId: "hub", role, ownerHubspotId: null });

  async function post(body: unknown) {
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/quoting/products", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  }

  const synced = async (orgId: string) =>
    t.sql<{ hubspot_id: string; properties: Record<string, string> }[]>`
      SELECT hubspot_id, properties FROM crm_objects WHERE org_id = ${orgId} AND object_type = 'products' ORDER BY hubspot_id`;
  const audits = async (orgId: string) =>
    t.sql<{ entity_id: string; changes: Record<string, { after: unknown }> }[]>`
      SELECT entity_id, changes FROM audit_log WHERE org_id = ${orgId} AND action = 'quoting.product.create'`;
  const setScopes = (orgId: string, scopes: string[] | null) => t.sql`UPDATE organizations SET hubspot_granted_scopes = ${scopes} WHERE id = ${orgId}`;

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_products");
    await bindAppDb(t.url);
    orgA = await seedOrg(t.sql, { name: "Org A" });
    orgB = await seedOrg(t.sql, { name: "Org B" });
    orgOff = await seedOrg(t.sql, { name: "Org Off" });
    for (const org of [orgA, orgB, orgOff]) {
      for (const role of ["viewer", "manager", "admin"] as const) u[`${role}:${org}`] = await seedUser(t.sql, org, { role });
      const quoting = org !== orgOff;
      await t.sql`UPDATE organizations SET org_config = ${t.sql.json({ modules: { enabled: { revops: true, gtm: false, quoting }, quotingPricing: true } })} WHERE id = ${org}`;
    }
  }, 120_000);

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(async () => {
    library.length = 0;
    library.push({ id: "1", properties: { name: "Platform Fee", hs_sku: "PLT", price: "40000", hs_price_eur: "52000" } });
    hs.createError = null;
    hs.defined = ["name", "price", "hs_sku", "hs_price_eur", "hs_price_usd"];
    fake = fakeHubspot();
    vi.mocked(getHubSpotClient).mockImplementation(async () => fake as never);
    await t.sql`DELETE FROM crm_objects`;
    await t.sql`DELETE FROM audit_log`;
    await setScopes(orgA, ["crm.objects.products.read", "e-commerce"]);
  });

  it("creates the product in HubSpot, answers 201 with the catalog entry, stores it in crm_objects and audits it", async () => {
    as("admin", orgA);
    const res = await post({ name: " Users ", sku: "USR", unitPrice: "999.5", currency: "eur", billingFrequency: "Annually", termMonths: 12, description: "Per seat" });
    expect(res.status).toBe(201);
    expect(res.body.product).toEqual({
      id: "9001",
      name: "Users",
      sku: "USR",
      listPrice: 999.5,
      recurringBillingFrequency: "annually",
      billingPeriod: "P12M",
      unavailableReason: null,
    });
    expect(res.body.priceProperty).toBe("hs_price_eur");
    expect(res.body).toMatchObject({ skuChecked: true, synced: true });
    expect(fake.createObject).toHaveBeenCalledWith("products", {
      name: "Users",
      hs_price_eur: "999.50",
      hs_sku: "USR",
      description: "Per seat",
      recurringbillingfrequency: "annually",
      hs_recurring_billing_period: "P12M",
    });

    const rows = await synced(orgA);
    expect(rows.map((r) => r.hubspot_id)).toEqual(["9001"]);
    expect(rows[0].properties).toMatchObject({ name: "Users", hs_price_eur: "999.50", hs_sku: "USR" });
    expect(await synced(orgB)).toEqual([]);

    const audit = await audits(orgA);
    expect(audit).toHaveLength(1);
    expect(audit[0].entity_id).toBe("9001");
    expect(audit[0].changes.unitPrice.after).toBe(999.5);
    expect(audit[0].changes.currency.after).toBe("EUR");

    // The live catalog lists it on the next load.
    as("viewer", orgA);
    const { GET } = await import("./route");
    const listed = await (await GET(new Request("http://localhost/api/quoting/products?currency=EUR"))).json();
    expect(listed.products.map((p: { name: string }) => p.name)).toEqual(["Platform Fee", "Users"]);
  });

  it("writes the price to price where the portal has no per-currency property, and without a currency", async () => {
    as("admin", orgA);
    hs.defined = ["name", "price", "hs_sku"];
    expect((await post({ name: "Setup", unitPrice: 0, currency: "EUR" })).status).toBe(201);
    expect(fake.createObject).toHaveBeenLastCalledWith("products", { name: "Setup", price: "0.00" });
    const res = await post({ name: "Support", unitPrice: 10 });
    expect(res.status).toBe(201);
    expect(res.body.priceProperty).toBe("price");
    expect(fake.createObject).toHaveBeenLastCalledWith("products", { name: "Support", price: "10.00" });
  });

  it("refuses invalid input with a message per field before calling HubSpot", async () => {
    as("admin", orgA);
    const res = await post({ name: "", unitPrice: -1, billingFrequency: "daily" });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.fieldErrors).sort()).toEqual(["billingFrequency", "name", "unitPrice"]);
    expect(fake.createObject).not.toHaveBeenCalled();
    expect(await audits(orgA)).toHaveLength(0);
  });

  it("refuses a SKU another product already uses, ignoring case, and creates nothing", async () => {
    as("admin", orgA);
    const res = await post({ name: "Platform Fee 2", sku: "plt", unitPrice: 1 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("sku_taken");
    expect(res.body.existing).toEqual({ id: "1", name: "Platform Fee", sku: "PLT" });
    expect(fake.createObject).not.toHaveBeenCalled();
    expect(await synced(orgA)).toEqual([]);
  });

  it("answers reconnect-required, not 500, when the recorded grant lacks e-commerce", async () => {
    as("admin", orgA);
    await setScopes(orgA, ["crm.objects.products.read", "crm.objects.line_items.write"]);
    const res = await post({ name: "Users", unitPrice: 1 });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "hubspot_reconnect_required", reconnectRequired: true, missingScopes: ["e-commerce"] });
    expect(fake.createObject).not.toHaveBeenCalled();
  });

  it("maps HubSpot's MISSING_SCOPES 403 to reconnect-required when the grant was never recorded", async () => {
    as("admin", orgA);
    await setScopes(orgA, null);
    hs.createError = new HubSpotApiError(
      "HubSpot API error 403",
      403,
      JSON.stringify({ category: "MISSING_SCOPES", errors: [{ context: { requiredGranularScopes: ["e-commerce"] } }] })
    );
    const res = await post({ name: "Users", unitPrice: 1 });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "hubspot_reconnect_required", missingScopes: ["e-commerce"] });
    expect(JSON.stringify(res.body)).not.toContain("MISSING_SCOPES");
    expect(await synced(orgA)).toEqual([]);
  });

  it("answers fixed text for HubSpot validation and server errors, never HubSpot's body", async () => {
    as("admin", orgA);
    hs.createError = new HubSpotApiError("HubSpot API error 400: secret detail", 400, '{"message":"secret detail"}');
    const rejected = await post({ name: "Users", unitPrice: 1 });
    expect(rejected.status).toBe(422);
    expect(rejected.body.code).toBe("hubspot_rejected");
    hs.createError = new HubSpotApiError("HubSpot API error 500: secret detail", 500, "secret detail");
    const down = await post({ name: "Users", unitPrice: 1 });
    expect(down.status).toBe(502);
    expect(JSON.stringify([rejected.body, down.body])).not.toContain("secret detail");
  });

  it("is admin only and behind the Quoting module gate", async () => {
    for (const role of ["viewer", "manager"] as const) {
      as(role, orgA);
      expect((await post({ name: "Users", unitPrice: 1 })).status).toBe(403);
    }
    as("admin", orgOff);
    expect((await post({ name: "Users", unitPrice: 1 })).status).toBe(404);
    expect(fake.createObject).not.toHaveBeenCalled();
  });

  it("refuses a body that is not a JSON object", async () => {
    as("admin", orgA);
    const { POST } = await import("./route");
    const res = await POST(new Request("http://localhost/api/quoting/products", { method: "POST", body: "not json" }));
    expect(res.status).toBe(400);
  });
});
