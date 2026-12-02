import { describe, it, expect } from "vitest";
import { isFormulaValid } from "./formula-editor";

const SAMPLE_CONTEXT = { revenueTotal: 420000, arrTotal: 5040000, dealCount: 42 };

describe("isFormulaValid — live DSL validation guard", () => {
  it("accepts a formula that parses and evaluates cleanly against the sample context", () => {
    expect(isFormulaValid("revenueTotal / arrTotal", SAMPLE_CONTEXT)).toBe(true);
  });

  it("accepts a formula referencing only literals", () => {
    expect(isFormulaValid("1 + 2 * 3", SAMPLE_CONTEXT)).toBe(true);
  });

  it("rejects an empty formula", () => {
    expect(isFormulaValid("", SAMPLE_CONTEXT)).toBe(false);
    expect(isFormulaValid("   ", SAMPLE_CONTEXT)).toBe(false);
  });

  it("rejects a syntactically invalid formula", () => {
    expect(isFormulaValid("revenueTotal / / arrTotal", SAMPLE_CONTEXT)).toBe(false);
    expect(isFormulaValid("(revenueTotal", SAMPLE_CONTEXT)).toBe(false);
  });

  it("rejects a formula calling a function that isn't in the allowlist", () => {
    expect(isFormulaValid("eval(revenueTotal)", SAMPLE_CONTEXT)).toBe(false);
  });

  it("never throws for adversarial input", () => {
    expect(() => isFormulaValid("a".repeat(50000), SAMPLE_CONTEXT)).not.toThrow();
  });
});
