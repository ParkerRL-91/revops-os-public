import { describe, expect, it } from "vitest";
import { assembleDealContext } from "./context";
import { priceDeal, pricingInputFromContext } from "./pricing";
import { stagedFromLive, stagedPricingInput, type CatalogEntry, type StagedLine } from "./staged-lines";
import { summarizeStagedPricing } from "./staged-pricing";

const ctx = assembleDealContext({
  deal: { deal_currency_code: "AUD" },
  company: null,
  contactIds: [],
  lineItems: [{ id: "102", properties: { name: "Users", hs_sku: "USR", hs_product_id: "9002", quantity: "10", price: "100", amount: "900", hs_discount_percentage: "10" } }],
});
const catalog = new Map<string, CatalogEntry>([
  ["9003", { id: "9003", name: "Platform Fee", sku: "PLT", listPrice: 50000, recurringBillingFrequency: "annually", billingPeriod: "P12M" }],
]);
const staged: StagedLine[] = [
  ...stagedFromLive(ctx),
  { key: "n1", hubspotId: null, productId: "9003", sku: "PLT", name: "Platform Fee", quantity: 2, startDate: null, uplift: null, baseline: null, removed: false },
];

describe("summarizeStagedPricing", () => {
  it("maps each priced line back to its staged key, with the rules that priced it", () => {
    const { input, problems } = stagedPricingInput(pricingInputFromContext(ctx, new Map()), staged, catalog);
    const rule = { id: "r", name: "Ten off", priority: 1, active: true, rule_json: { schemaVersion: 1, when: null, appliesTo: { all: true }, action: { type: "discount", percent: 10 } } } as never;
    const result = summarizeStagedPricing(staged, input, priceDeal("d", input, [rule], []), problems);
    expect(result.lines.map((l) => [l.key, l.listUnitPrice, l.unitPrice, l.amount])).toEqual([
      ["hs_102", 100, 90, 810],
      ["n1", 50000, 45000, 90000],
    ]);
    expect(result.lines[1].appliedRules.map((r) => r.name)).toEqual(["Ten off"]);
    expect(result.totals.computed).toBe(90810);
  });

  it("with pricing off, shows HubSpot's price and amount and the catalog price, with no rules", () => {
    const { input, problems } = stagedPricingInput(pricingInputFromContext(ctx, new Map()), staged, catalog);
    const result = summarizeStagedPricing(staged, input, null, problems);
    expect(result.lines.map((l) => [l.key, l.unitPrice, l.amount, l.appliedRules.length])).toEqual([
      ["hs_102", 100, 900, 0],
      ["n1", 50000, 100000, 0],
    ]);
    expect(result.totals).toEqual({ list: 101000, computed: 100900, discountAmount: 100 });
  });
});

describe("a flat price HubSpot cannot hold to the cent", () => {
  const flat = { id: "f", name: "Flat platform", priority: 1, active: true, rule_json: { schemaVersion: 1, when: null, appliesTo: { skus: ["PLT"] }, action: { type: "flat", flatPrice: { AUD: 100 } } } } as never;
  const withQuantity = (quantity: number): StagedLine[] => [{ ...staged[1], quantity }];

  it("flat 100.00 on 3 units: HubSpot holds 33.33 x 3 = 99.99, 0.01 under, and says so without changing the price", () => {
    const lines = withQuantity(3);
    const { input, problems } = stagedPricingInput(pricingInputFromContext(ctx, new Map()), lines, catalog);
    const result = summarizeStagedPricing(lines, input, priceDeal("d", input, [flat], []), problems);
    expect(result.lines.map((l) => [l.key, l.unitPrice, l.amount])).toEqual([["n1", 33.33, 99.99]]);
    expect(result.problems).toEqual([]);
    expect(result.notices).toHaveLength(1);
    expect(result.notices[0].key).toBe("n1");
    expect(result.notices[0].message).toContain("99.99, 0.01 under the 100.00 flat price");
  });

  it("flat 100.00 on 4 units divides to 25.00 exactly, so there is no notice", () => {
    const lines = withQuantity(4);
    const { input, problems } = stagedPricingInput(pricingInputFromContext(ctx, new Map()), lines, catalog);
    const result = summarizeStagedPricing(lines, input, priceDeal("d", input, [flat], []), problems);
    expect(result.lines[0].amount).toBe(100);
    expect(result.notices).toEqual([]);
  });
});

