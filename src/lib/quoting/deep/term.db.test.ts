// @vitest-environment node
/**
 * Contract terms through the real /api/quoting routes on a fresh Postgres, with HubSpot faked
 * by route-harness.ts (writes applied; the fake derives amount, hs_tcv and hs_acv as HubSpot does,
 * independently of term.ts). Covers: loading a P36M line as one term line, splitting it into a ramp
 * (1 to N), merging it back (N to 1) with no value lost or duplicated, the read-back of the billing
 * period, and the post-push reconciliation with HubSpot's own figures, including a deliberate mismatch.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";
import type { TenantContext } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({ withTenant: vi.fn() }));
vi.mock("@/lib/hubspot/batch-update", () => ({ getHubSpotClient: vi.fn() }));
import { withTenant } from "@/lib/auth/with-tenant";
import { getHubSpotClient } from "@/lib/hubspot/batch-update";
import type { StagedLine } from "../staged-lines";
import { expandByYear } from "../term-lines";
import { hubspotTermFiguresOf } from "./support";
import { body, call, fakeHubspot, world, type FakeLine, type Json } from "./route-harness";

type Who = "rep" | "admin";
const ROLE: Record<Who, TenantContext["role"]> = { rep: "viewer", admin: "admin" };
const OWNER = "hs-7";
const MS = 60_000;

describe.skipIf(!hasTestDb)("contract terms on the push path", () => {
  let t: TestDatabase;
  let org: string;
  const u = {} as Record<Who, string>;
  const as = (who: Who) => vi.mocked(withTenant).mockResolvedValue({ orgId: org, userId: u[who], hubId: "hub", role: ROLE[who], ownerHubspotId: who === "rep" ? OWNER : null });
  const ok = async (res: Response, status = 200) => body(res, status);
  let seq = 0;
  const newKey = () => `t${++seq}`;

  async function newQuote(dealId: string): Promise<string> {
    as("rep");
    return (await ok(await call("quotes", "POST", { body: { dealId, name: `Q ${dealId}` } }), 201)).quote.id as string;
  }
  async function live(quoteId: string): Promise<StagedLine[]> {
    as("rep");
    return (await ok(await call("quotes/[quoteId]/lines", "GET", { params: { quoteId } }))).lines;
  }
  async function stage(quoteId: string, lines: StagedLine[]) {
    as("rep");
    await ok(await call("quotes/[quoteId]/lines", "PUT", { params: { quoteId }, body: { lines } }));
  }
  async function push(quoteId: string) {
    as("rep");
    return call("quotes/[quoteId]/lines/push", "POST", { params: { quoteId } });
  }
  const dealTcv = (dealId: string) => Math.round(world.deals[dealId].lines.reduce((s, l) => s + hubspotTermFiguresOf(l).hs_tcv * 100, 0)) / 100;
  const auditCount = async (action: string) =>
    (await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE org_id = ${org} AND action = ${action}`)[0].n;

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_terms");
    await bindAppDb(t.url);
    org = await seedOrg(t.sql, { name: "Terms" });
    for (const who of ["rep", "admin"] as const) u[who] = await seedUser(t.sql, org, { role: ROLE[who] });
    await t.sql`UPDATE users SET hubspot_owner_id = ${OWNER} WHERE id = ${u.rep}`;
    await t.sql`UPDATE organizations SET org_config = ${t.sql.json({ modules: { enabled: { revops: true, gtm: false, quoting: true }, quotingPricing: false } })} WHERE id = ${org}`;
    world.products = { "501": { name: "Platform fee", hs_sku: "PLAT", price: "12000", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P36M" } };
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);
  }, 180_000);

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(() => {
    world.applyWrites = true;
    world.writes.length = 0;
    world.creates.length = 0;
    world.archives.length = 0;
    vi.mocked(getHubSpotClient).mockImplementation(async () => fakeHubspot() as never);
  });

  const platform = (over: Partial<FakeLine> = {}): FakeLine => ({
    id: "6101",
    sku: "PLAT",
    name: "Platform fee",
    productId: "501",
    price: 6000,
    quantity: 2,
    discountPercent: 50,
    period: "annually",
    billingPeriod: "P36M",
    startDate: "2027-04-01",
    ...over,
  });

  it(
    "splits a 36-month line into a ramp and merges it back, never losing or duplicating value",
    async () => {
      world.deals.t1 = {
        owner: OWNER,
        name: "Three-year deal",
        currency: "USD",
        deriveTotals: true,
        lines: [platform(), { id: "6102", sku: "IMPL", name: "Implementation", productId: "502", price: 30000, quantity: 1, discountPerUnit: 12000 }],
      };
      expect(dealTcv("t1")).toBe(18000 + 18000);
      const quoteId = await newQuote("t1");

      // Load: one 36-month term line, not three.
      const loaded = await live(quoteId);
      expect(loaded.map((l) => [l.hubspotId, l.termMonths ?? null, l.group ?? null])).toEqual([
        ["6101", 36, null],
        ["6102", null, null],
      ]);

      // Edit each year without changing anything: the push writes nothing about the term.
      await stage(quoteId, expandByYear(loaded, "hs_6101", newKey));
      const unchanged = await ok(await push(quoteId));
      expect([unchanged.created.length, unchanged.updated, unchanged.archived]).toEqual([0, 0, 0]);
      expect(unchanged.shapeChanges).toEqual([{ kind: "merge", name: "Platform fee", years: 3 }]);
      expect(unchanged.termCheck).toMatchObject({ status: "match", quote: { tcv: 36000, acv: 24000 }, hubspot: { tcv: 36000, source: "deal" } });
      expect(dealTcv("t1")).toBe(36000);

      // 1 to N: year 3 takes 3 seats. Year 1 becomes P12M, years 2 and 3 are created at the live price and discount.
      const expanded = expandByYear(await live(quoteId), "hs_6101", newKey);
      expanded[2] = { ...expanded[2], quantity: 3 };
      await stage(quoteId, expanded);
      // The line step's pricing states the term totals the push will produce.
      as("rep");
      const priced = await ok(await call("quotes/[quoteId]/lines/price", "POST", { params: { quoteId }, body: { lines: expanded } }));
      expect(priced.termTotals).toMatchObject({ tcv: 39000, acv: 39000, oneTime: 18000, recurringAnnual: 21000 });
      expect(priced.lines.map((l: Json) => `${l.termMonths}:${l.termValue}`).sort()).toEqual(["12:6000", "12:6000", "12:9000", "null:18000"]);
      const split = await ok(await push(quoteId));
      expect(split.mismatches).toEqual([]);
      expect(split.shapeChanges).toEqual([{ kind: "per_year", name: "Platform fee", years: 3 }]);
      expect(world.creates.map((c) => [c.properties.name, c.properties.price, c.properties.quantity, c.properties.hs_recurring_billing_period, c.properties.hs_recurring_billing_start_date, c.properties.hs_discount_percentage])).toEqual([
        ["Platform fee – Year 2", "6000", "2", "P12M", "2028-04-01", "50"],
        ["Platform fee – Year 3", "6000", "3", "P12M", "2029-04-01", "50"],
      ]);
      const recurring = world.deals.t1.lines.filter((l) => l.period);
      expect(recurring.map((l) => [l.name, l.billingPeriod, l.quantity])).toEqual([
        ["Platform fee – Year 1", "P12M", 2],
        ["Platform fee – Year 2", "P12M", 2],
        ["Platform fee – Year 3", "P12M", 3],
      ]);
      // 6,000 + 6,000 + 9,000 recurring, 18,000 one-time.
      expect(dealTcv("t1")).toBe(39000);
      expect(split.termCheck).toMatchObject({ status: "match", quote: { tcv: 39000 } });

      // Reloaded, the three year lines are one term line again (grouped rows).
      const ramp = await live(quoteId);
      expect(new Set(ramp.filter((l) => l.group).map((l) => l.group)).size).toBe(1);

      // N to 1: year 3 back to 2 seats, so the years are identical: year 1 takes P36M, the others are archived.
      await stage(quoteId, ramp.map((l) => (l.name === "Platform fee – Year 3" ? { ...l, quantity: 2 } : l)));
      const merged = await ok(await push(quoteId));
      expect(merged.mismatches).toEqual([]);
      expect(merged.archived).toBe(2);
      expect(world.deals.t1.lines.filter((l) => l.period).map((l) => [l.id, l.name, l.billingPeriod, l.quantity])).toEqual([["6101", "Platform fee", "P36M", 2]]);
      expect(dealTcv("t1")).toBe(36000);
      expect(merged.termCheck).toMatchObject({ status: "match", quote: { tcv: 36000, acv: 24000 } });
      expect(await auditCount("quoting.lines.term_mismatch")).toBe(0);
    },
    MS
  );

  it(
    "records, audits and returns HubSpot's figures when they disagree with the quote, without blocking the push",
    async () => {
      world.deals.t2 = { owner: OWNER, name: "Disagreeing deal", currency: "USD", lines: [platform({ id: "6201", hsTcvOverride: 6000 })] };
      const quoteId = await newQuote("t2");
      await stage(quoteId, await live(quoteId));
      const res = await ok(await push(quoteId));
      expect(res.status).toBe("pushed");
      // The deal carries no totals here, so the lines' hs_tcv are summed.
      expect(res.termCheck).toMatchObject({
        status: "mismatch",
        quote: { tcv: 18000, acv: 6000 },
        hubspot: { tcv: 6000, source: "lines", dealAmount: null },
        lines: [{ hubspotId: "6201", quoteTcv: 18000, hubspotTcv: 6000 }],
      });
      expect(await auditCount("quoting.lines.term_mismatch")).toBe(1);
      const [row] = await t.sql<{ payload: Json }[]>`SELECT payload FROM quoting_quotes WHERE id = ${quoteId}`;
      expect(row.payload.termCheck).toMatchObject({ status: "mismatch", hubspot: { tcv: 6000 } });
      // Nothing was written to make the figures agree.
      expect(world.writes).toEqual([]);
    },
    MS
  );
});
