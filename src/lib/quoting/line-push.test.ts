import { describe, expect, it } from "vitest";
import { createProperties, expectedPrices, planLinePush, verifyPush, type LivePushLine } from "./line-push";
import type { CatalogProduct } from "./products";
import type { DealPricing } from "./pricing";
import type { StagedLine } from "./staged-lines";

const product = (id: string, over: Partial<CatalogProduct> = {}): CatalogProduct => ({
  id,
  name: `Product ${id}`,
  sku: `SKU${id}`,
  listPrice: 1000,
  recurringBillingFrequency: "annually",
  billingPeriod: "P12M",
  unavailableReason: null,
  ...over,
});

const liveLine = (id: string, over: Partial<LivePushLine> = {}): LivePushLine => ({ id, name: `Line ${id}`, quantity: 1, price: 100, startDate: "2035-01-01", ...over });

const stagedLive = (id: string, over: Partial<StagedLine> = {}): StagedLine => ({
  key: `hs_${id}`,
  hubspotId: id,
  productId: "",
  sku: "",
  name: `Line ${id}`,
  quantity: 1,
  startDate: "2035-01-01",
  uplift: null,
  baseline: { quantity: 1, price: 100, startDate: "2035-01-01" },
  removed: false,
  ...over,
});

const stagedNew = (key: string, productId: string, over: Partial<StagedLine> = {}): StagedLine => ({
  key,
  hubspotId: null,
  productId,
  sku: "",
  name: "",
  quantity: 2,
  startDate: "2036-01-01",
  uplift: null,
  baseline: null,
  removed: false,
  ...over,
});

const catalog = new Map([
  ["P1", product("P1")],
  ["P2", product("P2", { recurringBillingFrequency: null, billingPeriod: null, sku: "" })],
  ["P3", product("P3", { listPrice: null })],
]);

describe("planLinePush", () => {
  it("creates new lines, updates changed lines, archives removed lines and keeps the rest", () => {
    const plan = planLinePush(
      [
        stagedLive("1"),
        stagedLive("2", { quantity: 5 }),
        stagedLive("3", { removed: true }),
        stagedNew("n1", "P1", { name: "P1 – Year 2", uplift: { percent: 3, year: 1 } }),
      ],
      [liveLine("1"), liveLine("2"), liveLine("3")],
      catalog,
      "AUD"
    );
    expect(plan.conflicts).toEqual([]);
    expect(plan.updates).toEqual([{ key: "hs_2", hubspotId: "2", name: "Line 2", properties: { quantity: "5" } }]);
    expect(plan.archives.map((a) => a.hubspotId)).toEqual(["3"]);
    expect(plan.creates).toHaveLength(1);
    expect(plan.creates[0]).toMatchObject({ key: "n1", listPrice: 1030, quantity: 2, startDate: "2036-01-01" });
    expect([...plan.expected.keys()]).toEqual(["1", "2"]);
  });

  it("refuses when a line was added in HubSpot, deleted in HubSpot, or its quantity or start date changed there", () => {
    const plan = planLinePush(
      [stagedLive("1"), stagedLive("2"), stagedLive("4", { quantity: 3 })],
      [liveLine("1", { quantity: 7 }), liveLine("4", { startDate: "2040-01-01" }), liveLine("9")],
      catalog,
      "AUD"
    );
    expect(plan.conflicts.map((c) => [c.hubspotId, c.reason])).toEqual([
      ["9", "added_in_hubspot"],
      ["1", "changed_in_hubspot"],
      ["2", "deleted_in_hubspot"],
      ["4", "changed_in_hubspot"],
    ]);
  });

  it("treats a HubSpot price edit, a line already at its staged value and an already-deleted removed line as no conflict", () => {
    const plan = planLinePush(
      [stagedLive("1"), stagedLive("2", { quantity: 5 }), stagedLive("3", { removed: true })],
      [liveLine("1", { price: 250 }), liveLine("2", { quantity: 5 })],
      catalog,
      "AUD"
    );
    expect(plan.conflicts).toEqual([]);
    expect(plan.updates).toEqual([]);
    expect(plan.archives).toEqual([]);
  });

  it("refuses a product without a deal-currency price or no longer in the library", () => {
    const plan = planLinePush([stagedNew("a", "P3"), stagedNew("b", "GONE")], [], catalog, "AUD");
    expect(plan.creates).toEqual([]);
    expect(plan.problems.map((p) => p.key)).toEqual(["a", "b"]);
  });
});

describe("createProperties", () => {
  it("sets the full property set on a recurring line, in the deal currency, at the list price", () => {
    expect(createProperties(stagedNew("n1", "P1", { name: "P1 – Year 1" }), product("P1"), 1000, "AUD")).toEqual({
      name: "P1 – Year 1",
      quantity: "2",
      price: "1000",
      hs_product_id: "P1",
      hs_sku: "SKUP1",
      hs_line_item_currency_code: "AUD",
      recurringbillingfrequency: "annually",
      hs_recurring_billing_period: "P12M",
      hs_recurring_billing_start_date: "2036-01-01",
    });
  });

  it("leaves billing frequency, term and start date off a one-time product", () => {
    const props = createProperties(stagedNew("n1", "P2"), product("P2", { recurringBillingFrequency: null, billingPeriod: null, sku: "" }), 15999, "AUD");
    expect(props).toEqual({ name: "Product P2", quantity: "2", price: "15999", hs_product_id: "P2", hs_line_item_currency_code: "AUD" });
  });
});

describe("verifyPush", () => {
  const expected = new Map([
    ["1", { quantity: 1, startDate: "2035-01-01", price: 90 }],
    ["7", { quantity: 2, startDate: "2036-01-01", price: 900 }],
  ]);

  it("passes when HubSpot holds exactly the planned lines", () => {
    expect(verifyPush({ after: [liveLine("1", { price: 90 }), liveLine("7", { quantity: 2, startDate: "2036-01-01", price: 900 })], expected, archivedIds: ["3"] })).toEqual([]);
  });

  it("names every line HubSpot did not take: missing, wrong quantity, price or date, or not archived", () => {
    const mismatches = verifyPush({
      after: [liveLine("1", { price: 100, quantity: 3 }), liveLine("3")],
      expected,
      archivedIds: ["3"],
    });
    expect(mismatches.map((m) => [m.hubspotId, m.field])).toEqual([
      ["1", "quantity"],
      ["1", "price"],
      ["7", "missing"],
      ["3", "still_present"],
    ]);
  });
});

describe("expectedPrices", () => {
  it("takes the reprice's written price where it wrote one and the pre-reprice price elsewhere", () => {
    const pricing = {
      lines: [
        { lineItemId: "1", drift: true, overridden: false, quantity: 1, computedUnitPrice: 90 },
        { lineItemId: "2", drift: true, overridden: true, quantity: 1, computedUnitPrice: 50 },
        { lineItemId: "7", drift: false, overridden: false, quantity: 2, computedUnitPrice: 900 },
      ],
    } as unknown as DealPricing;
    const prices = expectedPrices(new Map([["1", 100], ["2", 100], ["7", 900]]), { pricing });
    expect([...prices]).toEqual([["1", 90], ["2", 100], ["7", 900]]);
    expect([...expectedPrices(new Map([["1", 100]]), null)]).toEqual([["1", 100]]);
  });
});
