import { describe, expect, it } from "vitest";
import {
  applyPricingToLineItems,
  computeInputHash,
  hubspotLineAmount,
  priceDeal,
  pricingInputFromContext,
  selectPriceUpdates,
  unpopulatedSourcesIn,
  validatePricingRuleInput,
  type DealPricingInput,
  type PinningOverride,
} from "./pricing";
import type { PricingRuleInput } from "./rules/types";
import { assembleDealContext } from "./context";
import { PRICING_TEMPLATES } from "@/components/settings/quoting/pricing-templates";
import { buildDocument } from "@/components/settings/quoting/pricing-form";

const rule = (id: string, priority: number, doc: unknown): PricingRuleInput => ({
  id,
  name: id,
  priority,
  active: true,
  rule_json: doc as PricingRuleInput["rule_json"],
});

// The ruleset the hand-computed golden numbers below are derived from.
const RULES = [
  rule("A", 10, { schemaVersion: 1, when: null, appliesTo: { skus: ["Seat-Prem-100"] }, action: { type: "flat", flatPrice: { GBP: 40000 } } }),
  rule("B", 20, { schemaVersion: 1, when: null, appliesTo: { skuPrefix: "Seat-" }, action: { type: "discount", percent: 10 } }),
  rule("C", 30, {
    schemaVersion: 1,
    when: null,
    appliesTo: { skuPrefix: "SRV-" },
    action: { type: "minimum", scope: "line", amount: { GBP: 6000, AUD: 35000, USD: 5000 } },
  }),
];

function dealInput(currency: string, lines: Array<[string, string, number, number?]>): DealPricingInput {
  const currentPriceById = new Map<string, number>();
  const lineItems = lines.map(([id, sku, price, quantity = 1]) => {
    currentPriceById.set(id, price);
    return { lineItemId: id, sku, name: sku, productId: "", quantity, listUnitPrice: price, recurringBillingPeriod: null };
  });
  return { currency, deal: { currency }, company: {}, lineItems, currentPriceById };
}

// Four fictional fixture deals (ids 1001-1004) and their hand-computed totals.
const FIXTURES: Array<{
  id: string;
  input: DealPricingInput;
  totals: { list: number; computed: number; discountAmount: number; discountPercent: number };
  prices: Record<string, number>;
}> = [
  {
    id: "1001",
    input: dealInput("GBP", [["L1", "Seat-Prem-100", 42000], ["L2", "SRV-Onboarding", 5000]]),
    totals: { list: 47000, computed: 42000, discountAmount: 5000, discountPercent: 10.64 },
    prices: { L1: 36000, L2: 6000 },
  },
  {
    id: "1002",
    input: dealInput("AUD", [["L1", "Seat-Pro-200", 28000], ["L2", "Seat-Addon-10", 9000]]),
    totals: { list: 37000, computed: 33300, discountAmount: 3700, discountPercent: 10 },
    prices: { L1: 25200, L2: 8100 },
  },
  {
    id: "1003",
    input: dealInput("USD", [["L1", "Seat-Std-50", 15000]]),
    totals: { list: 15000, computed: 13500, discountAmount: 1500, discountPercent: 10 },
    prices: { L1: 13500 },
  },
  {
    id: "1004",
    input: dealInput("AUD", [["L1", "Seat-Basic-25", 12000], ["L2", "SRV-CustomDev", 30000]]),
    totals: { list: 42000, computed: 45800, discountAmount: -3800, discountPercent: -9.05 },
    prices: { L1: 10800, L2: 35000 },
  },
];

describe("pricing golden fixtures", () => {
  for (const f of FIXTURES) {
    it(`fixture deal ${f.id} totals and line prices match the golden values`, () => {
      const pricing = priceDeal(f.id, f.input, RULES, []);
      expect(pricing.errors).toEqual([]);
      expect(pricing.unmatchedLines).toEqual([]);
      expect(pricing.totals).toMatchObject(f.totals);
      for (const line of pricing.lines) expect(line.computedUnitPrice).toBe(f.prices[String(line.lineItemId)]);
    });
  }
});

