/**
 * Conditions: every operator the settings condition builder can produce, built through the
 * builder's own model (newRow, withOperator, withValue, conditionToJson), on deal properties of each
 * type and on present, other, missing, null and empty values, plus nested AND, OR and NOT. Every
 * expected match is hand-derived from the operator semantics in rules/evaluate.ts; evaluateChecked
 * also asserts each result is a boolean, the inputs are not mutated, and a re-run agrees. A pricing
 * rule gated by a nested condition discounts exactly when the hand-written truth table says so.
 */
import { describe, expect, it } from "vitest";
import {
  addAt,
  buildFieldCatalog,
  conditionFromJson,
  conditionToJson,
  newRow,
  OPERATORS,
  operatorForRow,
  withOperator,
  withValue,
  type CondGroup,
  type CondItem,
  type CondRow,
  type FieldDef,
  type FieldKind,
} from "@/components/settings/quoting/condition-model";
import { ctxOf, evaluateChecked, line, priceChecked, rule } from "./support";

const SCHEMA = {
  deals: [
    { name: "dealname", label: "Deal name", type: "string" },
    { name: "dealtype", label: "Deal type", type: "enumeration" },
    { name: "amount", label: "Amount", type: "number" },
    { name: "closedate", label: "Close date", type: "date" },
    { name: "pricing_confirmed", label: "Pricing confirmed", type: "boolean" },
  ],
  companies: [{ name: "country", label: "Country", type: "string" }],
};
const CATALOG = buildFieldCatalog(SCHEMA);
const field = (key: string): FieldDef => CATALOG.find((f) => f.key === key)!;

function leafFor(fieldKey: string, opKey: string, value: string | string[]): CondRow {
  const f = field(fieldKey);
  const row = withOperator(newRow(f), f, opKey);
  return withValue(row, f, value);
}

const MISSING = Symbol("missing");
type Val = string | null | typeof MISSING;
const dealWith = (property: string, v: Val) => (v === MISSING ? {} : { [property]: v });

interface Case {
  field: string;
  value: string | string[];
  /** Deal values tried, in order. */
  values: Val[];
  /** Expected match per operator key, aligned with `values`. */
  expect: Record<string, boolean[]>;
}

const CASES: Record<"string" | "enumeration" | "number" | "boolean" | "date", Case> = {
  string: {
    field: "deal.dealname",
    value: "acme",
    values: ["ACME renewal", "Globex", MISSING, null, ""],
    expect: {
      EQ: [false, false, false, false, false],
      NEQ: [true, true, false, false, true],
      CONTAINS: [true, false, false, false, false],
      "not:CONTAINS": [false, true, true, true, true],
      IN: [false, false, false, false, false],
      "not:IN": [true, true, true, true, true],
      HAS: [true, true, false, false, false],
      "not:HAS": [false, false, true, true, true],
    },
  },
  enumeration: {
    field: "deal.dealtype",
    value: "newbusiness",
    values: ["newbusiness", "existingbusiness", MISSING, null, ""],
    expect: {
      EQ: [true, false, false, false, false],
      // "is not" fails closed on a missing value; a negated "is" would match it (rules engine gotcha).
      NEQ: [false, true, false, false, true],
      IN: [true, false, false, false, false],
      "not:IN": [false, true, true, true, true],
      HAS: [true, true, false, false, false],
      "not:HAS": [false, false, true, true, true],
    },
  },
  number: {
    field: "deal.amount",
    value: "5000",
    values: ["5000", "5000.01", "4999.99", "1e4", "5000.00", "5000.0", MISSING, null, ""],
    expect: {
      // Numeric equals compares numbers (stored as GTE and LTE), so 5000.00 is 5000.
      "num:EQ": [true, false, false, false, true, true, false, false, false],
      // Numeric "does not equal" stays closed on a missing or empty value, as the text NEQ does on a missing one.
      "num:NEQ": [false, true, true, true, false, false, false, false, false],
      GT: [false, true, false, true, false, false, false, false, false],
      GTE: [true, true, false, true, true, true, false, false, false],
      LT: [false, false, true, false, false, false, false, false, false],
      LTE: [true, false, true, false, true, true, false, false, false],
      HAS: [true, true, true, true, true, true, false, false, false],
      "not:HAS": [false, false, false, false, false, false, true, true, true],
    },
  },
  boolean: {
    field: "deal.pricing_confirmed",
    value: "true",
    values: ["true", "false", MISSING, null, ""],
    expect: {
      EQ: [true, false, false, false, false],
      HAS: [true, true, false, false, false],
      "not:HAS": [false, false, true, true, true],
    },
  },
  date: {
    field: "deal.closedate",
    value: "2026-03-31",
    values: ["2026-03-31", "2026-03-31T09:00:00.000Z", "2026-04-01T00:00:00Z", MISSING, null, ""],
    expect: {
      CONTAINS: [true, true, false, false, false, false],
      "not:CONTAINS": [false, false, true, true, true, true],
      HAS: [true, true, true, false, false, false],
      "not:HAS": [false, false, false, true, true, true],
    },
  },
};

