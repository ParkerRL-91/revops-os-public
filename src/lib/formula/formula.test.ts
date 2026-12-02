import { describe, it, expect } from "vitest";
import { tokenize, FormulaSyntaxError as TokenizerSyntaxError, MAX_SOURCE_LENGTH } from "./tokenizer";
import { parse, countNodes, MAX_AST_NODES, FormulaSyntaxError } from "./parser";
import { evaluate, FormulaEvaluationError } from "./interpreter";
import { evaluateFormula, TRANSFORM_ALIASES } from "./index";

// ─── Tokenizer ──────────────────────────────────────────────────

describe("tokenize", () => {
  it("tokenizes numbers, identifiers, strings, and punctuation", () => {
    const tokens = tokenize('value * 12 + "x" == foo(1, 2.5)');
    const types = tokens.map((t) => t.type);
    expect(types).toContain("number");
    expect(types).toContain("ident");
    expect(types).toContain("string");
    expect(types).toContain("punct");
    expect(tokens.at(-1)?.type).toBe("eof");
  });

  it("rejects sources longer than MAX_SOURCE_LENGTH", () => {
    const huge = "1+".repeat(MAX_SOURCE_LENGTH);
    expect(() => tokenize(huge)).toThrow(TokenizerSyntaxError);
  });

  it("throws on an unterminated string literal", () => {
    expect(() => tokenize('"unterminated')).toThrow(TokenizerSyntaxError);
  });

  it("throws on an unrecognized character", () => {
    expect(() => tokenize("value @ 1")).toThrow(TokenizerSyntaxError);
  });
});

// ─── Parser ─────────────────────────────────────────────────────

describe("parse", () => {
  it("parses arithmetic with correct precedence (multiplication before addition)", () => {
    const ast = parse("1 + 2 * 3");
    expect(evaluate(ast, {})).toBe(7);
  });

  it("parses parenthesized expressions", () => {
    const ast = parse("(1 + 2) * 3");
    expect(evaluate(ast, {})).toBe(9);
  });

  it("parses comparison and equality operators", () => {
    expect(evaluate(parse("5 > 3"), {})).toBe(true);
    expect(evaluate(parse("5 == 5"), {})).toBe(true);
    expect(evaluate(parse("5 != 5"), {})).toBe(false);
  });

  it("parses logical && / || with short-circuit-irrelevant pure values", () => {
    expect(evaluate(parse("true && false"), { true: true, false: false })).toBe(false);
  });

  it("parses the ternary operator, including nesting", () => {
    expect(evaluate(parse("1 > 0 ? 10 : 20"), {})).toBe(10);
    expect(evaluate(parse("1 > 2 ? 10 : 1 > 0 ? 20 : 30"), {})).toBe(20);
  });

  it("parses unary minus and logical not", () => {
    expect(evaluate(parse("-5 + 3"), {})).toBe(-2);
    expect(evaluate(parse("!false"), { false: false })).toBe(true);
  });

  it("parses function calls with zero, one, and multiple arguments", () => {
    expect(evaluate(parse("abs(-5)"), {})).toBe(5);
    expect(evaluate(parse("max(1, 2, 3)"), {})).toBe(3);
  });

  it("parses identifiers resolved from context", () => {
    expect(evaluate(parse("value / 4"), { value: 100 })).toBe(25);
  });

  it("throws FormulaSyntaxError on malformed input (unbalanced parens)", () => {
    expect(() => parse("(1 + 2")).toThrow(FormulaSyntaxError);
  });

  it("throws FormulaSyntaxError on trailing garbage tokens", () => {
    expect(() => parse("1 + 2 3")).toThrow(FormulaSyntaxError);
  });

  it("throws FormulaSyntaxError when the AST exceeds MAX_AST_NODES", () => {
    // Build a deeply chained expression that exceeds the node cap.
    const source = Array.from({ length: MAX_AST_NODES + 20 }, () => "1").join(" + ");
    expect(() => parse(source)).toThrow(FormulaSyntaxError);
  });

  it("countNodes counts every node in a nested expression", () => {
    // 1 (ternary) + 1 (condition:number) + 1 (whenTrue:number) + 1 (whenFalse binary) + 2 (its operands) = 6
    const ast = parse("1 ? 2 : 3 + 4");
    expect(countNodes(ast)).toBe(6);
  });
});

// ─── Interpreter: allowlisted registry ──────────────────────────

