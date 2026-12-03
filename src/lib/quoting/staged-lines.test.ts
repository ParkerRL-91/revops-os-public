import { describe, expect, it } from "vitest";
import { assembleDealContext } from "./context";
import { priceDeal, pricingInputFromContext } from "./pricing";
import type { PricingRuleInput } from "./rules/types";
import {
  addYears,
  multiYearLines,
  normalizeStagedLines,
  stagedFromLive,
  stagedPricingInput,
  upliftedListPrice,
  type CatalogEntry,
  type StagedLine,
} from "./staged-lines";

const rule = (id: string, priority: number, doc: unknown): PricingRuleInput => ({
  id,
  name: id,
  priority,
  active: true,
  rule_json: doc as PricingRuleInput["rule_json"],
});

const liveContext = () =>
  assembleDealContext({
    deal: { dealname: "Acme", deal_currency_code: "AUD" },
    company: null,
    contactIds: [],
    lineItems: [
      {
        id: "101",
        properties: { name: "Setup", hs_sku: "SET", hs_product_id: "9001", quantity: "1", price: "15999", amount: "15999" },
      },
      {
        id: "102",
        properties: {
          name: "Users",
          hs_sku: "USR",
          hs_product_id: "9002",
          quantity: "10",
          price: "100",
          amount: "900",
          hs_discount_percentage: "10",
          recurringbillingfrequency: "annually",
          hs_recurring_billing_start_date: "2035-01-01",
        },
      },
    ],
  });

const catalog = new Map<string, CatalogEntry>([
  ["9002", { id: "9002", name: "Users", sku: "USR", listPrice: 100, recurringBillingFrequency: "annually", billingPeriod: "P12M" }],
  ["9003", { id: "9003", name: "Platform Fee", sku: "PLT", listPrice: 50000, recurringBillingFrequency: "annually", billingPeriod: "P12M" }],
  ["9004", { id: "9004", name: "Euro only", sku: "EUR", listPrice: null, recurringBillingFrequency: null, billingPeriod: null }],
]);

let counter = 0;
const newKey = () => `n${++counter}`;

describe("normalizeStagedLines", () => {
  it("keeps valid lines and drops malformed ones, with unique keys", () => {
    const lines = normalizeStagedLines([
      { key: "hs_1", hubspotId: "1", productId: "9", quantity: "2", startDate: "2035-01-01", baseline: { quantity: 2, price: 10, startDate: null } },
      { key: "hs_1", hubspotId: "2", productId: "9", quantity: 1 },
      { key: "n1", hubspotId: null, productId: "9003", quantity: 3, startDate: "2035-02-30", uplift: { percent: 3, year: 2 } },
      { key: "bad key!", productId: "9003", quantity: 1 },
      { key: "n2", productId: "9003", quantity: -1 },
      { key: "n3", productId: "not-a-number", quantity: 1 },
      { key: "n4", productId: "9003", quantity: 1, uplift: { percent: 40, year: 1 } },
    ]);
    expect(lines?.map((l) => l.key)).toEqual(["hs_1", "n1", "n4"]);
    expect(lines?.[0]).toMatchObject({ hubspotId: "1", quantity: 2, startDate: "2035-01-01", baseline: { quantity: 2, price: 10 } });
    expect(lines?.[1]).toMatchObject({ hubspotId: null, startDate: null, uplift: { percent: 3, year: 2 }, baseline: null });
    expect(lines?.[2].uplift).toBeNull();
  });

  it("returns undefined when the draft has never staged lines, so the tab starts from the live deal", () => {
    expect(normalizeStagedLines(undefined)).toBeUndefined();
    expect(normalizeStagedLines("x")).toEqual([]);
  });

  it("never stores a client-sent price on a staged line", () => {
    const [line] = normalizeStagedLines([{ key: "n1", productId: "9003", quantity: 1, price: 1, listPrice: 1, listUnitPrice: 1 }]) ?? [];
    expect(Object.keys(line)).not.toContain("price");
    expect(Object.keys(line)).not.toContain("listPrice");
    expect(Object.keys(line)).not.toContain("listUnitPrice");
  });
});

describe("stagedFromLive", () => {
  it("stages every live line with its HubSpot values as the baseline", () => {
    const staged = stagedFromLive(liveContext());
    expect(staged.map((l) => [l.key, l.hubspotId, l.quantity, l.startDate])).toEqual([
      ["hs_102", "102", 10, "2035-01-01"],
      ["hs_101", "101", 1, null],
    ]);
    // The baseline also records the term and discount HubSpot held when the line was staged.
    expect(staged[0].baseline).toEqual({ quantity: 10, price: 100, startDate: "2035-01-01", termMonths: 12, discountPercent: 10 });
  });
});