describe("reprice write selection", () => {
  it("a pinned line is never in the write batch even when it drifts", () => {
    const input = dealInput("USD", [["L1", "Seat-Std-50", 15000], ["L2", "Seat-Std-60", 10000]]);
    const pin: PinningOverride = { id: "o1", lineItemId: "L1", overridePrice: 12000, currency: "USD", reason: "negotiated" };
    const pricing = priceDeal("D1", input, RULES, [pin]);
    const l1 = pricing.lines.find((l) => l.lineItemId === "L1")!;
    expect(l1.overridden).toBe(true);
    expect(l1.computedUnitPrice).toBe(12000);
    expect(l1.drift).toBe(true);
    expect(selectPriceUpdates(pricing).map((u) => u.id)).toEqual(["L2"]);
  });

  it("when the only drift is on a pinned line there is nothing to write", () => {
    const input = dealInput("USD", [["L1", "Seat-Std-50", 13500]]);
    const pin: PinningOverride = { id: "o1", lineItemId: "L1", overridePrice: 9000, currency: "USD", reason: "x" };
    expect(selectPriceUpdates(priceDeal("D1", input, RULES, [pin]))).toEqual([]);
  });

  it("when every line already sits at its computed price there are zero writes", () => {
    const settled = dealInput("USD", [["L1", "Seat-Std-50", 13500]]);
    settled.lineItems[0].listUnitPrice = 15000;
    const pricing = priceDeal("D1", settled, [RULES[1]], []);
    expect(pricing.lines[0].computedUnitPrice).toBe(13500);
    expect(pricing.hasDrift).toBe(false);
    expect(selectPriceUpdates(pricing)).toEqual([]);
  });

  it("a non-positive quantity line is never written and prices are rounded to cents", () => {
    const flat = rule("F", 1, { schemaVersion: 1, when: null, appliesTo: { all: true }, action: { type: "flat", flatPrice: { USD: 10 } } });
    const input = dealInput("USD", [["L1", "X", 99, 3], ["L2", "Y", 99, 0]]);
    const updates = selectPriceUpdates(priceDeal("D1", input, [flat], []));
    expect(updates).toEqual([{ id: "L1", properties: { price: "3.33" } }]);
  });

  it("a non-USD deal reprices in the deal currency and a missing currency entry leaves the line unmatched", () => {
    const gbp = priceDeal("D1", dealInput("GBP", [["L1", "Seat-Prem-100", 42000]]), [RULES[0]], []);
    expect(gbp.currency).toBe("GBP");
    expect(gbp.lines[0].computedUnitPrice).toBe(40000);
    const usd = priceDeal("D1", dealInput("USD", [["L1", "Seat-Prem-100", 42000]]), [RULES[0]], []);
    expect(usd.lines[0].computedUnitPrice).toBe(42000);
    expect(selectPriceUpdates(usd)).toEqual([]);
  });
});

describe("override totals and hashing", () => {
  it("pinned lines restate the totals at the prices actually quoted", () => {
    const input = dealInput("USD", [["L1", "Seat-Std-50", 1000]]);
    const pin: PinningOverride = { id: "o1", lineItemId: "L1", overridePrice: 850, currency: "USD", reason: "x" };
    expect(priceDeal("D1", input, RULES, []).totals).toMatchObject({ computed: 900, discountAmount: 100, discountPercent: 10 });
    expect(priceDeal("D1", input, RULES, [pin]).totals).toMatchObject({ computed: 850, discountAmount: 150, discountPercent: 15 });
  });

  it("the input hash is stable for identical inputs and changes with a line price", () => {
    const a = dealInput("USD", [["L1", "Seat-Std-50", 15000]]);
    const b = dealInput("USD", [["L1", "Seat-Std-50", 15000]]);
    expect(computeInputHash(a, RULES)).toBe(computeInputHash(b, RULES));
    b.currentPriceById.set("L1", 14000);
    expect(computeInputHash(a, RULES)).not.toBe(computeInputHash(b, RULES));
  });
});

