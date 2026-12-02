import { describe, expect, it } from "vitest";
import { QUOTE_STEPS, builderHref, pricedRows, quoteStepProblem, type QuoteGuideState } from "./quote-guide";
import type { StagedLinePrice, StagedPricingResult } from "./staged-pricing";
import type { StagedLine } from "./staged-lines";

const line = (key: string, p: Partial<StagedLine> = {}): StagedLine => ({
  key,
  hubspotId: null,
  productId: `p-${key}`,
  sku: `SKU-${key}`,
  name: `Product ${key}`,
  quantity: 10,
  startDate: null,
  uplift: null,
  baseline: null,
  removed: false,
  ...p,
});
const price = (key: string, p: Partial<StagedLinePrice> = {}): StagedLinePrice => ({
  key,
  listUnitPrice: 100,
  unitPrice: 100,
  amount: 1000,
  appliedRules: [],
  overridden: false,
  overrideReason: null,
  bookName: null,
  bookNote: null,
  manualEdit: null,
  ...p,
});
const result = (lines: StagedLinePrice[], problems: StagedPricingResult["problems"] = []): StagedPricingResult => ({
  currency: "AUD",
  pricingEnabled: true,
  activeRuleCount: 0,
  lines,
  problems,
  notices: [],
  totals: { list: 0, computed: 0, discountAmount: 0 },
});
const state = (s: Partial<QuoteGuideState> = {}): QuoteGuideState => ({ dealId: "123", name: "Acme — quote", lines: [line("a")], pricing: result([price("a")]), pricingError: null, saved: true, ...s });

describe("quote guide steps", () => {
  it("runs from the overview to the template, in order", () => {
    expect(QUOTE_STEPS).toEqual(["overview", "deal", "name", "products", "prices", "push", "template"]);
  });

  it("blocks each step until its decision is made, with the reason in words", () => {
    expect(quoteStepProblem("deal", state({ dealId: null }))).toBe("Choose the deal the quote is for.");
    expect(quoteStepProblem("name", state({ name: "  " }))).toBe("Give the quote a name.");
    expect(quoteStepProblem("products", state({ lines: [] }))).toBe("Add at least one product.");
    expect(quoteStepProblem("products", state({ lines: [line("a", { removed: true })] }))).toBe("Add at least one product.");
    expect(quoteStepProblem("products", state({ lines: [line("a", { quantity: 0 })] }))).toBe("Every line needs a quantity greater than zero.");
    expect(quoteStepProblem("push", state({ saved: false }))).toBe("Save the line items, with or without pushing them to HubSpot.");
    for (const step of QUOTE_STEPS) expect(quoteStepProblem(step, state())).toBeNull();
  });

  it("holds the price step until pricing arrives, and on a pricing failure or a line problem", () => {
    expect(quoteStepProblem("prices", state({ pricing: null }))).toBe("Working out the prices…");
    expect(quoteStepProblem("prices", state({ pricingError: "HTTP 500" }))).toMatch(/could not be worked out/);
    expect(quoteStepProblem("prices", state({ pricing: result([price("a")], [{ key: "a", message: "Product a has no AUD price." }]) }))).toBe(
      "Fix these lines on the products step first: Product a has no AUD price.",
    );
  });
});

describe("pricedRows", () => {
  it("shows the preview's own numbers per line, skips removed lines, and names where the price came from", () => {
    const lines = [line("a"), line("b", { removed: true }), line("c", { quantity: 60 })];
    const rows = pricedRows(
      lines,
      result([
        price("a", { listUnitPrice: 999, unitPrice: 899.1, amount: 8991, bookName: "Standard", appliedRules: [{ ruleId: "r", name: "Ten off", trace: [] }] }),
        price("b"),
        price("c", { listUnitPrice: 250, unitPrice: 250, amount: 15000, bookNote: "currency" }),
      ]),
    );
    expect(rows.map((r) => r.key)).toEqual(["a", "c"]);
    // 899.10 / 999 = 0.9, so 10.0% below list.
    expect(rows[0]).toMatchObject({ amount: 8991, unitPrice: 899.1, discountPercent: 10, source: "price book: Standard, then 1 pricing rule" });
    expect(rows[1]).toMatchObject({ amount: 15000, discountPercent: 0, source: "HubSpot price (the price book has no price in this currency)" });
  });

  it("reports a pinned price, and no discount when the price is above list", () => {
    const [row] = pricedRows([line("a")], result([price("a", { overridden: true, unitPrice: 120, listUnitPrice: 100 })]));
    expect(row.source).toBe("price pinned on the deal");
    expect(row.discountPercent).toBe(0);
  });
});

describe("builderHref", () => {
  it("opens the builder for the quote, adding the template only when one was picked", () => {
    expect(builderHref("123", "q-1", null)).toBe("/quoting/build?dealId=123&quoteId=q-1");
    expect(builderHref("123", "q-1", "t-9")).toBe("/quoting/build?dealId=123&quoteId=q-1&templateId=t-9");
  });
});