describe("every builder operator on every deal property type", () => {
  for (const [kind, c] of Object.entries(CASES) as Array<[keyof typeof CASES, Case]>) {
    it(`covers every ${kind} operator the builder offers`, () => {
      expect(Object.keys(c.expect).sort()).toEqual(OPERATORS[kind as FieldKind].map((o) => o.key).sort());
    });
    for (const choice of OPERATORS[kind as FieldKind]) {
      it(`${kind}: "${choice.label}" (${choice.key})`, () => {
        const listValue = choice.input === "list-text" || choice.input === "enum-multi" ? [String(c.value), "other"] : c.value;
        const json = conditionToJson(leafFor(c.field, choice.key, listValue));
        expect(conditionFromJson(json)).toMatchObject({ ok: true });
        const property = c.field.split(".")[1];
        c.values.forEach((v, i) => {
          const result = evaluateChecked(json, { deal: dealWith(property, v), company: {}, lineItems: [] });
          expect(result, `${choice.key} on ${String(v === MISSING ? "missing" : JSON.stringify(v))}`).toBe(c.expect[choice.key][i]);
        });
      });
    }
  }

  it("matches a deal amount HubSpot returns as 5000.00 against a numeric equals of 5000", () => {
    const json = conditionToJson(leafFor("deal.amount", "num:EQ", "5000"));
    expect(evaluateChecked(json, { deal: { amount: "5000.00" }, company: {}, lineItems: [] })).toBe(true);
    expect(evaluateChecked(json, { deal: { amount: "5000.5" }, company: {}, lineItems: [] })).toBe(false);
  });

  it("keeps a hand-written text EQ on a number field as text, labeled as exact rather than numeric", () => {
    const f = field("deal.amount");
    const parsed = conditionFromJson({ op: "EQ", source: "deal", property: "amount", value: "5000" }) as { state: CondRow };
    expect(operatorForRow(parsed.state, f.kind).label).toBe("is exactly");
    expect(conditionToJson(parsed.state)).toEqual({ op: "EQ", source: "deal", property: "amount", value: "5000" });
  });

  it("reads a company property from the company record, not the deal", () => {
    const json = conditionToJson(leafFor("company.country", "EQ", "Germany"));
    expect(evaluateChecked(json, { deal: { country: "Germany" }, company: {}, lineItems: [] })).toBe(false);
    expect(evaluateChecked(json, { deal: {}, company: { country: "Germany" }, lineItems: [] })).toBe(true);
  });
});

