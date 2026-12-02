import { describe, it, expect } from "vitest";
import {
  legacyFiltersToGroup,
  filterRuleToSql,
  filtersToSql,
  compileToSql,
  sanitizeField,
  evaluateInMemory,
  filterGroupSchema,
  type FilterRule,
  type FilterGroup,
} from "./index";

/**
 * Legacy-parity snapshot: the SQL emitted for a
 * legacy flat FilterRule[] must be byte-for-byte identical to the
 * pre-extraction `filterRuleToSql`/`filtersToSql` in
 * src/lib/data-quality/engine.ts. These expected strings were copied from
 * that implementation before extraction — do not "clean up" formatting here.
 */
describe("legacy parity — filterRuleToSql", () => {
  it("eq", () => {
    const r = filterRuleToSql({ field: "amount", operator: "eq", value: "100" }, 1);
    expect(r).toEqual({ clause: `properties->>'amount' = $1`, params: ["100"], nextIdx: 2 });
  });

  it("neq", () => {
    const r = filterRuleToSql({ field: "amount", operator: "neq", value: "100" }, 3);
    expect(r).toEqual({
      clause: `(properties->>'amount' IS NULL OR properties->>'amount' != $3)`,
      params: ["100"],
      nextIdx: 4,
    });
  });

  it("gt", () => {
    const r = filterRuleToSql({ field: "amount", operator: "gt", value: 50 }, 1);
    expect(r).toEqual({
      clause: `NULLIF(properties->>'amount', '')::numeric > $1::numeric`,
      params: [50],
      nextIdx: 2,
    });
  });

  it("gte", () => {
    const r = filterRuleToSql({ field: "amount", operator: "gte", value: 50 }, 1);
    expect(r).toEqual({
      clause: `NULLIF(properties->>'amount', '')::numeric >= $1::numeric`,
      params: [50],
      nextIdx: 2,
    });
  });

  it("lt", () => {
    const r = filterRuleToSql({ field: "amount", operator: "lt", value: 50 }, 1);
    expect(r).toEqual({
      clause: `NULLIF(properties->>'amount', '')::numeric < $1::numeric`,
      params: [50],
      nextIdx: 2,
    });
  });

  it("lte", () => {
    const r = filterRuleToSql({ field: "amount", operator: "lte", value: 50 }, 1);
    expect(r).toEqual({
      clause: `NULLIF(properties->>'amount', '')::numeric <= $1::numeric`,
      params: [50],
      nextIdx: 2,
    });
  });

  it("contains", () => {
    const r = filterRuleToSql({ field: "name", operator: "contains", value: "acme" }, 1);
    expect(r).toEqual({
      clause: `properties->>'name' ILIKE '%' || $1 || '%'`,
      params: ["acme"],
      nextIdx: 2,
    });
  });

  it("is_empty", () => {
    const r = filterRuleToSql({ field: "amount", operator: "is_empty" }, 1);
    expect(r).toEqual({
      clause: `(properties->>'amount' IS NULL OR properties->>'amount' = '')`,
      params: [],
      nextIdx: 1,
    });
  });

  it("is_not_empty", () => {
    const r = filterRuleToSql({ field: "amount", operator: "is_not_empty" }, 1);
    expect(r).toEqual({
      clause: `(properties->>'amount' IS NOT NULL AND properties->>'amount' != '')`,
      params: [],
      nextIdx: 1,
    });
  });

  // an unknown operator used to compile to TRUE, so a stored rule
  // with a typo matched every record (a segment bucket swallowed every row; a
  // data-quality check failed every record). It now throws, naming the rule.
  it("unknown operator throws a descriptive error instead of compiling to TRUE", () => {
    // @ts-expect-error deliberately invalid operator to exercise the default branch
    expect(() => filterRuleToSql({ field: "amount", operator: "bogus" }, 1)).toThrow(
      /Unsupported rule operator "bogus" on field "amount".*eq, neq, gt, gte, lt, lte, contains, is_empty, is_not_empty/
    );
  });

  it("filtersToSql and compileToSql surface an unknown operator anywhere in the list", () => {
    const rules = [
      { field: "amount", operator: "gt", value: 1 },
      { field: "dealstage", operator: "equals", value: "won" },
    ] as unknown as FilterRule[];
    expect(() => filtersToSql(rules, "all", 1)).toThrow(/"equals"/);
    expect(() => compileToSql({ match: "any", rules }, 1)).toThrow(/"equals"/);
  });
});

