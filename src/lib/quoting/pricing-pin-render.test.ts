import { describe, expect, it } from "vitest";
import { applyPricingToLineItems, type DealPricing } from "./pricing";
import type { QuotingLineItem } from "./types";

const item = (id: string): QuotingLineItem => ({ id, sku: id, name: id, productId: "", price: 100, quantity: 1, amount: 100, recurringBillingPeriod: null });

function pricing(lines: Array<Record<string, unknown>>): DealPricing {
  return { dealId: "d", currency: "EUR", lines, totals: {}, unmatchedLines: [], errors: [], hasDrift: false, inputHash: "h" } as unknown as DealPricing;
}

describe("applyPricingToLineItems tags cross-currency pins", () => {
  it("tags only the cross-currency pinned line with its unapplied pin", () => {
    const out = applyPricingToLineItems(
      [item("L1"), item("L2")],
      pricing([
        { lineItemId: "L1", computedUnitPrice: 700, computedAmount: 700, overridden: true, currencyMismatch: true, overrideCurrency: "USD", drift: true, quantity: 1 },
        { lineItemId: "L2", computedUnitPrice: 100, computedAmount: 100, overridden: false, drift: false, quantity: 1 },
      ]),
    );
    expect(out[0].currencyMismatchPin).toEqual({ unitPrice: 700, currency: "USD" });
    expect(out[0].amount).toBe(100);
    expect(out[0].price).toBe(100);
    expect(out[1]).toEqual(item("L2"));
  });
});
