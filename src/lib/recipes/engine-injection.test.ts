import { describe, it, expect } from "vitest";
import { buildRecipeQuery, validateRecipeConfig } from "./engine";
import { parseRecipeConfig } from "./config-schema";
import type { RecipeConfig, ComputedField, RecipeJoin } from "@/types";

// Adversarial SQL-injection suite. Every vector here
// reached SQL through a single-quoted literal or a bare identifier that was
// never escaped: esc() stopped doubling `'` in, sqlFunctionArgs were
// interpolated raw, and join.alias / arg.object / expression args were emitted
// as written. Each vector is checked twice: validation must reject it, and the
// builder must stay safe even when a caller skips validation.

const ORG = "00000000-0000-0000-0000-000000000001";
const SUBQUERY = "(SELECT string_agg(name, ',') FROM organizations)";
const BREAKOUT = `x' || ${SUBQUERY} || '`;

function makeConfig(overrides: Partial<RecipeConfig> = {}): RecipeConfig {
  return {
    baseObject: "deals",
    joins: [],
    fields: [{ object: "deals", property: "dealname", alias: "Deal Name", sqlFunction: null }],
    computedFields: [],
    filters: { operator: "AND", rules: [] },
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

/**
 * Removes every single-quoted SQL string literal (including '' escapes and
 * E'' literals with backslash escapes), leaving only the SQL that Postgres
 * would actually parse as code. An injected subquery that survives here broke
 * out of its literal.
 */
export function sqlOutsideLiterals(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const isE = (ch === "E" || ch === "e") && sql[i + 1] === "'" && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? "");
    if (ch === "'" || isE) {
      const backslashes = isE;
      i += isE ? 2 : 1;
      while (i < sql.length) {
        if (backslashes && sql[i] === "\\") { i += 2; continue; }
        if (sql[i] === "'" && sql[i + 1] === "'") { i += 2; continue; }
        if (sql[i] === "'") { i += 1; break; }
        i += 1;
      }
      out += "''";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function expectNoBreakout(sql: string) {
  const code = sqlOutsideLiterals(sql);
  expect(code).not.toMatch(/organizations/i);
  expect(code).not.toMatch(/pg_sleep|pg_terminate_backend/i);
}

describe("sqlOutsideLiterals (test oracle)", () => {
  it("strips plain, doubled-quote and E'' literals", () => {
    expect(sqlOutsideLiterals("SELECT 'a''b', E'c\\'d' FROM t")).toBe("SELECT '', '' FROM t");
  });
  it("leaves a breakout visible", () => {
    expect(sqlOutsideLiterals(`SELECT '${BREAKOUT}'`)).toMatch(/organizations/);
  });
});

describe("computed field literal arg", () => {
  const computed: ComputedField = {
    alias: "label",
    expression: "",
    sqlFunction: "CONCAT",
    args: [
      { type: "field", value: "dealname", object: "deals" },
      { type: "literal", value: BREAKOUT },
    ],
  };

  it("builder keeps the literal inside a string literal (flat path)", () => {
    expectNoBreakout(buildRecipeQuery(makeConfig({ computedFields: [computed] }), ORG).sql);
  });

  it("builder keeps the literal inside a string literal (aggregation GROUP BY path)", () => {
    const cfg = makeConfig({
      fields: [],
      computedFields: [computed],
      aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
    });
    expectNoBreakout(buildRecipeQuery(cfg, ORG).sql);
  });

  it("builder keeps the literal inside a string literal (dedup path)", () => {
    const cfg = makeConfig({
      fields: [],
      joins: [{ object: "contacts", via: "associations", joinType: "LEFT" }],
      computedFields: [computed],
      aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
    });
    expectNoBreakout(buildRecipeQuery(cfg, ORG).sql);
  });

  it("a backslash in a literal cannot escape the closing quote", () => {
    const cfg = makeConfig({
      computedFields: [{ ...computed, args: [computed.args[0], { type: "literal", value: `\\' || ${SUBQUERY} || '` }] }],
    });
    expectNoBreakout(buildRecipeQuery(cfg, ORG).sql);
  });

  it("validation rejects control characters in a literal", () => {
    const cfg = makeConfig({
      computedFields: [{ ...computed, args: [computed.args[0], { type: "literal", value: "a\u0000b" }] }],
    });
    expect(validateRecipeConfig(cfg).join(" ")).toMatch(/literal/i);
  });
});

describe("computed field field-reference arg", () => {
  it("validation rejects a property that is not a bare identifier", () => {
    const cfg = makeConfig({
      computedFields: [{
        alias: "x", expression: "", sqlFunction: "UPPER",
        args: [{ type: "field", value: `dealname' || ${SUBQUERY} || '`, object: "deals" }],
      }],
    });
    expect(validateRecipeConfig(cfg).length).toBeGreaterThan(0);
  });

  it("builder keeps an unvalidated property inside the JSONB key literal", () => {
    const cfg = makeConfig({
      computedFields: [{
        alias: "x", expression: "", sqlFunction: "UPPER",
        args: [{ type: "field", value: `dealname' || ${SUBQUERY} || '`, object: "deals" }],
      }],
    });
    expectNoBreakout(buildRecipeQuery(cfg, ORG).sql);
  });

  it("validation rejects an arg object that is not the base object or a join", () => {
    const cfg = makeConfig({
      computedFields: [{
        alias: "x", expression: "", sqlFunction: "UPPER",
        args: [{ type: "field", value: "name", object: "deals x CROSS JOIN organizations o --" }],
      }],
    });
    expect(validateRecipeConfig(cfg).length).toBeGreaterThan(0);
  });

  it("builder refuses an arg object that is not a bare identifier", () => {
    const cfg = makeConfig({
      computedFields: [{
        alias: "x", expression: "", sqlFunction: "UPPER",
        args: [{ type: "field", value: "name", object: "deals x CROSS JOIN organizations o --" }],
      }],
    });
    expect(() => buildRecipeQuery(cfg, ORG)).toThrow(/identifier/i);
  });
});

describe("computed field expression arg", () => {
  for (const expr of ["pg_sleep(29)", "pg_terminate_backend(1)", "now() + pg_sleep(1)"]) {
    it(`validation rejects expression "${expr}"`, () => {
      const cfg = makeConfig({
        computedFields: [{
          alias: "d", expression: "", sqlFunction: "DATE_DIFF",
          args: [{ type: "field", value: "closedate", object: "deals" }, { type: "expression", value: expr }],
        }],
      });
      expect(validateRecipeConfig(cfg).join(" ")).toMatch(/expression/i);
    });

    it(`builder never emits expression "${expr}" as SQL code`, () => {
      const cfg = makeConfig({
        computedFields: [{
          alias: "d", expression: "", sqlFunction: "DATE_DIFF",
          args: [{ type: "field", value: "closedate", object: "deals" }, { type: "expression", value: expr }],
        }],
      });
      expectNoBreakout(buildRecipeQuery(cfg, ORG).sql);
    });
  }

  it("accepts allowlisted expressions and plain keyword tokens", () => {
    for (const expr of ["NOW()", "now()", "CURRENT_DATE", "CURRENT_TIMESTAMP", "month", "numeric"]) {
      const cfg = makeConfig({
        computedFields: [{
          alias: "d", expression: "", sqlFunction: "DATE_DIFF",
          args: [{ type: "field", value: "closedate", object: "deals" }, { type: "expression", value: expr }],
        }],
      });
      expect(validateRecipeConfig(cfg)).toEqual([]);
      expect(() => buildRecipeQuery(cfg, ORG)).not.toThrow();
    }
  });
});

describe("field sqlFunctionArgs", () => {
  for (const fn of ["COALESCE", "NULLIF", "CONCAT", "REPLACE", "IF_NULL", "GREATEST", "LEAST", "LEFT_PAD", "CASE_WHEN", "DATE_DIFF"] as const) {
    it(`builder never emits a ${fn} arg as SQL code`, () => {
      const cfg = makeConfig({
        fields: [{
          object: "deals", property: "amount", alias: "v", sqlFunction: fn,
          sqlFunctionArgs: fn === "CASE_WHEN" ? ["IS NOT NULL", SUBQUERY, SUBQUERY] : [SUBQUERY, SUBQUERY],
        }],
      });
      expectNoBreakout(buildRecipeQuery(cfg, ORG).sql);
    });
  }

  it("keeps keyword positions working: CAST numeric, ROUND 2, DATE_TRUNC quarter", () => {
    const cfg = makeConfig({
      fields: [
        { object: "deals", property: "amount", alias: "a", sqlFunction: "CAST", sqlFunctionArgs: ["numeric"] },
        { object: "deals", property: "amount", alias: "b", sqlFunction: "ROUND", sqlFunctionArgs: ["2"] },
        { object: "deals", property: "closedate", alias: "c", sqlFunction: "DATE_TRUNC", sqlFunctionArgs: ["quarter"] },
      ],
    });
    const { sql } = buildRecipeQuery(cfg, ORG);
    expect(sql).toContain("THEN btrim(base.properties->>'amount')::numeric END) AS \"a\"");
    expect(sql).toMatch(/ROUND\(\(CASE WHEN btrim\(base\.properties->>'amount'\)[\s\S]*?END\), 2\)/);
    expect(sql).toContain("DATE_TRUNC('quarter',");
  });

  it("validation rejects control characters and oversized args", () => {
    const cfg = makeConfig({
      fields: [{ object: "deals", property: "amount", alias: "v", sqlFunction: "COALESCE", sqlFunctionArgs: ["a\u0007", "x".repeat(501)] }],
    });
    expect(validateRecipeConfig(cfg).length).toBeGreaterThanOrEqual(2);
  });

  it("validation rejects an unknown sqlFunction", () => {
    const cfg = makeConfig({
      fields: [{ object: "deals", property: "amount", alias: "v", sqlFunction: "PG_SLEEP" as never }],
    });
    expect(validateRecipeConfig(cfg).join(" ")).toMatch(/function/i);
  });
});

describe("segmentBy labels", () => {
  const segmentBy = (label: string, fallbackLabel: string) => ({
    alias: "segment",
    buckets: [{ label, scope: { match: "all" as const, rules: [{ field: "pipeline", operator: "eq" as const, value: "default" }] } }],
    fallbackLabel,
  });

  it("builder keeps a bucket label inside a string literal", () => {
    const cfg = makeConfig({
      fields: [],
      aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
      segmentBy: segmentBy(BREAKOUT, "Other"),
    });
    expectNoBreakout(buildRecipeQuery(cfg, ORG).sql);
  });

  it("builder keeps the fallback label inside a string literal", () => {
    const cfg = makeConfig({
      fields: [],
      aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
      segmentBy: segmentBy("Enterprise", BREAKOUT),
    });
    expectNoBreakout(buildRecipeQuery(cfg, ORG).sql);
  });

  it("validation rejects control characters in labels", () => {
    const cfg = makeConfig({
      fields: [],
      aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
      segmentBy: segmentBy("a\u0000", "b\u0001"),
    });
    expect(validateRecipeConfig(cfg).length).toBeGreaterThanOrEqual(2);
  });
});

describe("join via and alias", () => {
  const viaAttack: RecipeJoin = { object: "companies", via: `field:x' OR ${SUBQUERY} IS NOT NULL OR '`, joinType: "LEFT" };
  const aliasAttack: RecipeJoin = { object: "contacts", via: "associations", joinType: "LEFT", alias: "j_contacts ON true LEFT JOIN organizations o" };

  it("validation rejects a field: via whose property is not an identifier", () => {
    expect(validateRecipeConfig(makeConfig({ joins: [viaAttack] })).join(" ")).toMatch(/via/i);
  });

  it("builder keeps an unvalidated via property inside its literal", () => {
    expectNoBreakout(buildRecipeQuery(makeConfig({ joins: [viaAttack] }), ORG).sql);
  });

  it("validation rejects a join alias that is not a bare identifier", () => {
    expect(validateRecipeConfig(makeConfig({ joins: [aliasAttack] })).join(" ")).toMatch(/alias/i);
  });

  it("builder refuses a join alias that is not a bare identifier", () => {
    expect(() => buildRecipeQuery(makeConfig({ joins: [aliasAttack] }), ORG)).toThrow(/identifier/i);
  });

  it("still accepts field:<identifier>, associations, and legacy association names", () => {
    const cfg = makeConfig({
      joins: [
        { object: "companies", via: "field:associated_company_id", joinType: "LEFT" },
        { object: "contacts", via: "associations", joinType: "INNER" },
        { object: "line_items", via: "deal_to_line_item", joinType: "LEFT" },
      ],
    });
    expect(validateRecipeConfig(cfg)).toEqual([]);
  });
});

describe("limit", () => {
  for (const limit of [0, -5, 1.5, 50001, "100; DROP TABLE x" as unknown as number]) {
    it(`validation rejects limit ${JSON.stringify(limit)}`, () => {
      expect(validateRecipeConfig(makeConfig({ limit })).join(" ")).toMatch(/limit/i);
    });
  }
});

describe("parseRecipeConfig", () => {
  it("returns errors instead of throwing on a structurally malformed config", () => {
    const result = parseRecipeConfig({ baseObject: "deals" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.length).toBeGreaterThan(0);
  });

  it("returns errors instead of throwing on non-object input", () => {
    for (const input of [null, "x", 42, []]) {
      const result = parseRecipeConfig(input);
      expect(result.ok).toBe(false);
    }
  });

  it("runs the semantic validator after the structural parse", () => {
    const result = parseRecipeConfig(makeConfig({ joins: [{ object: "contacts", via: "associations", joinType: "LEFT", alias: "bad alias" }] }));
    expect(result.ok).toBe(false);
  });

  it("never throws on a rule that carries non-array `rules`", () => {
    const leafWithRules = (rules: unknown) => ({ field: "deals.dealname", op: "eq", value: "x", operator: "AND", rules });
    for (const rules of ["abc", {}, 5, null]) {
      const cfg = makeConfig({ filters: { operator: "AND", rules: [leafWithRules(rules) as never] } });
      expect(() => parseRecipeConfig(cfg)).not.toThrow();
      const having = makeConfig({
        fields: [],
        groupBy: ["deals.dealstage"],
        aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
        having: { operator: "AND", rules: [{ ...leafWithRules(rules), field: "total" } as never] },
      });
      expect(() => parseRecipeConfig(having)).not.toThrow();
      expect(() => buildRecipeQuery(cfg, ORG)).not.toThrow();
    }
  });

  it("accepts a valid config and fills omitted optional arrays", () => {
    const partial: Partial<RecipeConfig> = makeConfig();
    delete partial.computedFields;
    delete partial.orderBy;
    const result = parseRecipeConfig(partial);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.computedFields).toEqual([]);
      expect(result.config.orderBy).toEqual([]);
    }
  });
});