describe("every builder line-item operator", () => {
  const items = [
    { sku: "Seat-Pro-100", productId: "11", amount: "1200.50", quantity: "1", recurringBillingPeriod: "annually" },
    { sku: "SRV-IMPL", productId: "22", amount: "800", quantity: "1", recurringBillingPeriod: null },
  ];
  const CASE: Record<string, { field: string; value: string | string[]; withItems: boolean; empty: boolean }> = {
    HAS_SKU: { field: "lineItems.sku", value: "SRV-IMPL", withItems: true, empty: false },
    "not:HAS_SKU": { field: "lineItems.sku", value: "SRV-IMPL", withItems: false, empty: true },
    SKU_PREFIX: { field: "lineItems.sku", value: "Seat-", withItems: true, empty: false },
    "not:SKU_PREFIX": { field: "lineItems.sku", value: "Seat-", withItems: false, empty: true },
    PRODUCT_ID_IN: { field: "lineItems.product", value: ["22", "99"], withItems: true, empty: false },
    "not:PRODUCT_ID_IN": { field: "lineItems.product", value: ["22", "99"], withItems: false, empty: true },
    HAS_RECURRING: { field: "lineItems.recurring", value: "", withItems: true, empty: false },
    "not:HAS_RECURRING": { field: "lineItems.recurring", value: "", withItems: false, empty: true },
    // 1200.50 + 800 = 2000.50.
    TOTAL_GT: { field: "lineItems.total", value: "2000", withItems: true, empty: false },
    "not:TOTAL_GT": { field: "lineItems.total", value: "2000", withItems: false, empty: true },
    COUNT_GT: { field: "lineItems.count", value: "1", withItems: true, empty: false },
    "not:COUNT_GT": { field: "lineItems.count", value: "1", withItems: false, empty: true },
  };

  it("covers every line-item operator the builder offers", () => {
    const offered = (["li-sku", "li-product", "li-recurring", "li-total", "li-count"] as FieldKind[]).flatMap((k) => OPERATORS[k].map((o) => o.key));
    expect(Object.keys(CASE).sort()).toEqual([...new Set(offered)].sort());
  });

  for (const [key, c] of Object.entries(CASE)) {
    it(`${key} on a deal with lines and on a deal without`, () => {
      const json = conditionToJson(leafFor(c.field, key, c.value));
      for (const [lineItems, want] of [
        [items, c.withItems],
        [[], c.empty],
      ] as const) {
        const result = evaluateChecked(json, { deal: {}, company: {}, lineItems });
        expect(result, `${key} with ${lineItems.length} lines`).toBe(want);
      }
    });
  }

  it("TOTAL_GT is strict at the boundary and sums text amounts", () => {
    const at = conditionToJson(leafFor("lineItems.total", "TOTAL_GT", "2000.5"));
    // 1200.50 + 800 = 2000.50, which is not strictly greater than 2000.5.
    expect(evaluateChecked(at, { deal: {}, company: {}, lineItems: items })).toBe(false);
    expect(evaluateChecked(conditionToJson(leafFor("lineItems.total", "TOTAL_GT", "2000.49")), { deal: {}, company: {}, lineItems: items })).toBe(true);
  });
});

// ── Raw engine leaves (no builder in between) ──────────────────────────────────

describe("raw property leaves give their hand-derived truth table", () => {
  // Each expectation is read off evaluatePropertyLeaf in rules/evaluate.ts: EQ/NEQ/IN compare as
  // strings and fail closed on a missing (null/undefined) value; GT/LT compare Number(...) and an
  // empty or missing value is NaN, so never matches; CONTAINS is case-insensitive and fails closed
  // on missing; HAS is false only for null, undefined and "".
  const P = "p";
  const MISS = Symbol("miss");
  type V = unknown;
  const TABLE: Array<[string, Record<string, unknown>, Array<[V, boolean]>]> = [
    ["EQ acme", { op: "EQ", property: P, value: "acme" }, [["acme", true], ["ACME", false], ["acme ", false], [MISS, false], [null, false], ["", false]]],
    ["EQ 5 (string compare)", { op: "EQ", property: P, value: 5 }, [["5", true], [5, true], ["5.0", false]]],
    ["NEQ acme", { op: "NEQ", property: P, value: "acme" }, [["acme", false], ["other", true], ["", true], [MISS, false], [null, false]]],
    ["IN [a, 1]", { op: "IN", property: P, value: ["a", "1"] }, [["a", true], [1, true], ["A", false], [MISS, false], [null, false]]],
    ["NOT IN [a, 1]", { op: "NOT", child: { op: "IN", property: P, value: ["a", "1"] } }, [["a", false], ["b", true], [MISS, true]]],
    ["GT 10", { op: "GT", property: P, value: 10 }, [["11", true], ["10", false], ["10.01", true], ["", false], ["abc", false], [MISS, false], [null, false]]],
    ["GTE 10", { op: "GTE", property: P, value: "10" }, [["10.00", true], ["9.99", false], [MISS, false]]],
    ["LT 10", { op: "LT", property: P, value: 10 }, [["9.99", true], ["10", false], ["-1", true], ["", false], [MISS, false], [null, false]]],
    ["LTE 10", { op: "LTE", property: P, value: 10 }, [["10", true], ["10.001", false], [MISS, false]]],
    ["CONTAINS Acme", { op: "CONTAINS", property: P, value: "Acme" }, [["big ACME co", true], ["acm", false], [MISS, false], [null, false], ["", false]]],
    ["HAS", { op: "HAS", property: P }, [["x", true], [0, true], [false, true], ["", false], [null, false], [MISS, false]]],
    ["NOT HAS (empty)", { op: "NOT", child: { op: "HAS", property: P } }, [["x", false], ["", true], [null, true], [MISS, true]]],
  ];
  for (const [label, node, rows] of TABLE) {
    it(label, () => {
      for (const [v, want] of rows) {
        const deal = v === MISS ? {} : { [P]: v };
        expect(evaluateChecked(node, { deal, company: {}, lineItems: [] }), `${label} on ${v === MISS ? "missing" : JSON.stringify(v)}`).toBe(want);
      }
    });
  }
});

