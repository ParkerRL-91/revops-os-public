import { describe, expect, it } from "vitest";
import { bookListAmount } from "./price-book";
import { MODEL_GUIDANCE, PRODUCT_STEPS, RULE_STEPS, entryProblems, productStepProblem, ruleStepProblem, type BookModel, type ProductGuideState, type RuleGuideState } from "./pricing-guide";
import type { PricingAction } from "./rules/types";

const perUnit = (amounts: Record<string, number>): PricingAction => ({ type: "perUnit", unitPrice: amounts });
const product = (p: Partial<ProductGuideState> = {}): ProductGuideState => ({
  bookId: "b1",
  productId: "p1",
  currencies: ["AUD"],
  entry: { steps: [perUnit({ AUD: 250 })], minLine: null },
  ...p,
});

describe("product path steps", () => {
  it("lists the steps in order, starting with the kind of pricing and ending after the save", () => {
    expect(PRODUCT_STEPS).toEqual(["kind", "book", "product", "currencies", "model", "prices", "extras", "review", "saved"]);
  });

  it("blocks each step until its decision is made, with the reason in words", () => {
    expect(productStepProblem("book", product({ bookId: null }))).toBe("Choose the price book this price belongs to.");
    expect(productStepProblem("product", product({ productId: null }))).toBe("Choose the product to price.");
    expect(productStepProblem("currencies", product({ currencies: [] }))).toBe("Tick at least one currency.");
    for (const step of PRODUCT_STEPS) expect(productStepProblem(step, product())).toBeNull();
  });

  it("checks only the price on the prices step, and the discounts and minimum on later steps", () => {
    const withBadDiscount = product({ entry: { steps: [perUnit({ AUD: 250 }), { type: "discount", percent: 150 }], minLine: null } });
    expect(productStepProblem("prices", withBadDiscount)).toBeNull();
    expect(productStepProblem("extras", withBadDiscount)).toBe("Discount 1 percent must be between 0 and 100.");
    expect(productStepProblem("review", withBadDiscount)).toBe("Discount 1 percent must be between 0 and 100.");
  });

  it("blocks a ticked currency that is missing from the price, naming it, never an engine path", () => {
    const missingUsd = product({ currencies: ["AUD", "USD"] });
    expect(productStepProblem("prices", missingUsd)).toMatch(/^USD is ticked, but the unit price has no USD amount\./);
    expect(productStepProblem("prices", product({ entry: { steps: [perUnit({})], minLine: null } }))).not.toMatch(/steps\[|unitPrice/);
  });

  it("names the minimum when only the minimum lacks a ticked currency", () => {
    expect(entryProblems({ steps: [perUnit({ AUD: 1, USD: 1 })], minLine: { AUD: 100 } }, ["AUD", "USD"])).toEqual([
      "USD is ticked, but the product minimum has no USD amount. A USD deal would ignore this whole entry, so fill in every USD amount or untick USD.",
    ]);
  });
});

describe("rule path steps", () => {
  const rule = (r: Partial<RuleGuideState> = {}): RuleGuideState => ({ appliesKey: "all", appliesValue: "", whenParses: true, amountProblems: [], name: "Ten off", priority: "100", ...r });

  it("lists the steps in order", () => {
    expect(RULE_STEPS).toEqual(["kind", "start", "action", "applies", "deals", "amounts", "settings", "review", "saved"]);
  });

  it("blocks each step with a reason and lets a complete rule through", () => {
    expect(ruleStepProblem("applies", rule({ appliesKey: "skuPrefix" }))).toBe("Enter the products, SKUs or SKU prefix the rule applies to.");
    expect(ruleStepProblem("applies", rule({ appliesKey: "skuPrefix", appliesValue: "SEAT-" }))).toBeNull();
    expect(ruleStepProblem("deals", rule({ whenParses: false }))).toMatch(/condition is not complete/);
    expect(ruleStepProblem("amounts", rule({ amountProblems: ["Enter a percent."] }))).toBe("Enter a percent.");
    expect(ruleStepProblem("settings", rule({ name: " " }))).toBe("Give the rule a name.");
    expect(ruleStepProblem("settings", rule({ priority: "1.5" }))).toBe("Priority must be a whole number.");
    for (const step of RULE_STEPS) expect(ruleStepProblem(step, rule())).toBeNull();
  });

  it("re-checks every earlier decision on the review step, so save is blocked by any open problem", () => {
    expect(ruleStepProblem("review", rule({ amountProblems: ["Enter a percent."] }))).toBe("Enter a percent.");
    expect(ruleStepProblem("review", rule({ name: "" }))).toBe("Give the rule a name.");
  });
});

describe("model guidance examples are the engine's numbers", () => {
  for (const model of Object.keys(MODEL_GUIDANCE) as BookModel[]) {
    it(`${model}: the worked example's amount is what bookListAmount computes`, () => {
      const { steps, quantity, amount } = MODEL_GUIDANCE[model].example;
      const result = bookListAmount({ productId: "p", name: "Example", steps, minLine: null, version: 1 }, quantity, "USD");
      expect(result.ignored).toBeNull();
      expect(result.amount).toBe(amount);
      expect(MODEL_GUIDANCE[model].example.text).toContain(`$${amount.toLocaleString("en-US")}`);
    });
  }
});
