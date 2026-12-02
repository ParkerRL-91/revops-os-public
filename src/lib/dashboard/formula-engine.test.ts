import { describe, it, expect } from "vitest";
import { parseFormula, evaluateFormula, computeFormula, tokenize, FORMULA_PRESETS } from "./formula-engine";

describe("tokenize", () => {
  it("tokenizes numbers", () => {
    const tokens = tokenize("42");
    expect(tokens).toEqual([{ type: "number", value: 42 }]);
  });

  it("tokenizes bracket references", () => {
    const tokens = tokenize("[Sum of Amount]");
    expect(tokens).toEqual([{ type: "ref", value: "Sum of Amount" }]);
  });

  it("tokenizes operators and functions", () => {
    const tokens = tokenize("IF(1 > 0, 100, 200)");
    expect(tokens[0]).toEqual({ type: "fn", value: "IF" });
  });

  it("throws on unknown function", () => {
    expect(() => tokenize("UNKNOWN(1)")).toThrow("Unknown function");
  });

  it("throws on unclosed bracket", () => {
    expect(() => tokenize("[missing close")).toThrow("Unclosed bracket");
  });

  it("throws on unexpected character", () => {
    expect(() => tokenize("@")).toThrow("Unexpected character");
  });
});

describe("parseFormula + evaluateFormula", () => {
  // Arithmetic
  it("1 + 2 = 3", () => expect(computeFormula("1 + 2", {})).toBe(3));
  it("10 - 3 = 7", () => expect(computeFormula("10 - 3", {})).toBe(7));
  it("4 * 5 = 20", () => expect(computeFormula("4 * 5", {})).toBe(20));
  it("10 / 3 ≈ 3.333", () => expect(computeFormula("10 / 3", {})).toBeCloseTo(3.333, 2));

  // Operator precedence (PEMDAS)
  it("2 + 3 * 4 = 14", () => expect(computeFormula("2 + 3 * 4", {})).toBe(14));
  it("(2 + 3) * 4 = 20", () => expect(computeFormula("(2 + 3) * 4", {})).toBe(20));

  // Unary negation
  it("-5 + 3 = -2", () => expect(computeFormula("-5 + 3", {})).toBe(-2));

  // Division by zero
  it("100 / 0 = 0 (zero mode)", () => {
    expect(computeFormula("100 / 0", {}, { divisionByZero: "zero" })).toBe(0);
  });
  it("100 / 0 = null (na mode)", () => {
    expect(computeFormula("100 / 0", {}, { divisionByZero: "na" })).toBeNull();
  });

  // References
  it("resolves single reference", () => {
    expect(computeFormula("[Sum of Amount]", { "Sum of Amount": 50000 })).toBe(50000);
  });
  it("resolves division of references", () => {
    expect(computeFormula("[Sum of Amount] / [Count]", { "Sum of Amount": 50000, Count: 10 })).toBe(5000);
  });
  it("missing reference defaults to 0", () => {
    expect(computeFormula("[Missing]", {})).toBe(0);
  });

  // Functions
  it("IF true branch", () => expect(computeFormula("IF(1 > 0, 100, 200)", {})).toBe(100));
  it("IF false branch", () => expect(computeFormula("IF(0 > 1, 100, 200)", {})).toBe(200));
  it("IF with zero count prevents division", () => {
    expect(computeFormula("IF([Count] > 0, [Sum] / [Count], 0)", { Count: 0, Sum: 500 })).toBe(0);
  });
  it("IF with non-zero count does division", () => {
    expect(computeFormula("IF([Count] > 0, [Sum] / [Count], 0)", { Count: 10, Sum: 500 })).toBe(50);
  });

  it("ROUND(3.14159, 2) = 3.14", () => expect(computeFormula("ROUND(3.14159, 2)", {})).toBe(3.14));
  it("ROUND(3.145, 2) = 3.15", () => expect(computeFormula("ROUND(3.145, 2)", {})).toBe(3.15));

  it("ABS(-42) = 42", () => expect(computeFormula("ABS(-42)", {})).toBe(42));
  it("ABS(42) = 42", () => expect(computeFormula("ABS(42)", {})).toBe(42));

  it("MIN(3, 7) = 3", () => expect(computeFormula("MIN(3, 7)", {})).toBe(3));
  it("MAX(3, 7) = 7", () => expect(computeFormula("MAX(3, 7)", {})).toBe(7));

  // Comparison operators
  it(">= comparison", () => expect(computeFormula("IF(5 >= 5, 1, 0)", {})).toBe(1));
  it("<= comparison", () => expect(computeFormula("IF(5 <= 4, 1, 0)", {})).toBe(0));
  it("== comparison", () => expect(computeFormula("IF(5 == 5, 1, 0)", {})).toBe(1));

  // Complex formulas
  it("win rate formula", () => {
    const result = computeFormula(
      "IF([Won] + [Lost] > 0, [Won] / ([Won] + [Lost]) * 100, 0)",
      { Won: 30, Lost: 70 },
    );
    expect(result).toBe(30);
  });
  it("rounded ACV", () => {
    const result = computeFormula(
      "ROUND([Sum of Amount] / [Count], 2)",
      { "Sum of Amount": 100000, Count: 3 },
    );
    expect(result).toBeCloseTo(33333.33, 2);
  });
  it("nested IF with ABS", () => {
    expect(computeFormula("IF(ABS([Delta]) > 1000, ROUND([Delta], 0), 0)", { Delta: -1500 })).toBe(-1500);
  });
  it("nested IF with ABS below threshold", () => {
    expect(computeFormula("IF(ABS([Delta]) > 1000, ROUND([Delta], 0), 0)", { Delta: -500 })).toBe(0);
  });

  // Error handling
  it("empty formula throws", () => {
    expect(() => parseFormula("")).toThrow("Empty formula");
  });
  it("unbalanced parentheses throws", () => {
    expect(() => parseFormula("(1 + 2")).toThrow();
  });
  it("consecutive operators throws", () => {
    expect(() => parseFormula("5 + + 3")).toThrow();
  });
});

describe("FORMULA_PRESETS", () => {
  it("all presets are parseable", () => {
    for (const preset of FORMULA_PRESETS) {
      expect(() => parseFormula(preset.formula)).not.toThrow();
    }
  });

  it("has at least 4 presets", () => {
    expect(FORMULA_PRESETS.length).toBeGreaterThanOrEqual(4);
  });

  it("all presets have required fields", () => {
    for (const p of FORMULA_PRESETS) {
      expect(p.id).toBeTruthy();
      expect(p.name).toBeTruthy();
      expect(p.formula).toBeTruthy();
      expect(p.description).toBeTruthy();
    }
  });
});