// ── Nested AND / OR / NOT ─────────────────────────────────────────────────────

const A = () => leafFor("deal.dealtype", "EQ", "newbusiness");
const B = () => leafFor("deal.amount", "GT", "10000");
const C = () => leafFor("deal.closedate", "CONTAINS", "2026");
const D = () => leafFor("lineItems.recurring", "HAS_RECURRING", "");

function negate<T extends CondItem>(item: T): T {
  return { ...item, negated: !item.negated };
}
const group = (join: "ALL" | "ANY", items: CondItem[], negated = false): CondGroup => ({ kind: "group", join, negated, items });

// A and (B or not (C and D))
const NESTED = group("ALL", [A(), group("ANY", [B(), group("ALL", [C(), D()], true)])]);
const nestedTruth = (a: boolean, b: boolean, c: boolean, d: boolean) => a && (b || !(c && d));

// not (A or B) or (not C and D)
const NESTED_2 = group("ANY", [group("ANY", [A(), B()], true), group("ALL", [negate(C()), D()])]);
const nested2Truth = (a: boolean, b: boolean, c: boolean, d: boolean) => !(a || b) || (!c && d);

function contextFor(a: boolean, b: boolean, c: boolean, d: boolean) {
  return {
    deal: { dealtype: a ? "newbusiness" : "renewal", amount: b ? "25000" : "9000", closedate: c ? "2026-06-30" : "2025-12-31" },
    company: {},
    lineItems: [{ sku: "X", recurringBillingPeriod: d ? "monthly" : null }],
  };
}

describe("nested AND, OR and NOT", () => {
  const combos = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => [!!(n & 8), !!(n & 4), !!(n & 2), !!(n & 1)] as const);

  for (const [name, tree, truth] of [
    ["A and (B or not (C and D))", NESTED, nestedTruth],
    ["not (A or B) or (not C and D)", NESTED_2, nested2Truth],
  ] as const) {
    it(`${name} matches its truth table on all 16 combinations`, () => {
      const json = conditionToJson(tree);
      expect(conditionToJson((conditionFromJson(json) as { state: CondItem }).state)).toEqual(json);
      for (const [a, b, c, d] of combos) {
        expect(evaluateChecked(json, contextFor(a, b, c, d)), `${a}${b}${c}${d}`).toBe(truth(a, b, c, d));
      }
    });
  }

  it("builds the same nested tree through addAt as by hand", () => {
    let root: CondItem | null = null;
    root = addAt(root, [], A());
    root = addAt(root, [], group("ANY", [B()]));
    root = addAt(root, [1], group("ALL", [C(), D()], true));
    expect(conditionToJson(root)).toEqual(conditionToJson(NESTED));
  });

  it("gates a pricing rule exactly where the truth table holds, on all 16 combinations", () => {
    const when = conditionToJson(NESTED);
    const rules = [rule("gated", 1, { all: true }, { type: "discount", percent: 20 }, when)];
    for (const [a, b, c, d] of combos) {
      const ctx = { ...ctxOf("USD", [line("L", "X", 2, 50, { recurringBillingPeriod: d ? "monthly" : null })]), deal: { currency: "USD", ...contextFor(a, b, c, d).deal } };
      const result = priceChecked(rules, ctx);
      // List 2 x 50 = 100.00; the 20% discount fires only when the condition holds: 100 x 0.8 = 80.00.
      const fires = nestedTruth(a, b, c, d);
      expect(result.totals.computed).toBe(fires ? 80 : 100);
      expect(result.lines[0].discountPercent).toBe(fires ? 20 : 0);
      expect(result.unmatchedLines).toEqual(fires ? [] : ["L"]);
      expect(result.lines[0].appliedRules.map((r) => r.ruleId)).toEqual(fires ? ["gated"] : []);
    }
  });
});
