/**
 * Rounding: cents at every money boundary. The evaluator works in integer cents; priceDeal
 * is the boundary that turns its output into unit prices reprice writes; applyPricingToLineItems
 * and buildRenderedTable are what the document shows. The figures must agree to the cent, minimums
 * must survive the rounding, and sums over 50+ lines must not drift.
 */
import { describe, expect, it } from "vitest";
import { applyPricingToLineItems, priceDeal, selectPriceUpdates, type DealPricingInput, type PinningOverride } from "../pricing";
import { buildRenderedTable, formatAmount, sumMoney } from "../render-doc";
import { evaluateTriggers } from "../approval-shared";
import { defaultColumnConfig } from "../templates";
import type { QuotingLineItem } from "../types";
import { ctxOf, line, priceChecked, rule, toCents } from "./support";
import type { PricingRuleInput } from "../rules/types";

interface HsLine {
  id: string;
  sku: string;
  price: number;
  quantity: number;
  /** HubSpot's amount; defaults to price x quantity. */
  amount?: number;
  period?: string | null;
}

function scenario(currency: string, lines: HsLine[]): { input: DealPricingInput; items: QuotingLineItem[] } {
  const items: QuotingLineItem[] = lines.map((l) => ({
    id: l.id,
    sku: l.sku,
    name: l.sku,
    productId: `p-${l.sku}`,
    price: l.price,
    quantity: l.quantity,
    amount: l.amount ?? Math.round(l.price * l.quantity * 100) / 100,
    recurringBillingPeriod: l.period ?? null,
  }));
  return {
    items,
    input: {
      currency,
      deal: { currency },
      company: {},
      lineItems: lines.map((l) => ({
        lineItemId: l.id,
        sku: l.sku,
        name: l.sku,
        productId: `p-${l.sku}`,
        quantity: l.quantity,
        listUnitPrice: l.price,
        recurringBillingPeriod: l.period ?? null,
      })),
      currentPriceById: new Map(lines.map((l) => [l.id, l.price])),
      currentAmountById: new Map(items.map((i) => [i.id!, i.amount])),
    },
  };
}

const sumCents = (items: QuotingLineItem[]) => items.reduce((s, i) => s + toCents(i.amount), 0);

/** The preview total, the rendered line amounts and the rendered total, all in cents. */
function consistency(currency: string, lines: HsLine[], rules: PricingRuleInput[], pins: PinningOverride[] = []) {
  const { input, items } = scenario(currency, lines);
  const pricing = priceDeal("D", input, rules, pins);
  const quoted = applyPricingToLineItems(items, pricing);
  const table = buildRenderedTable(quoted, defaultColumnConfig(), currency);
  return { pricing, quoted, preview: toCents(pricing.totals.computed), document: sumCents(quoted), table };
}

const GRADUATED_GBP = rule("g", 10, { skuPrefix: "Seat-" }, {
  type: "tiered",
  mode: "graduated",
  tiers: [{ upTo: 25, unitPrice: { GBP: 750 } }, { upTo: null, unitPrice: { GBP: 690 } }],
});