describe("rule input validation", () => {
  const doc = { schemaVersion: 1, when: null, appliesTo: { all: true }, action: { type: "discount", percent: 5 } };

  it("accepts a valid rule and normalizes defaults", () => {
    const { value, errors } = validatePricingRuleInput({ name: " Five off ", priority: "10", ruleJson: JSON.stringify(doc) });
    expect(errors).toEqual({});
    expect(value).toMatchObject({ name: "Five off", priority: 10, active: true, description: null });
  });

  it("reports field-named errors and refuses unpopulated condition sources", () => {
    expect(validatePricingRuleInput({ name: "", priority: 1.5, ruleJson: "{" }).errors).toMatchObject({
      name: expect.any(Array),
      priority: expect.any(Array),
      ruleJson: expect.any(Array),
    });
    const withContact = { ...doc, when: { op: "EQ", source: "contact", property: "x", value: "y" } };
    const { errors } = validatePricingRuleInput({ name: "n", priority: 1, ruleJson: withContact });
    expect(errors.ruleJson?.[0]).toMatch(/"contact"/);
    expect([...unpopulatedSourcesIn(withContact)]).toEqual(["contact"]);
  });
});

describe("money boundary", () => {
  const GRADUATED = rule("G", 10, {
    schemaVersion: 1,
    when: null,
    appliesTo: { skuPrefix: "Seat-" },
    action: {
      type: "tiered",
      mode: "graduated",
      tiers: [
        { upTo: 25, unitPrice: { GBP: 750 } },
        { upTo: null, unitPrice: { GBP: 690 } },
      ],
    },
  });

  it("rounds a graduated tier's unit price to cents and sells the line at that price times the quantity", () => {
    const pricing = priceDeal("d", dealInput("GBP", [["L1", "Seat-Pro-Tier", 750, 35]]), [GRADUATED], []);
    expect(pricing.lines[0].computedAmount).toBe(25650.1);
    expect(pricing.lines[0].computedUnitPrice).toBe(732.86);
    expect(pricing.totals.computed).toBe(25650.1);
  });

  it("never returns a sub-cent unit price or engine price", () => {
    const flat = rule("F", 10, { schemaVersion: 1, when: null, appliesTo: { skus: ["THIRDS"] }, action: { type: "flat", flatPrice: { GBP: 10 } } });
    const inputs = [...FIXTURES.map((f) => f.input), dealInput("GBP", [["T", "THIRDS", 4, 3], ["L1", "Seat-Pro-Tier", 750, 35]])];
    const pin: PinningOverride = { id: "o", lineItemId: "L1", overridePrice: 1, currency: "GBP", reason: "r" };
    for (const input of inputs) {
      for (const pricing of [priceDeal("d", input, [...RULES, flat, GRADUATED], []), priceDeal("d", input, [GRADUATED], [pin])]) {
        for (const line of pricing.lines) {
          expect(Math.round(line.computedUnitPrice * 100) / 100).toBe(line.computedUnitPrice);
          if (line.enginePrice !== undefined) expect(Math.round(line.enginePrice * 100) / 100).toBe(line.enginePrice);
        }
      }
    }
  });
});

