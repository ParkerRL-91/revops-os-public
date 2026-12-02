/**
 * Multi-currency: USD, GBP, AUD and EUR on one rule set, a deal currency no rule configures
 * (fails closed with the currency_not_configured trace, per money field), a mixed-currency rule set,
 * and a cross-currency price override at the money boundary (priceDeal).
 */
import { describe, expect, it } from "vitest";
import { CURRENCY_NOT_CONFIGURED } from "../rules/pricing";
import { priceDeal, type DealPricingInput } from "../pricing";
import { centsById, ctxOf, line, priceChecked, rule, toCents } from "./support";

const LINES = [line("SEAT", "SEAT-1", 12, 10), line("PLAT", "PLAT-1", 1, 1000), line("SVC", "SVC-1", 2, 150)];

const FULL = [
  rule("seat", 10, { skuPrefix: "SEAT-" }, {
    type: "tiered",
    mode: "graduated",
    tiers: [
      { upTo: 10, unitPrice: { USD: 50, GBP: 40, AUD: 65, EUR: 45 } },
      { upTo: null, unitPrice: { USD: 30, GBP: 24, AUD: 39.5, EUR: 27.25 } },
    ],
  }),
  rule("plat", 20, { skus: ["PLAT-1"] }, { type: "flat", flatPrice: { USD: 9000, GBP: 7200, AUD: 12000, EUR: 8300.5 } }),
  rule("pct", 30, { all: true }, { type: "discount", percent: 10 }),
  rule("amt", 40, { skus: ["PLAT-1"] }, { type: "discount", amount: { USD: 100, GBP: 80, AUD: 130, EUR: 90 } }),
  rule("svcmin", 50, { skuPrefix: "SVC-" }, { type: "minimum", scope: "line", amount: { USD: 500, GBP: 400, AUD: 650, EUR: 450 } }),
  rule("total", 60, { all: true }, { type: "minimum", scope: "total", amount: { USD: 12000, GBP: 9000, AUD: 13000, EUR: 11000 } }),
];

