import { missingCurrencyFields, validateEntry } from "./price-book";
import { describeEntryError, describeMissingCurrency } from "./price-book-messages";
import type { Money, PricingAction } from "./rules/types";

export type GuidePath = "product" | "rule";

export const PRODUCT_STEPS = ["kind", "book", "product", "currencies", "model", "prices", "extras", "review", "saved"] as const;
export const RULE_STEPS = ["kind", "start", "action", "applies", "deals", "amounts", "settings", "review", "saved"] as const;
export type ProductStep = (typeof PRODUCT_STEPS)[number];
export type RuleStep = (typeof RULE_STEPS)[number];

/** Validation problems for a price book entry, in the words the editor shows. */
export function entryProblems(entry: { steps: PricingAction[]; minLine: Money | null }, currencies: string[]): string[] {
  const invalid = validateEntry(entry.steps, entry.minLine).map(describeEntryError);
  if (invalid.length) return invalid;
  // A ticked currency missing anywhere makes deals in it ignore the whole entry (all or nothing).
  return missingCurrencyFields(entry, currencies).map(describeMissingCurrency);
}

export interface ProductGuideState {
  bookId: string | null;
  productId: string | null;
  currencies: string[];
  entry: { steps: PricingAction[]; minLine: Money | null };
}

/** Why the product path cannot move past `step`, or null when it can. */
export function productStepProblem(step: ProductStep, s: ProductGuideState): string | null {
  switch (step) {
    case "book":
      return s.bookId ? null : "Choose the price book this price belongs to.";
    case "product":
      return s.productId ? null : "Choose the product to price.";
    case "currencies":
      return s.currencies.length ? null : "Tick at least one currency.";
    case "prices": {
      // Only the price itself is checked here; discounts and the minimum come on the next step.
      const problems = entryProblems({ steps: s.entry.steps.slice(0, 1), minLine: null }, s.currencies);
      return problems.length ? problems.join(" ") : null;
    }
    case "extras":
    case "review": {
      const problems = entryProblems(s.entry, s.currencies);
      return problems.length ? problems.join(" ") : null;
    }
    default:
      return null;
  }
}

export interface RuleGuideState {
  appliesKey: "all" | "productIds" | "skus" | "skuPrefix";
  appliesValue: string;
  whenParses: boolean;
  amountProblems: string[];
  name: string;
  priority: string;
}

/** Why the rule path cannot move past `step`, or null when it can. */
export function ruleStepProblem(step: RuleStep, s: RuleGuideState): string | null {
  switch (step) {
    case "applies":
      return s.appliesKey === "all" || s.appliesValue.trim() ? null : "Enter the products, SKUs or SKU prefix the rule applies to.";
    case "deals":
      return s.whenParses ? null : "The condition is not complete yet; finish it or remove it so the rule applies to every deal.";
    case "amounts":
      return s.amountProblems.length ? s.amountProblems.join(" ") : null;
    case "settings":
      if (!s.name.trim()) return "Give the rule a name.";
      return /^-?\d+$/.test(s.priority.trim()) ? null : "Priority must be a whole number.";
    case "review":
      return ruleStepProblem("amounts", s) ?? ruleStepProblem("settings", s) ?? ruleStepProblem("applies", s) ?? ruleStepProblem("deals", s);
    default:
      return null;
  }
}

export type BookModel = "flat" | "perUnit" | "volume" | "graduated" | "block";

export interface ModelGuidance {
  title: string;
  explanation: string;
  when: string;
  example: { text: string; steps: PricingAction[]; quantity: number; amount: number };
}

// Worked examples are checked against bookListAmount in pricing-guide.test.ts, so the numbers shown are the engine's.
export const MODEL_GUIDANCE: Record<BookModel, ModelGuidance> = {
  flat: {
    title: "A flat fee for the line",
    explanation: "The line costs the same whatever quantity the rep enters.",
    when: "Use it for a platform fee or a fixed-scope service.",
    example: { text: "A flat fee of $2,500 lists a line of 5 at $2,500.", steps: [{ type: "flat", flatPrice: { USD: 2500 } }], quantity: 5, amount: 2500 },
  },
  perUnit: {
    title: "A price per unit or per user",
    explanation: "Every unit costs the same, so the line is the unit price times the quantity.",
    when: "Use it for user or seat licenses priced the same at any volume.",
    example: { text: "At $250 per user, 20 users list at $5,000.", steps: [{ type: "perUnit", unitPrice: { USD: 250 } }], quantity: 20, amount: 5000 },
  },
  volume: {
    title: "Volume tiers",
    explanation: "The quantity picks one tier, and every unit takes that tier's price.",
    when: "Use it when crossing a threshold should lower the price of every unit.",
    example: {
      text: "Up to 50 at $199 and above that at $169: 60 users list at $10,140, because all 60 take the $169 rate.",
      steps: [{ type: "tiered", mode: "volume", tiers: [{ upTo: 50, unitPrice: { USD: 199 } }, { upTo: null, unitPrice: { USD: 169 } }] }],
      quantity: 60,
      amount: 10140,
    },
  },
  graduated: {
    title: "Graduated tiers",
    explanation: "Each unit takes the price of the tier it falls in, and the tiers add up, so adding a unit never lowers the total.",
    when: "Use it when early units keep their higher rate as a customer grows.",
    example: {
      text: "Up to 50 at $999 and above that at $799: 60 users list at $57,940, which is 50 × $999 plus 10 × $799.",
      steps: [{ type: "tiered", mode: "graduated", tiers: [{ upTo: 50, unitPrice: { USD: 999 } }, { upTo: null, unitPrice: { USD: 799 } }] }],
      quantity: 60,
      amount: 57940,
    },
  },
  block: {
    title: "Block tiers",
    explanation: "Units are sold in blocks of a fixed size, and the line pays a price per block, rounding up to whole blocks.",
    when: "Use it for capacity sold in packs, such as blocks of 25 users.",
    example: {
      text: "Blocks of 25 at $8,000: 60 users need 3 blocks and list at $24,000.",
      steps: [{ type: "tiered", mode: "block", tiers: [{ upTo: null, flatPrice: { USD: 8000 }, blockSize: 25 }] }],
      quantity: 60,
      amount: 24000,
    },
  },
};