describe("applyPricingToLineItems", () => {
  const item = (id: string, sku: string, price: number, quantity = 1) => ({
    id,
    sku,
    name: sku,
    productId: "",
    price,
    quantity,
    amount: price * quantity,
    recurringBillingPeriod: "annually",
  });
  const BASIC_FLAT = rule("BASIC", 10, { schemaVersion: 1, when: null, appliesTo: { skus: ["SEAT-BASIC"] }, action: { type: "flat", flatPrice: { EUR: 7500 } } });

  it("restates a pinned line at the override and a rule line at the rule price", () => {
    const items = [item("L1", "PLAT", 32500), item("L2", "SEAT-BASIC", 8750), item("L3", "HOST", 21250)];
    const input = dealInput("EUR", [["L1", "PLAT", 32500], ["L2", "SEAT-BASIC", 8750], ["L3", "HOST", 21250]]);
    const pin: PinningOverride = { id: "o", lineItemId: "L1", overridePrice: 25000, currency: "EUR", reason: "r" };
    const pricing = priceDeal("d", input, [BASIC_FLAT], [pin]);
    const priced = applyPricingToLineItems(items, pricing);
    expect(priced.map((li) => [li.price, li.amount])).toEqual([[25000, 25000], [7500, 7500], [21250, 21250]]);
    expect(priced.reduce((sum, li) => sum + li.amount, 0)).toBe(pricing.totals.computed);
  });

  it("prices a line at the cents price reprice writes, times the quantity", () => {
    const GRADUATED = rule("G", 10, {
      schemaVersion: 1,
      when: null,
      appliesTo: { skuPrefix: "Seat-" },
      action: { type: "tiered", mode: "graduated", tiers: [{ upTo: 25, unitPrice: { GBP: 750 } }, { upTo: null, unitPrice: { GBP: 690 } }] },
    });
    const pricing = priceDeal("d", dealInput("GBP", [["L1", "Seat-Pro-Tier", 750, 35]]), [GRADUATED], []);
    expect(applyPricingToLineItems([item("L1", "Seat-Pro-Tier", 750, 35)], pricing)[0]).toMatchObject({ price: 732.86, amount: 25650.1 });
  });

  it("leaves a cross-currency pin and an unpriced line at their HubSpot values and tags only the pin with its unapplied price", () => {
    const hubspotAmount = { ...item("L2", "Other", 50, 2), amount: 90 };
    const pin: PinningOverride = { id: "o", lineItemId: "L1", overridePrice: 1, currency: "USD", reason: "r" };
    const pricing = priceDeal("d", dealInput("EUR", [["L1", "Seat-A", 100], ["L2", "Other", 50, 2]]), [], [pin]);
    const [pinned, other] = applyPricingToLineItems([item("L1", "Seat-A", 100), hubspotAmount], pricing);
    expect(pinned).toEqual({ ...item("L1", "Seat-A", 100), currencyMismatchPin: { unitPrice: 1, currency: "USD" } });
    expect(other).toEqual(hubspotAmount);
  });
});


describe("a line that carries a HubSpot-side discount", () => {
  const perUnit = (sku: string, usd: number) =>
    rule(`P-${sku}`, 1, { schemaVersion: 1, when: null, appliesTo: { skus: [sku] }, action: { type: "perUnit", unitPrice: { USD: usd } } });

  function discounted(lines: Array<{ id: string; sku: string; price: number; quantity: number; discountPercent?: number; discountPerUnit?: number }>): DealPricingInput {
    const currentPriceById = new Map<string, number>();
    const currentAmountById = new Map<string, number>();
    const lineItems = lines.map((l) => {
      currentPriceById.set(l.id, l.price);
      currentAmountById.set(l.id, hubspotLineAmount(l.price, l.quantity, l));
      return { lineItemId: l.id, sku: l.sku, name: l.sku, productId: "", quantity: l.quantity, listUnitPrice: l.price, recurringBillingPeriod: null, discountPercent: l.discountPercent, discountPerUnit: l.discountPerUnit };
    });
    return { currency: "USD", deal: { currency: "USD" }, company: {}, lineItems, currentPriceById, currentAmountById };
  }

  it("computes the HubSpot amount as price x quantity less a percentage, then a flat amount per unit, never below zero", () => {
    expect(hubspotLineAmount(100, 3)).toBe(300);
    expect(hubspotLineAmount(100, 3, { discountPercent: 10 })).toBe(270);
    expect(hubspotLineAmount(40, 4, { discountPerUnit: 5 })).toBe(140);
    expect(hubspotLineAmount(10, 2, { discountPerUnit: 50 })).toBe(0);
    expect(hubspotLineAmount(10, 2, { discountPercent: 150 })).toBe(0);
  });

  it("shows a repriced line at the amount HubSpot will hold after the write, in the lines, the totals and the document items", () => {
    const input = discounted([{ id: "L1", sku: "HD", price: 100, quantity: 3, discountPercent: 10 }]);
    const pricing = priceDeal("D1", input, [perUnit("HD", 80)], []);
    const [line] = pricing.lines;
    expect(line.computedUnitPrice).toBe(80);
    expect(line.computedAmount).toBe(216);
    expect(line.discountPercent).toBe(28);
    expect(pricing.totals).toMatchObject({ list: 300, computed: 216, discountAmount: 84, discountPercent: 28 });
    expect(selectPriceUpdates(pricing)).toEqual([{ id: "L1", properties: { price: "80" } }]);
    const items = applyPricingToLineItems([{ id: "L1", sku: "HD", name: "HD", productId: "", amount: 270, quantity: 3, price: 100, recurringBillingPeriod: null }], pricing);
    expect(items[0]).toMatchObject({ price: 80, amount: 216 });
  });

  it("applies a flat per-unit HubSpot discount to a repriced line and to a pinned line, and leaves an untouched line at HubSpot's amount", () => {
    const input = discounted([
      { id: "L1", sku: "HF", price: 50, quantity: 4, discountPerUnit: 5 },
      { id: "L2", sku: "HP", price: 200, quantity: 2, discountPercent: 10 },
      { id: "L3", sku: "HU", price: 20, quantity: 5, discountPercent: 25 },
    ]);
    const pin: PinningOverride = { id: "o1", lineItemId: "L2", overridePrice: 150, currency: "USD", reason: "negotiated" };
    const pricing = priceDeal("D1", input, [perUnit("HF", 40)], [pin]);
    expect(pricing.lines.map((l) => [l.lineItemId, l.computedAmount])).toEqual([["L1", 140], ["L2", 270], ["L3", 75]]);
    expect(pricing.totals.computed).toBe(485);
  });

  it("falls back to the discounted amount when HubSpot's own line amount is not supplied", () => {
    const input = discounted([{ id: "L1", sku: "HU", price: 20, quantity: 5, discountPercent: 25 }]);
    delete input.currentAmountById;
    expect(priceDeal("D1", input, [], []).lines[0].computedAmount).toBe(75);
  });

  it("changes the input hash when a line discount changes", () => {
    const base = discounted([{ id: "L1", sku: "HD", price: 100, quantity: 3, discountPercent: 10 }]);
    const other = discounted([{ id: "L1", sku: "HD", price: 100, quantity: 3, discountPercent: 20 }]);
    expect(computeInputHash(base, [])).not.toBe(computeInputHash(other, []));
  });
});