describe("multi-currency pricing", () => {
  // SEAT: 10 x r1 + 2 x r2, then -10%. PLAT: flat, -10%, -amt. SVC: list 300 -10% = 270, floored to the minimum.
  const EXPECTED: Record<string, { lines: Record<string, number>; total: number }> = {
    // USD: SEAT 560 -> 504; PLAT 9000 -> 8100 - 100 = 8000; SVC 270 -> 500. Sum 9004 < 12000 -> topped up.
    USD: { lines: { SEAT: 67170, PLAT: 1066192, SVC: 66638 }, total: 1200000 },
    // GBP: SEAT 448 -> 403.20; PLAT 7200 -> 6480 - 80 = 6400; SVC 270 -> 400. Sum 7203.20 < 9000.
    GBP: { lines: { SEAT: 50377, PLAT: 799644, SVC: 49979 }, total: 900000 },
    // AUD: SEAT 729 -> 656.10; PLAT 12000 -> 10800 - 130 = 10670; SVC 270 -> 650. Sum 11976.10 < 13000.
    AUD: { lines: { SEAT: 71219, PLAT: 1158223, SVC: 70558 }, total: 1300000 },
    // EUR: SEAT 504.50 -> 454.05; PLAT 8300.50 -> 7470.45 - 90 = 7380.45; SVC 270 -> 450. Sum 8284.50 < 11000.
    EUR: { lines: { SEAT: 60287, PLAT: 979961, SVC: 59752 }, total: 1100000 },
  };

  it.each(Object.keys(EXPECTED))("prices a %s deal from that currency's money only", (currency) => {
    const result = priceChecked(FULL, ctxOf(currency, LINES));
    expect(centsById(result)).toEqual(EXPECTED[currency].lines);
    expect(toCents(result.totals.computed)).toBe(EXPECTED[currency].total);
    expect(JSON.stringify(result.lines)).not.toContain(CURRENCY_NOT_CONFIGURED);
  });

  it("before the total floor, each currency matches the hand-computed per-line figures", () => {
    const noFloor = FULL.filter((r) => r.id !== "total");
    const want: Record<string, Record<string, number>> = {
      USD: { SEAT: 50400, PLAT: 800000, SVC: 50000 },
      GBP: { SEAT: 40320, PLAT: 640000, SVC: 40000 },
      AUD: { SEAT: 65610, PLAT: 1067000, SVC: 65000 },
      EUR: { SEAT: 45405, PLAT: 738045, SVC: 45000 },
    };
    for (const [currency, lines] of Object.entries(want)) {
      const result = priceChecked(noFloor, ctxOf(currency, LINES));
      expect(centsById(result), currency).toEqual(lines);
    }
  });

  it("reads a lower-case deal currency as its ISO code and defaults a missing one to USD", () => {
    expect(centsById(priceChecked(FULL, ctxOf("gbp", LINES)))).toEqual(EXPECTED.GBP.lines);
    const noCurrency = { deal: {}, company: {}, lineItems: LINES };
    const result = priceChecked(FULL, noCurrency);
    expect(centsById(result)).toEqual(EXPECTED.USD.lines);
  });

  it("fails closed for a currency no rule configures: price, amount discount and minimums decline with the trace, percent still applies", () => {
    const result = priceChecked(FULL, ctxOf("JPY", LINES));
    // Only the currency-neutral 10% fires: SEAT 120 -> 108, PLAT 1000 -> 900, SVC 300 -> 270.
    expect(centsById(result)).toEqual({ SEAT: 10800, PLAT: 90000, SVC: 27000 });
    expect(result.totals.computed).toBe(1278);
    const traces = (id: string) => result.lines.find((l) => l.lineItemId === id)!.appliedRules.flatMap((r) => r.trace);
    expect(traces("SEAT")).toContain(`${CURRENCY_NOT_CONFIGURED}: no JPY price configured; rule not applied`);
    expect(traces("PLAT")).toContain(`${CURRENCY_NOT_CONFIGURED}: no JPY price configured; rule not applied`);
    expect(traces("PLAT")).toContain(`${CURRENCY_NOT_CONFIGURED}: no JPY discount configured; rule not applied`);
    expect(traces("SVC")).toContain(`${CURRENCY_NOT_CONFIGURED}: no JPY minimum configured; rule not applied`);
    expect(traces("SVC").filter((t) => t.startsWith(CURRENCY_NOT_CONFIGURED))).toHaveLength(2);
  });

  it("leaves a line unmatched at list price when its only rule lacks the deal currency", () => {
    const only = [rule("plat", 1, { skus: ["PLAT-1"] }, { type: "flat", flatPrice: { USD: 9000 } })];
    const result = priceChecked(only, ctxOf("EUR", LINES));
    expect(result.unmatchedLines).toEqual(["SEAT", "PLAT", "SVC"]);
    expect(result.totals.computed).toBe(result.totals.list);
  });

  it("applies a mixed-currency rule set per field: each rule fires only where its money has the deal currency", () => {
    const mixed = [
      rule("usdPrice", 10, { all: true }, { type: "perUnit", unitPrice: { USD: 100, GBP: 80 } }),
      rule("cadPrice", 20, { all: true }, { type: "perUnit", unitPrice: { AUD: 140 } }),
      rule("cadOff", 30, { all: true }, { type: "discount", amount: { AUD: 15 } }),
      rule("eurMin", 40, { all: true }, { type: "minimum", scope: "line", amount: { EUR: 999 } }),
      rule("gbpTotal", 50, { all: true }, { type: "minimum", scope: "total", amount: { GBP: 5000 } }),
    ];
    const ctxLines = [line("A", "A", 3, 10), line("B", "B", 1, 10)];
    const results = Object.fromEntries(
      ["USD", "GBP", "AUD", "EUR"].map((c) => {
        const result = priceChecked(mixed, ctxOf(c, ctxLines));
        return [c, centsById(result)];
      })
    );
    expect(results).toEqual({
      // USD: 300 / 100.
      USD: { A: 30000, B: 10000 },
      // GBP: 240 / 80 = 320 < 5000 floor -> the 4680 shortfall apportioned 3:1.
      GBP: { A: 375000, B: 125000 },
      // AUD: the USD/GBP rule declines, the AUD one prices (fallback to the next resolvable price), then -15.
      AUD: { A: 40500, B: 12500 },
      // EUR: no price rule resolves, lines stay at list (30 / 10), then floored to 999 each.
      EUR: { A: 99900, B: 99900 },
    });
  });
});

describe("cross-currency price override at the money boundary", () => {
  const input = (currency: string): DealPricingInput => ({
    currency,
    deal: { currency },
    company: {},
    lineItems: [
      { lineItemId: "L1", sku: "PLAT-1", name: "Platform", productId: "p1", quantity: 2, listUnitPrice: 1000, recurringBillingPeriod: null },
      { lineItemId: "L2", sku: "SVC-1", name: "Services", productId: "p2", quantity: 1, listUnitPrice: 500, recurringBillingPeriod: null },
    ],
    currentPriceById: new Map([["L1", 1000], ["L2", 500]]),
  });
  const pct = [rule("pct", 1, { all: true }, { type: "discount", percent: 10 })];

  it("restates totals by a same-currency pin and counts a cross-currency pin at HubSpot's values, as the document shows it", () => {
    const same = priceDeal("D", input("EUR"), pct, [{ id: "o1", lineItemId: "L1", overridePrice: 700, currency: "eur", reason: "r" }]);
    const l1 = same.lines.find((l) => l.lineItemId === "L1")!;
    expect(l1).toMatchObject({ overridden: true, computedUnitPrice: 700, computedAmount: 1400, enginePrice: 900, overrideDelta: -200, currencyMismatch: false });
    // Engine 1800 + 450 = 2250; the pin moves L1 from 1800 to 1400.
    expect(same.totals.computed).toBe(1850);

    const cross = priceDeal("D", input("EUR"), pct, [{ id: "o2", lineItemId: "L1", overridePrice: 700, currency: "USD", reason: "r" }]);
    const c1 = cross.lines.find((l) => l.lineItemId === "L1")!;
    expect(c1).toMatchObject({ overridden: true, currencyMismatch: true, overrideDelta: null, overrideCurrency: "USD" });
    // No FX: L1 stays at HubSpot's 2 x 1000; L2 is repriced to 450.
    expect(c1.computedAmount).toBe(2000);
    expect(cross.totals.computed).toBe(2450);
  });
});