describe("legacy parity — filtersToSql", () => {
  const filters: FilterRule[] = [
    { field: "amount", operator: "is_empty" },
    { field: "stage", operator: "eq", value: "closedwon" },
  ];

  it("empty filter list is TRUE", () => {
    expect(filtersToSql([], "all", 3)).toEqual({ clause: "TRUE", params: [], nextIdx: 3 });
  });

  it("match=all joins with AND, params/idx continue from startIdx", () => {
    const r = filtersToSql(filters, "all", 3);
    expect(r).toEqual({
      clause: `((properties->>'amount' IS NULL OR properties->>'amount' = '') AND properties->>'stage' = $3)`,
      params: ["closedwon"],
      nextIdx: 4,
    });
  });

  it("match=any joins with OR", () => {
    const r = filtersToSql(filters, "any", 3);
    expect(r).toEqual({
      clause: `((properties->>'amount' IS NULL OR properties->>'amount' = '') OR properties->>'stage' = $3)`,
      params: ["closedwon"],
      nextIdx: 4,
    });
  });
});

describe("sanitizeField", () => {
  it("strips everything outside [a-zA-Z0-9_]", () => {
    expect(sanitizeField("amount")).toBe("amount");
    expect(sanitizeField("amount'; DROP TABLE crm_objects; --")).toBe(
      "amountDROPTABLEcrm_objects"
    );
    expect(sanitizeField("field.with.dots")).toBe("fieldwithdots");
    expect(sanitizeField("field-with-dash")).toBe("fieldwithdash");
  });
});

describe("injection safety", () => {
  it("a malicious field name cannot escape the properties->> path", () => {
    const malicious = "x'); DROP TABLE crm_objects; --";
    const r = filterRuleToSql({ field: malicious, operator: "eq", value: "1" }, 1);
    expect(r.clause).not.toContain("DROP TABLE");
    // Only the two fixed wrapper quotes around the sanitized field survive
    // no quote/paren/semicolon from the malicious input reaches the clause.
    expect(r.clause).toBe(`properties->>'xDROPTABLEcrm_objects' = $1`);
    expect(r.clause).toContain("$1");
  });

  it("a malicious value is always bound as a parameter, never interpolated", () => {
    const malicious = "'; DROP TABLE crm_objects; --";
    const r = filterRuleToSql({ field: "name", operator: "contains", value: malicious }, 1);
    expect(r.clause).not.toContain("DROP TABLE");
    expect(r.params).toEqual([malicious]);
  });

  it("compileToSql on a FilterGroup produces parameterized SQL for every operator", () => {
    const group: FilterGroup = {
      match: "any",
      rules: [
        { field: "a'; --", operator: "eq", value: "x" },
        { field: "b", operator: "contains", value: "'; --" },
      ],
    };
    const r = compileToSql(group, 1);
    expect(r.clause).not.toMatch(/DROP|--/);
    expect(r.params).toEqual(["x", "'; --"]);
  });
});

// ─── SQL / in-memory parity matrix ──────────────────────────────
// Same fixture, same operators, evaluated both ways: the in-memory evaluator
// must agree with what the SQL clause would select for every case.

interface ParityCase {
  name: string;
  properties: Record<string, unknown>;
  group: FilterGroup;
  expected: boolean;
}

