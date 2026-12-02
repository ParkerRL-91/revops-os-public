import type { StagedPricingResult } from "./staged-pricing";
import type { StagedLine } from "./staged-lines";

export const QUOTE_STEPS = ["overview", "deal", "name", "products", "prices", "push", "template"] as const;
export type QuoteStep = (typeof QUOTE_STEPS)[number];

export interface QuoteGuideState {
  dealId: string | null;
  name: string;
  lines: StagedLine[];
  pricing: StagedPricingResult | null;
  pricingError: string | null;
  saved: boolean;
}

/** Why the quote guide cannot move past `step`, or null when it can. */
export function quoteStepProblem(step: QuoteStep, s: QuoteGuideState): string | null {
  switch (step) {
    case "deal":
      return s.dealId ? null : "Choose the deal the quote is for.";
    case "name":
      return s.name.trim() ? null : "Give the quote a name.";
    case "products": {
      const active = s.lines.filter((l) => !l.removed);
      if (active.length === 0) return "Add at least one product.";
      return active.every((l) => l.quantity > 0) ? null : "Every line needs a quantity greater than zero.";
    }
    case "prices":
      if (s.pricingError) return "The prices could not be worked out; try again or go back to the products.";
      if (!s.pricing) return "Working out the prices…";
      return s.pricing.problems.length ? `Fix these lines on the products step first: ${s.pricing.problems.map((p) => p.message).join(" ")}` : null;
    case "push":
      return s.saved ? null : "Save the line items, with or without pushing them to HubSpot.";
    default:
      return null;
  }
}

export interface PricedRow {
  key: string;
  name: string;
  quantity: number;
  listUnitPrice: number;
  unitPrice: number;
  amount: number;
  /** Percent below the list price, rounded to one decimal; 0 when the line is at or above list. */
  discountPercent: number;
  source: string;
}

/** The review rows for the non-removed lines, in line order, from the pricing preview's own numbers. */
export function pricedRows(lines: StagedLine[], result: StagedPricingResult): PricedRow[] {
  const byKey = new Map(result.lines.map((l) => [l.key, l]));
  return lines
    .filter((l) => !l.removed)
    .flatMap((line) => {
      const p = byKey.get(line.key);
      if (!p) return [];
      const discount = p.listUnitPrice > 0 && p.unitPrice < p.listUnitPrice ? Math.round((1 - p.unitPrice / p.listUnitPrice) * 1000) / 10 : 0;
      const source = p.overridden
        ? "price pinned on the deal"
        : p.bookName
          ? `price book: ${p.bookName}`
          : p.bookNote === "currency"
            ? "HubSpot price (the price book has no price in this currency)"
            : "HubSpot price";
      const rules = p.appliedRules.length ? `, then ${p.appliedRules.length === 1 ? "1 pricing rule" : `${p.appliedRules.length} pricing rules`}` : "";
      return [{ key: line.key, name: line.name, quantity: line.quantity, listUnitPrice: p.listUnitPrice, unitPrice: p.unitPrice, amount: p.amount, discountPercent: discount, source: source + rules }];
    });
}

/** Where Finish sends the user: the builder for the new quote, with the template when one was picked. */
export function builderHref(dealId: string, quoteId: string, templateId: string | null): string {
  const q = new URLSearchParams({ dealId, quoteId });
  if (templateId) q.set("templateId", templateId);
  return `/quoting/build?${q.toString()}`;
}