describe("the money boundary: preview, document and reprice agree to the cent", () => {
  const CASES: Array<[string, string, HsLine[], PricingRuleInput[], PinningOverride[]]> = [
    ["graduated unit price 732.8571", "GBP", [{ id: "L1", sku: "Seat-Pro-Tier", price: 750, quantity: 35 }], [GRADUATED_GBP], []],
    [
      "a flat price spread over a quantity of 3",
      "USD",
      [{ id: "L1", sku: "Seat-A", price: 10, quantity: 3 }],
      [rule("f", 1, { all: true }, { type: "flat", flatPrice: { USD: 100 } })],
      [],
    ],
    [
      "a line no rule touches keeps a HubSpot-side discount",
      "GBP",
      [
        { id: "L1", sku: "Seat-Pro-Tier", price: 750, quantity: 35 },
        { id: "L2", sku: "IMPL", price: 15999, quantity: 1, amount: 7999.5 },
      ],
      [rule("g", 10, { skus: ["Seat-Pro-Tier"] }, (GRADUATED_GBP.rule_json as unknown as { action: Record<string, unknown> }).action)],
      [],
    ],
    [
      "a percent discount on a quantity of 7",
      "AUD",
      [{ id: "L1", sku: "Seat-A", price: 13.33, quantity: 7 }, { id: "L2", sku: "SRV-B", price: 99.99, quantity: 3 }],
      [rule("p", 1, { all: true }, { type: "discount", percent: 17.5 })],
      [],
    ],
    [
      "a same-currency pin beside a rule-priced line",
      "EUR",
      [{ id: "L1", sku: "PLAT", price: 32500, quantity: 1 }, { id: "L2", sku: "SEAT-BASIC", price: 8750, quantity: 3 }],
      [rule("basic", 1, { skus: ["SEAT-BASIC"] }, { type: "flat", flatPrice: { EUR: 7500 } })],
      [{ id: "o", lineItemId: "L1", overridePrice: 25000, currency: "EUR", reason: "r" }],
    ],
    [
      "a cross-currency pin is shown at HubSpot's values and counted at them",
      "EUR",
      [{ id: "L1", sku: "Seat-A", price: 1000, quantity: 2, amount: 1900 }, { id: "L2", sku: "SRV", price: 500, quantity: 1 }],
      [rule("p", 1, { all: true }, { type: "discount", percent: 10 })],
      [{ id: "o", lineItemId: "L1", overridePrice: 700, currency: "USD", reason: "r" }],
    ],
    [
      "a flat rule on a quantity-0 line, which reprice never writes",
      "USD",
      [{ id: "L1", sku: "Seat-A", price: 10, quantity: 0 }, { id: "L2", sku: "Seat-B", price: 10, quantity: 1 }],
      [rule("f", 1, { all: true }, { type: "flat", flatPrice: { USD: 500 } })],
      [],
    ],
  ];

  it.each(CASES)("%s", (_label, currency, lines, rules, pins) => {
    const { pricing, quoted, preview, document, table } = consistency(currency, lines, rules, pins);
    expect(preview).toBe(document);
    expect(table.totalFormatted).toBe(formatAmount(document / 100, currency));
    // Each preview line amount is what the document shows for it.
    for (const l of pricing.lines) {
      expect(toCents(l.computedAmount), String(l.lineItemId)).toBe(toCents(quoted.find((q) => q.id === l.lineItemId)!.amount));
    }
    // A line reprice writes lands at exactly the document's unit price.
    for (const u of selectPriceUpdates(pricing)) {
      expect(Number(u.properties.price)).toBe(quoted.find((q) => q.id === u.id)!.price);
    }
  });

  it("the graduated line is sold at 732.86 x 35 = 25,650.10 in the preview, the document and the write", () => {
    const { pricing, quoted } = consistency("GBP", CASES[0][2], [GRADUATED_GBP]);
    expect(pricing.lines[0]).toMatchObject({ computedUnitPrice: 732.86, computedAmount: 25650.1 });
    expect(pricing.totals.computed).toBe(25650.1);
    expect(quoted[0]).toMatchObject({ price: 732.86, amount: 25650.1 });
    expect(selectPriceUpdates(pricing)).toEqual([{ id: "L1", properties: { price: "732.86" } }]);
  });
});

describe("minimums survive rounding the unit price to cents", () => {
  it("a line minimum of 250 on a quantity of 30 is never sold at 8.33 x 30 = 249.90", () => {
    const rules = [rule("min", 1, { all: true }, { type: "minimum", scope: "line", amount: { USD: 250 } })];
    const { pricing, quoted, preview, document } = consistency("USD", [{ id: "L1", sku: "S", price: 5, quantity: 30 }], rules);
    expect(preview).toBe(document);
    expect(toCents(quoted[0].amount)).toBeGreaterThanOrEqual(25000);
    expect(quoted[0].price).toBe(8.34);
    expect(pricing.lines[0].computedUnitPrice).toBe(8.34);
  });

  it("a total minimum apportioned over awkward quantities is still met on the document", () => {
    const rules = [rule("floor", 1, { all: true }, { type: "minimum", scope: "total", amount: { USD: 1000 } })];
    const lines = [
      { id: "L1", sku: "A", price: 1.07, quantity: 7 },
      { id: "L2", sku: "B", price: 3.33, quantity: 13 },
      { id: "L3", sku: "C", price: 0.99, quantity: 29 },
    ];
    const { preview, document } = consistency("USD", lines, rules);
    expect(preview).toBe(document);
    expect(document).toBeGreaterThanOrEqual(100000);
    // Never more than half a cent per unit above the floor.
    expect(document - 100000).toBeLessThanOrEqual(7 + 13 + 29);
  });

  it("an engine price that is already whole cents per unit is not lifted", () => {
    const rules = [rule("min", 1, { all: true }, { type: "minimum", scope: "line", amount: { USD: 300 } })];
    const { quoted } = consistency("USD", [{ id: "L1", sku: "S", price: 5, quantity: 30 }], rules);
    expect(quoted[0]).toMatchObject({ price: 10, amount: 300 });
  });
});