describe("multi-year helper", () => {
  it("stages one line per year, a year apart, with the uplift compounded and rounded to cents", () => {
    const lines = multiYearLines({ product: catalog.get("9003")!, years: 3, startDate: "2035-01-01", upliftPercent: 3, quantity: 1, newKey });
    expect(lines.map((l) => [l.name, l.startDate, l.uplift])).toEqual([
      ["Platform Fee – Year 1", "2035-01-01", { percent: 3, year: 0 }],
      ["Platform Fee – Year 2", "2036-01-01", { percent: 3, year: 1 }],
      ["Platform Fee – Year 3", "2037-01-01", { percent: 3, year: 2 }],
    ]);
    expect(lines.map((l) => upliftedListPrice(50000, l.uplift))).toEqual([50000, 51500, 53045]);
    expect(upliftedListPrice(99.99, { percent: 3.5, year: 3 })).toBe(110.86);
  });

  it("refuses out-of-range years, uplift and dates", () => {
    const base = { product: catalog.get("9003")!, startDate: "2035-01-01", upliftPercent: 3, quantity: 1, newKey };
    expect(() => multiYearLines({ ...base, years: 0 })).toThrow(/between 1 and 10/);
    expect(() => multiYearLines({ ...base, years: 11 })).toThrow(/between 1 and 10/);
    expect(() => multiYearLines({ ...base, years: 2, upliftPercent: 26 })).toThrow(/between 0% and 25%/);
    expect(() => multiYearLines({ ...base, years: 2, startDate: "2035-13-01" })).toThrow(/valid start date/);
  });

  it("keeps a 29 February start inside February in non-leap years", () => {
    expect(addYears("2036-02-29", 1)).toBe("2037-02-28");
    expect(addYears("2036-02-29", 4)).toBe("2040-02-29");
  });
});

describe("stagedPricingInput", () => {
  const ctx = liveContext();
  const live = pricingInputFromContext(ctx, new Map());

  it("prices a new line from the catalog (with uplift) and a live line from HubSpot with the staged quantity", () => {
    const staged: StagedLine[] = [
      ...stagedFromLive(ctx).map((l) => (l.hubspotId === "102" ? { ...l, quantity: 20 } : l)),
      ...multiYearLines({ product: catalog.get("9003")!, years: 2, startDate: "2035-01-01", upliftPercent: 3, quantity: 1, newKey }),
    ];
    const { input, problems } = stagedPricingInput(live, staged, catalog);
    expect(problems).toEqual([]);
    const byId = new Map(input.lineItems.map((li) => [li.lineItemId, li]));
    expect(byId.get("102")).toMatchObject({ quantity: 20, listUnitPrice: 100, discountPercent: 10 });
    expect(input.currentAmountById?.get("102")).toBe(1800);
    const newLines = input.lineItems.filter((li) => li.productId === "9003");
    expect(newLines.map((li) => li.listUnitPrice)).toEqual([50000, 51500]);
    expect(newLines.map((li) => input.currentPriceById.get(li.lineItemId))).toEqual([50000, 51500]);
  });

  it("reports a product without a deal-currency price, a vanished product and a line deleted in HubSpot", () => {
    const staged = normalizeStagedLines([
      { key: "n1", productId: "9004", quantity: 1, name: "Euro only" },
      { key: "n2", productId: "9999", quantity: 1, name: "Gone" },
      { key: "hs_555", hubspotId: "555", quantity: 1, name: "Deleted" },
    ])!;
    const { input, problems } = stagedPricingInput(live, staged, catalog);
    expect(input.lineItems).toEqual([]);
    expect(problems.map((p) => p.key)).toEqual(["n1", "n2", "hs_555"]);
    expect(problems[0].message).toBe("Euro only has no price in AUD.");
  });

  it("matches the reprice the push runs once the same lines are live in HubSpot", () => {
    const rules = [
      rule("vol", 1, {
        schemaVersion: 1,
        when: null,
        appliesTo: { skus: ["USR"] },
        action: { type: "tiered", mode: "volume", tiers: [{ upTo: 10, unitPrice: { AUD: 95 } }, { upTo: null, unitPrice: { AUD: 80 } }] },
      }),
      rule("disc", 2, { schemaVersion: 1, when: null, appliesTo: { skuPrefix: "PL" }, action: { type: "discount", percent: 7.5 } }),
      rule("floor", 3, { schemaVersion: 1, when: null, appliesTo: { all: true }, action: { type: "minimum", scope: "total", amount: { AUD: 10 } } }),
    ];
    const staged: StagedLine[] = [
      ...stagedFromLive(ctx).map((l) => (l.hubspotId === "102" ? { ...l, quantity: 25 } : l)),
      ...multiYearLines({ product: catalog.get("9003")!, years: 3, startDate: "2035-01-01", upliftPercent: 3, quantity: 1, newKey }),
    ];
    const stagedPricing = priceDeal("d1", stagedPricingInput(live, staged, catalog).input, rules, []);

    // What HubSpot holds after the push's create and update steps: new lines at their list price.
    const created = staged.filter((l) => !l.hubspotId);
    const afterPush = assembleDealContext({
      deal: { dealname: "Acme", deal_currency_code: "AUD" },
      company: null,
      contactIds: [],
      lineItems: [
        ...ctx.lineItems.map((li, i) => ({
          id: li.id!,
          properties: { ...(ctx.rawLineItems[i] as Record<string, string>), ...(li.id === "102" ? { quantity: "25", amount: "2250" } : {}) },
        })),
        ...created.map((l, i) => ({
          id: String(700 + i),
          properties: {
            name: l.name,
            hs_sku: "PLT",
            hs_product_id: "9003",
            quantity: "1",
            price: String(upliftedListPrice(50000, l.uplift)),
            amount: String(upliftedListPrice(50000, l.uplift)),
            recurringbillingfrequency: "annually",
            hs_recurring_billing_start_date: l.startDate!,
          },
        })),
      ],
    });
    const livePricing = priceDeal("d1", pricingInputFromContext(afterPush, new Map()), rules, []);

    expect(stagedPricing.totals).toEqual(livePricing.totals);
    const idOf = new Map(created.map((l, i) => [l.key, String(700 + i)]));
    const stagedRows = stagedPricing.lines.map((l) => [idOf.get(String(l.lineItemId)) ?? String(l.lineItemId), l.computedUnitPrice, l.computedAmount]);
    const liveRows = livePricing.lines.map((l) => [String(l.lineItemId), l.computedUnitPrice, l.computedAmount]);
    expect(stagedRows).toEqual(liveRows);
  });
});

