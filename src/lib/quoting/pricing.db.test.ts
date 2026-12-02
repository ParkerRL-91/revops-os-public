// @vitest-environment node
/**
 * Quoting pricing engine on Postgres: reprice writes, NOOP detection, the pin guarantee,
 * the sub-capability gate and org isolation. Every HubSpot write is a mock.
 *
 * Opt-in: TEST_DATABASE_URL=… npx vitest run src/lib/quoting/pricing.db.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindAppDb, createTestDatabase, hasTestDb, seedOrg, seedUser, type TestDatabase } from "@/test/test-db";

type Pricing = typeof import("./pricing");

const RULE_DISCOUNT = { schemaVersion: 1, when: null, appliesTo: { skuPrefix: "Seat-" }, action: { type: "discount", percent: 10 } };
const RULE_GBP_FLAT = { schemaVersion: 1, when: null, appliesTo: { skus: ["Seat-Prem-100"] }, action: { type: "flat", flatPrice: { GBP: 40000 } } };

describe.skipIf(!hasTestDb)("quoting pricing engine", () => {
  let t: TestDatabase;
  let appDb: typeof import("@/lib/db");
  let p: Pricing;
  let ov: typeof import("./overrides");
  let orgA: string, orgB: string, orgOff: string, orgNoPricing: string;
  let userA: string, userB: string;

  const ctx = (orgId: string, userId: string) => ({ orgId, userId, hubId: "hub", role: "admin" as const, ownerHubspotId: null });

  function mockClient(deal: Record<string, string>, lines: Array<{ id: string; sku: string; price: number; quantity?: number }>) {
    return {
      getDeal: vi.fn(async () => ({
        properties: deal,
        associations: { line_items: { results: lines.map((l) => ({ id: l.id })) } },
      })),
      getCompany: vi.fn(async () => ({ properties: {} })),
      batchReadLineItems: vi.fn(async () =>
        lines.map((l) => ({
          id: l.id,
          properties: { hs_sku: l.sku, name: l.sku, price: String(l.price), quantity: String(l.quantity ?? 1), amount: String(l.price * (l.quantity ?? 1)) },
        }))
      ),
      batchUpdateLineItems: vi.fn(async (inputs: { id: string; properties: Record<string, string> }[]) => (void inputs, [] as unknown[])),
      updateDeal: vi.fn(async () => ({})),
    };
  }

  async function addRule(orgId: string, userId: string, name: string, priority: number, doc: unknown) {
    return p.createPricingRule({ orgId, userId, input: { name, description: null, active: true, priority, ruleJson: doc } });
  }

  beforeAll(async () => {
    t = await createTestDatabase("revops_quoting_pricing");
    appDb = await bindAppDb(t.url);
    p = await import("./pricing");
    ov = await import("./overrides");
    const { writeValidatedConfigSection: write } = await import("@/lib/config/write-section");
    orgA = await seedOrg(t.sql, { name: "Pricing A" });
    orgB = await seedOrg(t.sql, { name: "Pricing B" });
    orgOff = await seedOrg(t.sql, { name: "Quoting off" });
    orgNoPricing = await seedOrg(t.sql, { name: "Pricing off" });
    userA = await seedUser(t.sql, orgA);
    userB = await seedUser(t.sql, orgB);
    const uOff = await seedUser(t.sql, orgOff);
    const uNo = await seedUser(t.sql, orgNoPricing);
    const modules = (quoting: boolean, quotingPricing: boolean) => ({ enabled: { revops: true, gtm: false, quoting }, quotingPricing });
    for (const [org, user, q, pr] of [[orgA, userA, true, true], [orgB, userB, true, true], [orgOff, uOff, false, true], [orgNoPricing, uNo, true, false]] as const) {
      expect((await write({ ctx: ctx(org, user), key: "modules", partial: modules(q, pr) })).ok).toBe(true);
    }
  }, 180_000);

  afterAll(async () => {
    await appDb?.client?.end?.({ timeout: 5 }).catch(() => {});
    await t?.drop();
  });

  beforeEach(async () => {
    await t.sql`DELETE FROM quoting_price_overrides`;
    await t.sql`DELETE FROM quoting_pricing_runs`;
    await t.sql`DELETE FROM quoting_pricing_rules`;
  });

  it("a pinned line is never rewritten by reprice, even when the engine price differs", async () => {
    await addRule(orgA, userA, "10% off", 10, RULE_DISCOUNT);
    const client = mockClient({ deal_currency_code: "USD" }, [
      { id: "L1", sku: "Seat-Std-50", price: 1000 },
      { id: "L2", sku: "Seat-Std-60", price: 2000 },
    ]);
    const o = await ov.createPriceOverride({
      orgId: orgA,
      userId: userA,
      reader: client,
      input: { dealId: "D1", lineItemId: "L1", sku: "Seat-Std-50", overridePrice: 700, currency: "USD", reason: "negotiated" },
    });
    expect("error" in o).toBe(false);

    const run = await p.repriceDeal(orgA, client, "D1", "card");
    expect(run.status).toBe("WRITTEN");
    expect(client.batchUpdateLineItems).toHaveBeenCalledTimes(1);
    expect(client.batchUpdateLineItems).toHaveBeenCalledWith([{ id: "L2", properties: { price: "1800" } }]);
    const pinned = run.pricing.lines.find((l) => l.lineItemId === "L1")!;
    expect(pinned).toMatchObject({ overridden: true, computedUnitPrice: 700, enginePrice: 900 });
  });

  it("NOOP detection sends zero writes and records a NOOP run", async () => {
    await addRule(orgA, userA, "10% off", 10, RULE_DISCOUNT);
    const client = mockClient({ deal_currency_code: "USD" }, [{ id: "L1", sku: "Seat-Std-50", price: 1000 }]);
    const first = await p.repriceDeal(orgA, client, "D2", "card");
    expect(first.status).toBe("WRITTEN");
    expect(client.batchUpdateLineItems).toHaveBeenCalledTimes(1);

    // HubSpot now holds the written price; a second run must neither write nor compound the discount.
    const settled = mockClient({ deal_currency_code: "USD" }, [{ id: "L1", sku: "Seat-Std-50", price: 900 }]);
    const second = await p.repriceDeal(orgA, settled, "D2", "webhook");
    expect(second.status).toBe("NOOP");
    expect(second.pricing.lines[0].computedUnitPrice).toBe(900);
    expect(settled.batchUpdateLineItems).not.toHaveBeenCalled();
    expect(settled.updateDeal).not.toHaveBeenCalled();
    const runs = await t.sql<{ status: string; trigger: string }[]>`SELECT status, trigger FROM quoting_pricing_runs WHERE org_id = ${orgA} AND deal_id = 'D2' ORDER BY created_at`;
    expect(runs.map((r) => r.status)).toEqual(["WRITTEN", "NOOP"]);
  });

  it("with the price book off, a pushed Year 2 line's stored terms (3%, year index 1) carry into a perUnit rule: 10.01 x 1.03 = 10.3103 -> 10.31, 100 x 10.31 = 1,031.00", async () => {
    const caps = await import("./capabilities");
    expect(await caps.getQuotingCapabilities(orgA)).toMatchObject({ pricingEnabled: true, priceBookEnabled: false });
    await addRule(orgA, userA, "Seat price", 10, { schemaVersion: 1, when: null, appliesTo: { skus: ["SEAT"] }, action: { type: "perUnit", unitPrice: { USD: 10.01 } } });
    await t.sql`INSERT INTO quoting_line_terms (org_id, deal_id, line_item_id, uplift_percent, year_index, source) VALUES (${orgA}, 'D-TERMS', 'T2', '3.00', 1, 'push')`;
    try {
      // HubSpot holds the price the push created the line at: catalog 50.00 x 1.03 = 51.50.
      const client = mockClient({ deal_currency_code: "USD" }, [{ id: "T2", sku: "SEAT", price: 51.5, quantity: 100 }]);
      const run = await p.repriceDeal(orgA, client, "D-TERMS", "push");
      expect(run.pricing.lines[0]).toMatchObject({ computedUnitPrice: 10.31, computedAmount: 1031 });
      expect(client.batchUpdateLineItems).toHaveBeenCalledWith([{ id: "T2", properties: { price: "10.31" } }]);
    } finally {
      await t.sql`DELETE FROM quoting_line_terms WHERE org_id = ${orgA}`;
    }
  });

  it("with the price book off and no stored terms, the same line prices at the rule's 10.01 x 100 = 1,001.00", async () => {
    await addRule(orgA, userA, "Seat price", 10, { schemaVersion: 1, when: null, appliesTo: { skus: ["SEAT"] }, action: { type: "perUnit", unitPrice: { USD: 10.01 } } });
    const client = mockClient({ deal_currency_code: "USD" }, [{ id: "T3", sku: "SEAT", price: 51.5, quantity: 100 }]);
    const run = await p.repriceDeal(orgA, client, "D-NOTERMS", "push");
    expect(run.pricing.lines[0]).toMatchObject({ computedUnitPrice: 10.01, computedAmount: 1001 });
    expect(client.batchUpdateLineItems).toHaveBeenCalledWith([{ id: "T3", properties: { price: "10.01" } }]);
  });

  it("the deal amount is never sent to HubSpot", async () => {
    await addRule(orgA, userA, "10% off", 10, RULE_DISCOUNT);
    const client = mockClient({ deal_currency_code: "USD", amount: "5000" }, [{ id: "L1", sku: "Seat-Std-50", price: 1000 }]);
    await p.repriceDeal(orgA, client, "D3", "card");
    expect(client.batchUpdateLineItems).toHaveBeenCalledTimes(1);
    expect(client.updateDeal).not.toHaveBeenCalled();
    for (const [updates] of client.batchUpdateLineItems.mock.calls as unknown as Array<[Array<{ properties: Record<string, string> }>]>) {
      for (const u of updates) expect(Object.keys(u.properties)).toEqual(["price"]);
    }
  });

  it("a non-USD deal reprices in the deal currency", async () => {
    await addRule(orgA, userA, "UK flat", 10, RULE_GBP_FLAT);
    const client = mockClient({ deal_currency_code: "gbp" }, [{ id: "L1", sku: "Seat-Prem-100", price: 42000 }]);
    const run = await p.repriceDeal(orgA, client, "D4", "card");
    expect(run.pricing.currency).toBe("GBP");
    expect(client.batchUpdateLineItems).toHaveBeenCalledWith([{ id: "L1", properties: { price: "40000" } }]);
  });

  it("a failed HubSpot write records a FAILED run and rethrows", async () => {
    await addRule(orgA, userA, "10% off", 10, RULE_DISCOUNT);
    const client = mockClient({ deal_currency_code: "USD" }, [{ id: "L1", sku: "Seat-Std-50", price: 1000 }]);
    client.batchUpdateLineItems.mockRejectedValueOnce(new Error("hubspot 500"));
    await expect(p.repriceDeal(orgA, client, "D5", "card")).rejects.toThrow("hubspot 500");
    const [run] = await t.sql<{ status: string; error: string }[]>`SELECT status, error FROM quoting_pricing_runs WHERE org_id = ${orgA} AND deal_id = 'D5'`;
    expect(run).toMatchObject({ status: "FAILED", error: "hubspot 500" });
  });

  it("250 drifted lines are written in chunks of at most 100 and every chunk is recorded", async () => {
    await addRule(orgA, userA, "10% off", 10, RULE_DISCOUNT);
    const lines = Array.from({ length: 250 }, (_, i) => ({ id: `L${i}`, sku: "Seat-Std-50", price: 1000 }));
    const client = mockClient({ deal_currency_code: "USD" }, lines);
    const run = await p.repriceDeal(orgA, client, "D7", "card");
    expect(run.status).toBe("WRITTEN");
    expect(run.writtenCount).toBe(250);
    expect((client.batchUpdateLineItems.mock.calls as unknown as unknown[][][]).map((c) => c[0].length)).toEqual([100, 100, 50]);
    const [row] = await t.sql<{ status: string; result_json: { writeChunks: { index: number; status: string; lineItemIds: string[] }[] } }[]>`SELECT status, result_json FROM quoting_pricing_runs WHERE org_id = ${orgA} AND deal_id = 'D7'`;
    expect(row.status).toBe("WRITTEN");
    expect(row.result_json.writeChunks.map((c) => [c.index, c.status, c.lineItemIds.length])).toEqual([[1, "written", 100], [2, "written", 100], [3, "written", 50]]);
  });

  it("a mid-run chunk failure records PARTIAL with the written and failed chunks and rethrows", async () => {
    await addRule(orgA, userA, "10% off", 10, RULE_DISCOUNT);
    const lines = Array.from({ length: 250 }, (_, i) => ({ id: `L${i}`, sku: "Seat-Std-50", price: 1000 }));
    const client = mockClient({ deal_currency_code: "USD" }, lines);
    client.batchUpdateLineItems.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("hubspot 429"));
    await expect(p.repriceDeal(orgA, client, "D8", "card")).rejects.toThrow("hubspot 429");
    expect(client.batchUpdateLineItems).toHaveBeenCalledTimes(2);
    const [row] = await t.sql<{ status: string; error: string; written_at: Date | null; result_json: { writeChunks: { index: number; status: string; error?: string }[] } }[]>`SELECT status, error, written_at, result_json FROM quoting_pricing_runs WHERE org_id = ${orgA} AND deal_id = 'D8'`;
    expect(row.status).toBe("PARTIAL");
    expect(row.error).toContain("hubspot 429");
    expect(row.error).toContain("1");
    expect(row.written_at).not.toBeNull();
    expect(row.result_json.writeChunks.map((c) => [c.index, c.status])).toEqual([[1, "written"], [2, "failed"]]);
    expect(row.result_json.writeChunks[1].error).toBe("hubspot 429");
  });

  it("a first-chunk failure records FAILED, not PARTIAL", async () => {
    await addRule(orgA, userA, "10% off", 10, RULE_DISCOUNT);
    const lines = Array.from({ length: 150 }, (_, i) => ({ id: `L${i}`, sku: "Seat-Std-50", price: 1000 }));
    const client = mockClient({ deal_currency_code: "USD" }, lines);
    client.batchUpdateLineItems.mockRejectedValueOnce(new Error("hubspot 500"));
    await expect(p.repriceDeal(orgA, client, "D9", "card")).rejects.toThrow("hubspot 500");
    const [row] = await t.sql<{ status: string }[]>`SELECT status FROM quoting_pricing_runs WHERE org_id = ${orgA} AND deal_id = 'D9'`;
    expect(row.status).toBe("FAILED");
  });

  it("retry after a PARTIAL run does not compound the discount and the WRITTEN run keeps the original baseline", async () => {
    await addRule(orgA, userA, "10% off", 10, RULE_DISCOUNT);
    const ids = Array.from({ length: 150 }, (_, i) => `L${i}`);
    const first = mockClient({ deal_currency_code: "USD" }, ids.map((id) => ({ id, sku: "Seat-Std-50", price: 100 })));
    first.batchUpdateLineItems.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("hubspot 429"));
    await expect(p.repriceDeal(orgA, first, "D10", "card")).rejects.toThrow("hubspot 429");

    // HubSpot now holds chunk 1 (L0..L99) at 90 and the unwritten chunk at 100.
    const hubspotPrice = new Map(ids.map((id, i) => [id, i < 100 ? 90 : 100]));
    const retry = mockClient({ deal_currency_code: "USD" }, ids.map((id) => ({ id, sku: "Seat-Std-50", price: hubspotPrice.get(id)! })));
    retry.batchUpdateLineItems.mockImplementation(async (inputs: { id: string; properties: Record<string, string> }[]) => {
      for (const u of inputs) hubspotPrice.set(u.id, Number(u.properties.price));
      return [];
    });
    const run = await p.repriceDeal(orgA, retry, "D10", "card");
    expect(run.status).toBe("WRITTEN");
    expect(ids.filter((id) => hubspotPrice.get(id) !== 90)).toEqual([]);

    const rows = await t.sql<{ status: string; result_json: { lines: { lineItemId: string; listUnitPrice: number }[] } }[]>`SELECT status, result_json FROM quoting_pricing_runs WHERE org_id = ${orgA} AND deal_id = 'D10' AND status = 'WRITTEN'`;
    expect(rows).toHaveLength(1);
    expect(rows[0].result_json.lines.filter((l) => l.listUnitPrice !== 100)).toEqual([]);

    // A later WRITTEN run supersedes the PARTIAL one: a settled deal is a NOOP.
    const settled = mockClient({ deal_currency_code: "USD" }, ids.map((id) => ({ id, sku: "Seat-Std-50", price: 90 })));
    expect((await p.repriceDeal(orgA, settled, "D10", "webhook")).status).toBe("NOOP");
  });

  it("a recordRun failure in the chunk-failure path never replaces the HubSpot error", async () => {
    await addRule(orgA, userA, "10% off", 10, RULE_DISCOUNT);
    const client = mockClient({ deal_currency_code: "USD" }, [{ id: "L1", sku: "Seat-Std-50", price: 1000 }]);
    client.batchUpdateLineItems.mockRejectedValueOnce(new Error("hubspot 500"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const insert = vi.spyOn(appDb.db, "insert").mockImplementationOnce(() => {
      throw new Error("db down");
    });
    try {
      await expect(p.repriceDeal(orgA, client, "D11", "card")).rejects.toThrow("hubspot 500");
      expect(logged).toHaveBeenCalled();
    } finally {
      insert.mockRestore();
      logged.mockRestore();
    }
  });

  it("sub-capability off returns a typed disabled error and touches neither HubSpot nor the database", async () => {
    const client = mockClient({ deal_currency_code: "USD" }, [{ id: "L1", sku: "Seat-Std-50", price: 1000 }]);
    await expect(p.repriceDeal(orgNoPricing, client, "D6", "card")).rejects.toMatchObject({ code: "pricing_disabled", reason: "pricing_off" });
    await expect(p.repriceDeal(orgOff, client, "D6", "card")).rejects.toMatchObject({ code: "pricing_disabled", reason: "quoting_off" });
    await expect(p.computeDealPricing(orgNoPricing, client, "D6")).rejects.toMatchObject({ code: "pricing_disabled" });
    await expect(p.listPricingRules(orgNoPricing)).rejects.toMatchObject({ code: "pricing_disabled" });
    expect(client.getDeal).not.toHaveBeenCalled();
    expect(client.batchUpdateLineItems).not.toHaveBeenCalled();
    const [{ n }] = await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM quoting_pricing_runs`;
    expect(n).toBe(0);
  });

  it("two orgs' rules are isolated for listing, evaluation, update and delete", async () => {
    const ruleA = await addRule(orgA, userA, "A rule", 10, RULE_DISCOUNT);
    await addRule(orgB, userB, "B rule", 10, { ...RULE_DISCOUNT, action: { type: "discount", percent: 50 } });

    expect((await p.listPricingRules(orgA)).map((r) => r.name)).toEqual(["A rule"]);
    expect((await p.listPricingRules(orgB)).map((r) => r.name)).toEqual(["B rule"]);

    const client = mockClient({ deal_currency_code: "USD" }, [{ id: "L1", sku: "Seat-Std-50", price: 1000 }]);
    expect((await p.computeDealPricing(orgA, client, "D7")).lines[0].computedUnitPrice).toBe(900);
    expect((await p.computeDealPricing(orgB, client, "D7")).lines[0].computedUnitPrice).toBe(500);

    const input = { name: "hijack", description: null, active: true, priority: 1, ruleJson: RULE_DISCOUNT };
    expect(await p.updatePricingRule({ orgId: orgB, userId: userB, id: ruleA.id, input })).toBeNull();
    expect(await p.deletePricingRule({ orgId: orgB, userId: userB, id: ruleA.id })).toBe("not_found");
    expect((await p.listPricingRules(orgA)).map((r) => r.name)).toEqual(["A rule"]);
  });

  it("rule CRUD round-trips and a built-in rule cannot be deleted", async () => {
    const r = await addRule(orgA, userA, "Temp", 5, RULE_DISCOUNT);
    const updated = await p.updatePricingRule({ orgId: orgA, userId: userA, id: r.id, input: { name: "Renamed", description: "d", active: false, priority: 7, ruleJson: RULE_DISCOUNT } });
    expect(updated).toMatchObject({ name: "Renamed", active: false, priority: 7 });
    expect(await p.loadActiveRules(orgA)).toEqual([]);
    await t.sql`UPDATE quoting_pricing_rules SET is_builtin = true WHERE id = ${r.id}`;
    expect(await p.deletePricingRule({ orgId: orgA, userId: userA, id: r.id })).toBe("builtin");
    await t.sql`UPDATE quoting_pricing_rules SET is_builtin = false WHERE id = ${r.id}`;
    expect(await p.deletePricingRule({ orgId: orgA, userId: userA, id: r.id })).toBe("deleted");
    const audits = await t.sql<{ action: string }[]>`SELECT action FROM audit_log WHERE org_id = ${orgA} AND entity_id = ${r.id} ORDER BY created_at`;
    expect(audits.map((a) => a.action)).toEqual(["quoting.pricing_rule.create", "quoting.pricing_rule.update", "quoting.pricing_rule.delete"]);
  });

  it("pricedDealContext restates rule-priced and pinned lines for rendering, and only while pricing is on", async () => {
    await addRule(orgA, userA, "10% off", 10, RULE_DISCOUNT);
    const lines = [
      { id: "L1", sku: "Seat-Std-50", price: 1000, quantity: 2 },
      { id: "L2", sku: "Seat-Std-60", price: 2000 },
      { id: "L3", sku: "Hosting", price: 500 },
    ];
    const client = mockClient({ deal_currency_code: "USD" }, lines);
    const o = await ov.createPriceOverride({
      orgId: orgA,
      userId: userA,
      reader: client,
      input: { dealId: "D9", lineItemId: "L1", sku: "Seat-Std-50", overridePrice: 700, currency: "USD", reason: "negotiated" },
    });
    expect("error" in o).toBe(false);
    const { fetchLiveDealContext } = await import("./context");
    const live = await fetchLiveDealContext(client, "D9");

    const priced = await p.pricedDealContext(orgA, "D9", live);
    expect(priced.lineItems.map((li) => [li.id, li.price, li.amount])).toEqual([
      ["L1", 700, 1400],
      ["L2", 1800, 1800],
      ["L3", 500, 500],
    ]);
    expect(client.batchUpdateLineItems).not.toHaveBeenCalled();

    expect(await p.pricedDealContext(orgNoPricing, "D9", live)).toBe(live);
  });
});