describe("no float drift across 50+ lines", () => {
  const PRICES = [19.99, 0.1, 33.33, 1234.56, 0.07, 9.95];
  const many = Array.from({ length: 60 }, (_, i) => ({ id: `L${i}`, sku: `S-${i}`, price: PRICES[i % PRICES.length], quantity: (i % 5) + 1 }));

  it("the evaluator's totals equal the exact cent sum of its lines", () => {
    const ctx = ctxOf("USD", many.map((l) => line(l.id, l.sku, l.quantity, l.price)));
    const rules = [rule("p", 1, { all: true }, { type: "discount", percent: 3.3 })];
    const result = priceChecked(rules, ctx);
    // By hand, list cents x 0.967 rounded half-up once (pricing.ts rule 5):
    //   L0 19.99 x 1 = 1999 -> 1933.033 -> 1933;   L1 0.10 x 2 = 20 -> 19.34 -> 19;
    //   L2 33.33 x 3 = 9999 -> 9669.033 -> 9669;   L3 1234.56 x 4 = 493824 -> 477527.808 -> 477528;
    //   L4 0.07 x 5 = 35 -> 33.845 -> 34;          L5 9.95 x 1 = 995 -> 962.165 -> 962.
    expect(result.lines.slice(0, 6).map((l) => toCents(l.computedAmount))).toEqual([1933, 19, 9669, 477528, 34, 962]);
    const lineCents = result.lines.reduce((s, l) => s + toCents(l.computedAmount), 0);
    expect(toCents(result.totals.computed)).toBe(lineCents);
    expect(Number.isInteger(result.totals.computed * 100) || Math.abs(result.totals.computed * 100 - lineCents) < 1e-6).toBe(true);
  });

  it("the preview, the document and the rendered total agree on 60 lines priced by stacked rules", () => {
    const rules = [
      rule("p", 1, { all: true }, { type: "discount", percent: 12.5 }),
      rule("a", 2, { skuPrefix: "S-1" }, { type: "discount", amount: { USD: 0.33 } }),
      rule("t", 3, { all: true }, { type: "minimum", scope: "total", amount: { USD: 25000.01 } }),
    ];
    const { preview, document, table } = consistency("USD", many, rules);
    expect(preview).toBe(document);
    expect(document).toBeGreaterThanOrEqual(2500001);
    expect(table.totalFormatted).toBe(formatAmount(document / 100, "USD"));
  });

  it("the rendered total and the approval threshold read the cent sum of 60 untouched lines, not a float sum", () => {
    const { items } = scenario("USD", Array.from({ length: 60 }, (_, i) => ({ id: `L${i}`, sku: "S", price: [19.99, 0.1, 33.33, 1234.56][i % 4], quantity: 1 })));
    const exact = sumCents(items);
    expect(exact).toBe(1931970);
    expect(items.reduce((s, i) => s + i.amount, 0)).not.toBe(exact / 100);
    expect(sumMoney(items.map((i) => i.amount))).toBe(19319.7);
    expect(buildRenderedTable(items, defaultColumnConfig(), "USD").totalFormatted).toBe(formatAmount(19319.7, "USD"));
    // A quote exactly at the threshold does not trip the strict "over the threshold" trigger.
    const config = { configured: true, requireApprovalAlways: false, requireApprovalOnOverride: false, thresholdAmount: 19319.7, chain: [{ kind: "user" as const, approverUserId: "u", label: "A" }] };
    expect(evaluateTriggers(config, { amount: sumMoney(items.map((i) => i.amount)), hasOverride: false }).required).toBe(false);
  });
});
