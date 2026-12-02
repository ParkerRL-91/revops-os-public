import { describe, it, expect } from "vitest";
import { validateRecipeConfig } from "./engine";
import type { FilterRule, RecipeConfig } from "@/types";

// Comparison values are checked at validation so a recipe never
// saves with a value it cannot compare.

function config(rules: FilterRule[], overrides: Partial<RecipeConfig> = {}): RecipeConfig {
  return {
    baseObject: "deals",
    joins: [],
    fields: [{ object: "deals", property: "dealname", alias: "dealname" }],
    computedFields: [],
    filters: { operator: "AND", rules },
    groupBy: [],
    orderBy: [],
    aggregations: [],
    having: null,
    limit: null,
    schedule: null,
    changeAlertThreshold: null,
    ...overrides,
  };
}

const rule = (op: string, value: unknown, field = "deals.closedate"): FilterRule =>
  ({ field, op, value }) as FilterRule;

describe("comparison values", () => {
  for (const [op, value] of [
    ["gt", "2026-01-01"],
    ["gte", "2026-01-01T09:30:00Z"],
    ["lt", "100"],
    ["lte", 100],
    ["gt", "-12.5"],
    ["between", "2026-01-01,2026-03-31"],
    ["between", "10, 20"],
    ["in_last_days", "30"],
    ["in_last_days", 7],
  ] as const) {
    it(`accepts ${op} ${JSON.stringify(value)}`, () => {
      expect(validateRecipeConfig(config([rule(op, value)]))).toEqual([]);
    });
  }

  for (const [op, value] of [
    ["gt", "abc"],
    ["gt", ""],
    ["lt", "1,000"],
    ["gte", "2026-13-01"],
    ["between", "2026-01-01"],
    ["between", "10,2026-01-01"],
    ["between", ","],
    ["in_last_days", "x"],
    ["in_last_days", "0"],
    ["in_last_days", "1.5"],
    ["in_last_days", ""],
  ] as const) {
    it(`rejects ${op} ${JSON.stringify(value)} with a specific message`, () => {
      const errors = validateRecipeConfig(config([rule(op, value)]));
      expect(errors.length).toBe(1);
      expect(errors[0]).toContain('"deals.closedate"');
      expect(errors[0]).toMatch(/number|date|days/i);
    });
  }

  it("a HAVING rule on an aggregate must compare with a number", () => {
    const base = {
      fields: [],
      groupBy: ["deals.dealstage"],
      aggregations: [{ field: "deals.amount", function: "SUM" as const, alias: "total" }],
    };
    expect(validateRecipeConfig(config([], { ...base, having: { operator: "AND", rules: [rule("gt", "1000", "total")] } }))).toEqual([]);
    expect(
      validateRecipeConfig(config([], { ...base, having: { operator: "AND", rules: [rule("gt", "2026-01-01", "total")] } })).join(" ")
    ).toMatch(/number/i);
  });

  it("leaves equality, text and null operators alone", () => {
    expect(
      validateRecipeConfig(
        config([rule("eq", ""), rule("contains", "x"), rule("is_null", ""), rule("in", "a,b"), rule("this_year", "")])
      )
    ).toEqual([]);
  });
});