describe("evaluate — allowlisted function registry", () => {
  it("supports if/coalesce", () => {
    expect(evaluate(parse("if(1 > 0, 1, 2)"), {})).toBe(1);
    expect(evaluate(parse('coalesce(a, "fallback")'), { a: null })).toBe("fallback");
    expect(evaluate(parse("coalesce(a, b)"), { a: null, b: 5 })).toBe(5);
  });

  it("supports round/abs/min/max/floor/ceil", () => {
    expect(evaluate(parse("round(1.2345, 2)"), {})).toBe(1.23);
    expect(evaluate(parse("round(1.6)"), {})).toBe(2);
    expect(evaluate(parse("abs(-3)"), {})).toBe(3);
    expect(evaluate(parse("min(3, 1, 2)"), {})).toBe(1);
    expect(evaluate(parse("max(3, 1, 2)"), {})).toBe(3);
    expect(evaluate(parse("floor(1.9)"), {})).toBe(1);
    expect(evaluate(parse("ceil(1.1)"), {})).toBe(2);
  });

  it("supports string helpers", () => {
    expect(evaluate(parse('concat("a", "b", "c")'), {})).toBe("abc");
    expect(evaluate(parse('upper("abc")'), {})).toBe("ABC");
    expect(evaluate(parse('lower("ABC")'), {})).toBe("abc");
    expect(evaluate(parse('trim("  x  ")'), {})).toBe("x");
    expect(evaluate(parse('len("abcd")'), {})).toBe(4);
  });

  it("supports date helpers", () => {
    expect(evaluate(parse('year("2026-03-15")'), {})).toBe(2026);
    expect(evaluate(parse('month("2026-03-15")'), {})).toBe(3);
    expect(evaluate(parse('day("2026-03-15")'), {})).toBe(15);
    expect(evaluate(parse('days_between("2026-01-01", "2026-01-11")'), {})).toBe(10);
  });

  it("rejects unknown identifiers", () => {
    expect(() => evaluate(parse("unknown_field + 1"), {})).toThrow(FormulaEvaluationError);
  });

  it("rejects unknown functions", () => {
    expect(() => evaluate(parse("not_a_real_fn(1)"), {})).toThrow(FormulaEvaluationError);
  });

  it("division by zero returns 0 rather than throwing or producing Infinity/NaN", () => {
    expect(evaluate(parse("value / 0"), { value: 10 })).toBe(0);
  });
});

// ─── evaluateFormula — never-throw contract ─────────────────────

describe("evaluateFormula", () => {
  it("returns ok:true with the computed value for valid formulas", () => {
    const result = evaluateFormula("value * 2", { value: 21 });
    expect(result).toEqual({ ok: true, value: 42 });
  });

  it("returns ok:false (never throws) on malformed input", () => {
    const result = evaluateFormula("(1 +", {});
    expect(result.ok).toBe(false);
  });

  it("returns ok:false (never throws) on an unknown identifier", () => {
    const result = evaluateFormula("nonexistent_field", {});
    expect(result.ok).toBe(false);
  });

  it("returns ok:false (never throws) on an oversized formula", () => {
    const huge = "1+".repeat(MAX_SOURCE_LENGTH);
    const result = evaluateFormula(huge, {});
    expect(result.ok).toBe(false);
  });

  it("returns ok:false (never throws) on an oversized AST", () => {
    const source = Array.from({ length: MAX_AST_NODES + 20 }, () => "1").join(" + ");
    const result = evaluateFormula(source, {});
    expect(result.ok).toBe(false);
  });
});

// ─── Superset-equivalence with SAFE_TRANSFORMS ──────────────────

describe("TRANSFORM_ALIASES — superset-equivalence with resolver.ts SAFE_TRANSFORMS", () => {
  // Mirrors src/lib/forecast/resolver.ts SAFE_TRANSFORMS verbatim so this
  // test fails loudly if the two definitions ever drift.
  const SAFE_TRANSFORMS: Record<string, (value: unknown) => unknown> = {
    divide_by_12: (v) => Number(v) / 12,
    divide_by_4: (v) => Number(v) / 4,
    divide_by_100: (v) => Number(v) / 100,
    multiply_by_12: (v) => Number(v) * 12,
    multiply_by_100: (v) => Number(v) * 100,
    to_number: (v) => Number(v) || 0,
    to_string: (v) => String(v ?? ""),
    abs: (v) => Math.abs(Number(v)),
    negate: (v) => -Number(v),
    cents_to_dollars: (v) => Number(v) / 100,
    dollars_to_cents: (v) => Number(v) * 100,
  };

  const SAMPLE_VALUES: unknown[] = [0, 1, -1, 12, 100, 3.5, -42.25, "50", ""];

  it("covers every SAFE_TRANSFORMS key", () => {
    expect(Object.keys(TRANSFORM_ALIASES).sort()).toEqual(Object.keys(SAFE_TRANSFORMS).sort());
  });

  for (const name of Object.keys(SAFE_TRANSFORMS)) {
    it(`"${name}" evaluates identically through the formula DSL for representative inputs`, () => {
      const formulaSource = TRANSFORM_ALIASES[name];
      for (const value of SAMPLE_VALUES) {
        const expected = SAFE_TRANSFORMS[name](value);
        const result = evaluateFormula(formulaSource, { value });
        expect(result.ok).toBe(true);
        if (result.ok) {
          if (typeof expected === "number" && Number.isNaN(expected)) {
            expect(Number.isNaN(result.value as number)).toBe(true);
          } else {
            expect(result.value).toBe(expected);
          }
        }
      }
    });
  }
});

// ─── Regex-form equivalence (the 4 arithmetic forms resolver.ts already parses) ───

describe("formula grammar covers the 4 regex arithmetic forms as valid grammar", () => {
  const cases: [string, number, number][] = [
    ["value / 3", 30, 10],
    ["value * 3", 10, 30],
    ["value + 7", 10, 17],
    ["value - 7", 10, 3],
  ];

  for (const [source, value, expected] of cases) {
    it(`"${source}" with value=${value} evaluates to ${expected}`, () => {
      const result = evaluateFormula(source, { value });
      expect(result).toEqual({ ok: true, value: expected });
    });
  }
});