describe("a rule-priced multi-year product keeps its uplift", () => {
  const ctx = liveContext();
  const live = pricingInputFromContext(ctx, new Map());
  const plt = (action: unknown) => rule("plt", 1, { schemaVersion: 1, when: null, appliesTo: { skus: ["PLT"] }, action });

  it("perUnit 10.01 on 100 units at 3%: Year 1 1,001.00; Year 2 unit 10.3103 -> 10.31, 1,031.00; Year 3 unit 10.619609 -> 10.62, 1,062.00", () => {
    const staged = multiYearLines({ product: catalog.get("9003")!, years: 3, startDate: "2035-01-01", upliftPercent: 3, quantity: 100, newKey });
    const pricing = priceDeal("d", stagedPricingInput(live, staged, catalog).input, [plt({ type: "perUnit", unitPrice: { AUD: 10.01 } })], []);
    const rows = pricing.lines.filter((l) => l.sku === "PLT").map((l) => [l.computedUnitPrice, l.computedAmount]);
    expect(rows).toEqual([[10.01, 1001], [10.31, 1031], [10.62, 1062]]);
    expect(pricing.lines.filter((l) => l.sku === "PLT")[2].appliedRules[0].trace).toContain("uplift 3% for year 3: unit 10.62 x 100 = 1062.00");
  });

  it("flat 100 on one unit at 3%: 100.00, 103.00, 106.09 (100 x 1.0609)", () => {
    const staged = multiYearLines({ product: catalog.get("9003")!, years: 3, startDate: "2035-01-01", upliftPercent: 3, quantity: 1, newKey });
    const pricing = priceDeal("d", stagedPricingInput(live, staged, catalog).input, [plt({ type: "flat", flatPrice: { AUD: 100 } })], []);
    expect(pricing.lines.filter((l) => l.sku === "PLT").map((l) => l.computedAmount)).toEqual([100, 103, 106.09]);
  });

  it("equals the reprice after the push, where the pushed lines carry their stored terms", () => {
    const rules = [plt({ type: "perUnit", unitPrice: { AUD: 10.01 } })];
    const staged = multiYearLines({ product: catalog.get("9003")!, years: 3, startDate: "2035-01-01", upliftPercent: 3, quantity: 100, newKey });
    const stagedPricing = priceDeal("d", stagedPricingInput(live, staged, catalog).input, rules, []);
    const afterPush = assembleDealContext({
      deal: { dealname: "Acme", deal_currency_code: "AUD" },
      company: null,
      contactIds: [],
      lineItems: staged.map((l, i) => ({
        id: String(700 + i),
        properties: { name: l.name, hs_sku: "PLT", hs_product_id: "9003", quantity: "100", price: String(upliftedListPrice(50000, l.uplift)), hs_recurring_billing_start_date: l.startDate! },
      })),
    });
    const terms = new Map(staged.map((l, i) => [String(700 + i), l.uplift!]));
    const livePricing = priceDeal("d", pricingInputFromContext(afterPush, new Map(), { entries: new Map(), terms }), rules, []);
    const rows = (p: typeof stagedPricing) => p.lines.filter((l) => l.sku === "PLT").map((l) => [l.computedUnitPrice, l.computedAmount]);
    expect(rows(livePricing)).toEqual([[10.01, 1001], [10.31, 1031], [10.62, 1062]]);
    expect(rows(stagedPricing)).toEqual(rows(livePricing));
  });
});
