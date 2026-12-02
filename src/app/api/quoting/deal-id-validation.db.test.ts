// @vitest-environment node
/**
 * A caller-supplied dealId reaches HubSpot object paths, and the HubSpot client builds
 * its URL with `new URL()`, which resolves `..` segments. Every quoting route that takes a dealId
 * must reject a malformed one with 400 before it creates a HubSpot client or reads the database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";
import { body, call, fakeHubspot, lines, world } from "@/lib/quoting/deep/route-harness";

const BAD_IDS = ["123/../../x", "12 3", "", "1;2", "8001?archived=true", "8001%2F..", "../owners"];

type Probe = { rel: string; method: string; send: (dealId: string) => { params?: Record<string, string>; body?: unknown } };
const PROBES: Probe[] = [
  { rel: "evaluate/[dealId]", method: "GET", send: (dealId) => ({ params: { dealId } }) },
  { rel: "pricing/preview/[dealId]", method: "GET", send: (dealId) => ({ params: { dealId } }) },
  { rel: "pricing/reprice/[dealId]", method: "POST", send: (dealId) => ({ params: { dealId } }) },
  { rel: "context/[dealId]", method: "GET", send: (dealId) => ({ params: { dealId } }) },
  { rel: "quotes", method: "POST", send: (dealId) => ({ body: { dealId, name: "Probe" } }) },
  {
    rel: "pricing/overrides",
    method: "POST",
    send: (dealId) => ({ body: { dealId, lineItemId: "8001-1", overridePrice: 50, currency: "USD", reason: "probe" } }),
  },
];

describe.skipIf(!hasTestDb)("quoting routes reject a malformed dealId", () => {
  let t: TestDatabase;
  let orgA: string;
  let adminA: string;

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_dealid");
    await bindAppDb(t.url);
    orgA = await seedOrg(t.sql, { name: "DealId A" });
    adminA = await seedUser(t.sql, orgA, { role: "admin" });
    await t.sql`UPDATE organizations SET org_config = ${t.sql.json({ modules: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: true } })} WHERE id = ${orgA}`;
    world.deals = { "8001": { owner: "hs-1", name: "Numeric deal", currency: "USD", lines: lines("8001", [["Seat-A", 100, 2]]) } };
  });

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(() => {
    vi.mocked(withTenant).mockResolvedValue({ orgId: orgA, userId: adminA, hubId: "hub", role: "admin", ownerHubspotId: null });
    vi.mocked(getHubSpotClient).mockReset();
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);
  });

  for (const probe of PROBES) {
    for (const bad of BAD_IDS) {
      it(`${probe.method} ${probe.rel} answers 400 for ${JSON.stringify(bad)} without touching HubSpot`, async () => {
        const res = await call(probe.rel, probe.method, probe.send(bad));
        const json = await body(res);
        expect(res.status, JSON.stringify(json)).toBe(400);
        expect(json.error).toBeTruthy();
        expect(getHubSpotClient).not.toHaveBeenCalled();
      });
    }
  }

  it("still serves a numeric dealId on the read routes", async () => {
    const evaluated = await body(await call("evaluate/[dealId]", "GET", { params: { dealId: "8001" } }), 200);
    expect(Array.isArray(evaluated.sections)).toBe(true);
    const preview = await call("pricing/preview/[dealId]", "GET", { params: { dealId: "8001" } });
    expect(preview.status).toBe(200);
    expect(getHubSpotClient).toHaveBeenCalled();
  });

  it("still creates a quote on a numeric dealId", async () => {
    const created = await body(await call("quotes", "POST", { body: { dealId: " 8001 ", name: "Numeric" } }), 201);
    expect(created.quote.dealId).toBe("8001");
  });
});