const PARITY_CASES: ParityCase[] = [
  {
    name: "eq match",
    properties: { stage: "closedwon" },
    group: { match: "all", rules: [{ field: "stage", operator: "eq", value: "closedwon" }] },
    expected: true,
  },
  {
    name: "eq mismatch",
    properties: { stage: "open" },
    group: { match: "all", rules: [{ field: "stage", operator: "eq", value: "closedwon" }] },
    expected: false,
  },
  {
    name: "neq with missing field is a pass (NULL != x is true in SQL's NULL-safe rewrite)",
    properties: {},
    group: { match: "all", rules: [{ field: "stage", operator: "neq", value: "closedwon" }] },
    expected: true,
  },
  {
    name: "gt numeric",
    properties: { amount: "150" },
    group: { match: "all", rules: [{ field: "amount", operator: "gt", value: 100 }] },
    expected: true,
  },
  {
    name: "gt with empty string is not > anything (NULLIF makes it NULL)",
    properties: { amount: "" },
    group: { match: "all", rules: [{ field: "amount", operator: "gt", value: 0 }] },
    expected: false,
  },
  {
    name: "gte boundary",
    properties: { amount: "100" },
    group: { match: "all", rules: [{ field: "amount", operator: "gte", value: 100 }] },
    expected: true,
  },
  {
    name: "lt numeric",
    properties: { amount: "50" },
    group: { match: "all", rules: [{ field: "amount", operator: "lt", value: 100 }] },
    expected: true,
  },
  {
    name: "lte boundary",
    properties: { amount: "100" },
    group: { match: "all", rules: [{ field: "amount", operator: "lte", value: 100 }] },
    expected: true,
  },
  {
    name: "contains case-insensitive",
    properties: { name: "Acme Corp" },
    group: { match: "all", rules: [{ field: "name", operator: "contains", value: "acme" }] },
    expected: true,
  },
  {
    name: "is_empty on missing field",
    properties: {},
    group: { match: "all", rules: [{ field: "amount", operator: "is_empty" }] },
    expected: true,
  },
  {
    name: "is_empty on empty string",
    properties: { amount: "" },
    group: { match: "all", rules: [{ field: "amount", operator: "is_empty" }] },
    expected: true,
  },
  {
    name: "is_not_empty on populated field",
    properties: { amount: "5" },
    group: { match: "all", rules: [{ field: "amount", operator: "is_not_empty" }] },
    expected: true,
  },
  {
    name: "match=all requires every rule",
    properties: { amount: "5", stage: "open" },
    group: {
      match: "all",
      rules: [
        { field: "amount", operator: "is_not_empty" },
        { field: "stage", operator: "eq", value: "closedwon" },
      ],
    },
    expected: false,
  },
  {
    name: "match=any requires at least one rule",
    properties: { amount: "5", stage: "open" },
    group: {
      match: "any",
      rules: [
        { field: "amount", operator: "is_not_empty" },
        { field: "stage", operator: "eq", value: "closedwon" },
      ],
    },
    expected: true,
  },
  {
    name: "empty rule list matches everything",
    properties: { anything: "goes" },
    group: { match: "all", rules: [] },
    expected: true,
  },
];

/** Evaluates a FilterGroup's SQL clause against one record, in JS, using the same
 * semantics Postgres would apply (JSONB text values, NULLIF-guarded numeric casts,
 * ILIKE). This is a small reference interpreter of the *compiled SQL string's*
 * meaning — independent of evaluateInMemory's implementation — so the parity
 * test isn't just comparing evaluateInMemory to itself. */