describe("TOTAL_GT reads the deal's list line amounts", () => {
  const tenOffWhen = (when: unknown) =>
    rule("vol", 2, { schemaVersion: 1, when, appliesTo: { all: true }, action: { type: "discount", percent: 10 } });
  // List: LIC 150 x 120 = 18,000.00 plus SRV 1 x 5,000 = 5,000.00, so 23,000.00.
  const deal = () => dealInput("USD", [["L1", "LIC", 120, 150], ["L2", "SRV", 5000, 1]]);

  it("fires above the threshold: 23,000 > 1,000, so LIC 120 -> 108 and SRV 5,000 -> 4,500, total 20,700", () => {
    const pricing = priceDeal("D", deal(), [tenOffWhen({ op: "TOTAL_GT", value: 1000 })], []);
    expect(pricing.lines.map((l) => [l.computedUnitPrice, l.computedAmount])).toEqual([[108, 16200], [4500, 4500]]);
    expect(pricing.totals.computed).toBe(20700);
  });

  it("is strict at the boundary: 23,000 is not > 23,000, but is > 22,999.99", () => {
    expect(priceDeal("D", deal(), [tenOffWhen({ op: "TOTAL_GT", value: 23000 })], []).totals.computed).toBe(23000);
    expect(priceDeal("D", deal(), [tenOffWhen({ op: "TOTAL_GT", value: 22999.99 })], []).totals.computed).toBe(20700);
  });

  it("compares list amounts before any rule applies: a flat 100 on SRV still leaves the list at 23,000 > 20,000", () => {
    const flatSrv = rule("flat", 1, { schemaVersion: 1, when: null, appliesTo: { skus: ["SRV"] }, action: { type: "flat", flatPrice: { USD: 100 } } });
    // After the flat the lines would sum to 18,100, under 20,000; the list is 23,000.
    // LIC: 18,000 x 0.9 = 16,200; SRV: flat 100 x 0.9 = 90.
    const pricing = priceDeal("D", deal(), [flatSrv, tenOffWhen({ op: "TOTAL_GT", value: 20000 })], []);
    expect(pricing.lines.map((l) => l.computedAmount)).toEqual([16200, 90]);
  });

  it("uses a line's exact list line amount when set: 57,940.00, not 965.67 x 60 = 57,940.20", () => {
    const input = dealInput("USD", [["B1", "USR", 965.67, 60]]);
    input.lineItems[0].listLineAmount = 57940;
    const below = priceDeal("D", input, [tenOffWhen({ op: "TOTAL_GT", value: 57940.1 })], []);
    expect(below.lines[0].appliedRules).toEqual([]);
    const above = priceDeal("D", input, [tenOffWhen({ op: "TOTAL_GT", value: 57939.99 })], []);
    // 57,940.00 x 0.9 = 52,146.00; / 60 = 869.10 per unit.
    expect(above.lines[0].computedUnitPrice).toBe(869.1);
  });

  it("the shipped volume-discount template (10% over 50,000) fires on a 60,000 deal and not on a 40,000 deal", () => {
    const template = PRICING_TEMPLATES.find((t) => t.id === "volume-discount")!;
    const { doc, errors } = buildDocument(template.form());
    expect(errors).toEqual([]);
    const volume = rule("volume-discount", template.priority, doc);
    // 60,000 = 2 x 30,000 > 50,000: 30,000 x 0.9 = 27,000 per unit, 54,000 in total.
    const large = priceDeal("D", dealInput("USD", [["L1", "PLT", 30000, 2]]), [volume], []);
    expect(large.lines[0].computedUnitPrice).toBe(27000);
    expect(large.totals.computed).toBe(54000);
    // 40,000 is not > 50,000: unchanged.
    const small = priceDeal("D", dealInput("USD", [["L1", "PLT", 20000, 2]]), [volume], []);
    expect(small.totals.computed).toBe(40000);
    expect(small.unmatchedLines).toEqual(["L1"]);
  });
});

