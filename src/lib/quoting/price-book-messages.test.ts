import { describe, expect, it } from "vitest";
import { describeEntryError, describeMissingCurrency, entryFieldLabel } from "./price-book-messages";
import { missingCurrencyFields, validateEntry } from "./price-book";
import type { PricingAction } from "./rules/types";

describe("entryFieldLabel", () => {
  it("names prices, tiers, discounts and the minimum in words", () => {
    expect(entryFieldLabel("steps[0]")).toBe("The price");
    expect(entryFieldLabel("steps[0].unitPrice.AUD")).toBe("The unit price (AUD)");
    expect(entryFieldLabel("steps[0].tiers[2].upTo")).toBe("Tier 3 “Up to”");
    expect(entryFieldLabel("steps[0].tiers[0].flatPrice.USD")).toBe("Tier 1 price (USD)");
    expect(entryFieldLabel("steps[1].amount.AUD")).toBe("Discount 1 amount (AUD)");
    expect(entryFieldLabel("minLine.AUD")).toBe("The product minimum (AUD)");
    expect(entryFieldLabel("steps")).toBe("The entry");
  });
});

describe("describeEntryError: no engine paths in what admins read", () => {
  const tiers = (last: number | null): PricingAction[] => [
    { type: "tiered", mode: "graduated", tiers: [{ upTo: 50, unitPrice: { AUD: 899 } }, { upTo: 100, unitPrice: { AUD: 699 } }, { upTo: last, unitPrice: { AUD: 549 } }] },
  ];

  it("rewrites the last-tier error from the engine as a sentence with the tier number", () => {
    const [error] = validateEntry(tiers(200), null);
    expect(error).toEqual({ field: "steps[0]", message: "tiers[2].upTo: last tier must be null (unbounded)" });
    expect(describeEntryError(error)).toBe("Tier 3 “Up to” must be left blank on the last tier, so that tier covers every larger quantity.");
  });

  it("rewrites ordering, block size, discount and empty-amount errors", () => {
    const steps: PricingAction[] = [
      { type: "tiered", mode: "block", tiers: [{ upTo: 50, flatPrice: { AUD: 100 }, blockSize: 0 }, { upTo: 40, flatPrice: { AUD: 90 }, blockSize: 10 }, { upTo: null, flatPrice: {}, blockSize: 10 }] },
      { type: "discount", percent: 150 },
    ];
    const text = validateEntry(steps, null).map(describeEntryError);
    expect(text).toContain("Tier 1 block size must be more than zero.");
    expect(text).toContain("Tier 2 “Up to” must be more than the tier before it.");
    expect(text).toContain("Tier 3 price needs an amount.");
    expect(text).toContain("Discount 1 percent must be between 0 and 100.");
    for (const t of text) expect(t).not.toMatch(/steps\[|tiers\[|upTo|null/);
  });

  it("rewrites step-level engine errors that validateEntry leaves with a leading colon", () => {
    expect(describeEntryError({ field: "steps[1]", message: ': discount requires exactly one of "percent" or "amount"' })).toBe("Discount 1 needs a percent or an amount.");
    const [noType] = validateEntry([{ type: "flat", flatPrice: { AUD: 1 } }, { percent: 5 } as unknown as PricingAction], null);
    expect(describeEntryError(noType)).not.toMatch(/^:/);
  });

  it("keeps messages already written for people and names the field for sub-cent amounts", () => {
    expect(describeEntryError({ field: "steps[0]", message: "The first step must be a price model: flat fee, per unit or tiers." })).toBe(
      "The first step must be a price model: flat fee, per unit or tiers.",
    );
    const [subCent] = validateEntry([{ type: "perUnit", unitPrice: { AUD: 0.004 } }], null);
    expect(describeEntryError(subCent)).toBe("The unit price (AUD): 0.004 has more than two decimal places; HubSpot stores prices in whole cents.");
  });
});

describe("missingCurrencyFields: a ticked currency with a missing amount", () => {
  it("names the minimum when only it lacks a ticked currency, which would make USD deals ignore the entry", () => {
    const entry = { steps: [{ type: "perUnit", unitPrice: { AUD: 250, USD: 190 } }] as PricingAction[], minLine: { AUD: 5000 } };
    const missing = missingCurrencyFields(entry, ["AUD", "USD"]);
    expect(missing).toEqual([{ currency: "USD", fields: ["minLine"] }]);
    expect(describeMissingCurrency(missing[0])).toBe(
      "USD is ticked, but the product minimum has no USD amount. A USD deal would ignore this whole entry, so fill in every USD amount or untick USD.",
    );
  });

  it("lists every empty tier and returns nothing when each ticked currency is complete", () => {
    const steps: PricingAction[] = [{ type: "tiered", mode: "volume", tiers: [{ upTo: 50, unitPrice: { AUD: 1, USD: 1 } }, { upTo: null, unitPrice: { AUD: 1 } }] }];
    expect(missingCurrencyFields({ steps, minLine: null }, ["AUD", "USD"])).toEqual([{ currency: "USD", fields: ["steps[0].tiers[1].unitPrice"] }]);
    expect(describeMissingCurrency({ currency: "USD", fields: ["steps[0].tiers[1].unitPrice", "minLine"] })).toMatch(/^USD is ticked, but tier 2 unit price, the product minimum have no USD amount\./);
    expect(missingCurrencyFields({ steps, minLine: null }, ["AUD"])).toEqual([]);
  });
});