function sqlSemantics(properties: Record<string, unknown>, group: FilterGroup): boolean {
  const get = (field: string) => properties[field];
  const isNullOrEmpty = (v: unknown) => v === undefined || v === null || v === "";

  const results = group.rules.map((rule) => {
    const raw = get(rule.field);
    switch (rule.operator) {
      case "eq":
        return String(raw ?? "") === String(rule.value ?? "");
      case "neq":
        return isNullOrEmpty(raw) || String(raw) !== String(rule.value ?? "");
      case "gt":
      case "gte":
      case "lt":
      case "lte": {
        if (isNullOrEmpty(raw)) return false;
        const n = Number(raw);
        const target = Number(rule.value ?? 0);
        if (rule.operator === "gt") return n > target;
        if (rule.operator === "gte") return n >= target;
        if (rule.operator === "lt") return n < target;
        return n <= target;
      }
      case "contains":
        return String(raw ?? "").toLowerCase().includes(String(rule.value ?? "").toLowerCase());
      case "is_empty":
        return isNullOrEmpty(raw);
      case "is_not_empty":
        return !isNullOrEmpty(raw);
      default:
        return true;
    }
  });

  if (group.rules.length === 0) return true;
  return group.match === "any" ? results.some(Boolean) : results.every(Boolean);
}

describe("SQL / in-memory parity", () => {
  for (const c of PARITY_CASES) {
    it(c.name, () => {
      const memResult = evaluateInMemory(c.properties, c.group);
      const sqlResult = sqlSemantics(c.properties, c.group);
      expect(memResult).toBe(c.expected);
      expect(sqlResult).toBe(c.expected);
      expect(memResult).toBe(sqlResult);
    });
  }
});

describe("legacyFiltersToGroup adapter", () => {
  it("adapts a flat FilterRule[] + match into a FilterGroup verbatim", () => {
    const filters: FilterRule[] = [{ field: "amount", operator: "is_empty" }];
    const group = legacyFiltersToGroup(filters, "any");
    expect(group).toEqual({ match: "any", rules: filters });
  });

  it("the adapted group compiles to the same SQL as calling filtersToSql directly", () => {
    const filters: FilterRule[] = [
      { field: "amount", operator: "is_empty" },
      { field: "stage", operator: "eq", value: "closedwon" },
    ];
    const group = legacyFiltersToGroup(filters, "all");
    expect(compileToSql(group, 3)).toEqual(filtersToSql(filters, "all", 3));
  });
});

// ─── filterGroupSchema ────────────────────────
// Validation guard: an admin-supplied FilterGroup (e.g. the bookings
// classification-preview endpoint's candidate rules) must be rejected before
// it ever reaches evaluateInMemory/compileToSql when malformed, and must
// round-trip a well-formed group unchanged.

describe("filterGroupSchema — validation guard", () => {
  it("accepts a well-formed group and round-trips it unchanged", () => {
    const group: FilterGroup = {
      match: "any",
      rules: [
        { field: "dealtype", operator: "contains", value: "renewal" },
        { field: "amount", operator: "gte", value: 1000 },
      ],
    };
    const result = filterGroupSchema.safeParse(group);
    expect(result.success).toBe(true);
    expect(result.success && result.data).toEqual(group);
  });

  it("accepts an empty rule list (matches everything, per evaluateInMemory)", () => {
    expect(filterGroupSchema.safeParse({ match: "all", rules: [] }).success).toBe(true);
  });

  it("rejects an unknown operator", () => {
    const result = filterGroupSchema.safeParse({
      match: "all",
      rules: [{ field: "dealtype", operator: "not_a_real_operator", value: "x" }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects an invalid match mode", () => {
    const result = filterGroupSchema.safeParse({ match: "xor", rules: [] });
    expect(result.success).toBe(false);
  });

  it("rejects a rule with an empty field name", () => {
    const result = filterGroupSchema.safeParse({
      match: "all",
      rules: [{ field: "", operator: "eq", value: "x" }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects a completely malformed shape (never throws)", () => {
    expect(() => filterGroupSchema.safeParse("not a filter group")).not.toThrow();
    expect(filterGroupSchema.safeParse("not a filter group").success).toBe(false);
  });
});