describe("a rule's price action keeps a pushed line's multi-year uplift", () => {
  const seat = rule("seat", 1, { schemaVersion: 1, when: null, appliesTo: { skus: ["SEAT"] }, action: { type: "perUnit", unitPrice: { USD: 10.01 } } });
  const pushed = (price: number, terms: { percent: number; year: number } | null) =>
    pricingInputFromContext(
      assembleDealContext({
        deal: { deal_currency_code: "USD" },
        company: null,
        contactIds: [],
        lineItems: [{ id: "9", properties: { name: "Seats", hs_sku: "SEAT", hs_product_id: "P-SEAT", quantity: "100", price: String(price), amount: String(price * 100) } }],
      }),
      new Map(),
      { entries: new Map(), terms: new Map(terms ? [["9", terms]] : []) }
    );

  it("Year 2 at 3%: unit 10.01 x 1.03 = 10.3103 -> 10.31, line 10.31 x 100 = 1,031.00 (not 1,001.00 x 1.03 = 1,031.03)", () => {
    const pricing = priceDeal("D", pushed(10.31, { percent: 3, year: 1 }), [seat], []);
    expect(pricing.lines[0]).toMatchObject({ computedUnitPrice: 10.31, computedAmount: 1031, drift: false });
    expect(pricing.lines[0].appliedRules[0].trace).toContain("uplift 3% for year 2: unit 10.31 x 100 = 1031.00");
  });

  it("Year 3 at 3%: unit 10.01 x 1.0609 = 10.619609 -> 10.62, line 1,062.00", () => {
    const pricing = priceDeal("D", pushed(10.62, { percent: 3, year: 2 }), [seat], []);
    expect(pricing.lines[0]).toMatchObject({ computedUnitPrice: 10.62, computedAmount: 1062, drift: false });
  });

  it("Year 1 (year index 0) and a line without terms price at the rule's 10.01 x 100 = 1,001.00", () => {
    expect(priceDeal("D", pushed(10.01, { percent: 3, year: 0 }), [seat], []).lines[0]).toMatchObject({ computedUnitPrice: 10.01, computedAmount: 1001 });
    expect(priceDeal("D", pushed(10.01, null), [seat], []).lines[0]).toMatchObject({ computedUnitPrice: 10.01, computedAmount: 1001 });
  });

  it("changes the input hash when a line's terms change", () => {
    expect(computeInputHash(pushed(10.31, { percent: 3, year: 1 }), [seat])).not.toBe(computeInputHash(pushed(10.31, { percent: 3, year: 2 }), [seat]));
  });
});

