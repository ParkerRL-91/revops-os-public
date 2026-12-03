/**
 * Conditional aggregations, ratio columns and the new
 * relative period operators. SQL shape and validation only; the real-Postgres
 * results are in engine-ratios.db.test.ts.
 */
import { describe, expect, it } from "vitest";
import { buildRecipeQuery, validateRecipeConfig } from "./engine";
import { parseRecipeConfig } from "./config-schema";
import type { RecipeConfig } from "@/types";

const ORG = "00000000-0000-0000-0000-000000000001";

function config(overrides: Partial<RecipeConfig> = {}): RecipeConfig {
  return {
    baseObject: "deals",
    joins: [],
    fields: [],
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

const winRate = (): RecipeConfig =>
  config({
    groupBy: ["deals.hubspot_owner_id"],
    aggregations: [
      { function: "COUNT", field: "deals.hs_object_id", alias: "won", filter: { operator: "AND", rules: [{ field: "deals.hs_is_closed_won", op: "eq", value: "true" }] } },
      { function: "COUNT", field: "deals.hs_object_id", alias: "closed" },
    ],
    filters: { operator: "AND", rules: [{ field: "deals.hs_is_closed", op: "eq", value: "true" }] },
    ratios: [{ alias: "win_rate", numerator: "won", denominator: "closed", multiplier: 100, decimals: 1 }],
    orderBy: [{ field: "win_rate", direction: "DESC" }],
  });

describe("conditional aggregations", () => {
  it("emits AGG(...) FILTER (WHERE ...) with the filter value bound as a parameter", () => {
    const { sql, params } = buildRecipeQuery(winRate(), ORG);
    expect(sql).toMatch(/COUNT\(\*\) FILTER \(WHERE base\.properties->>'hs_is_closed_won' = \$3\) AS "won"/);
    expect(sql).toContain(`COUNT(*) AS "closed"`);
    expect(params.slice(0, 4)).toEqual([ORG, "deals", "true", "true"]);
  });

  it("never interpolates a filter value into the SQL text", () => {
    const evil = "x'; DROP TABLE crm_objects; --";
    const cfg = config({
      aggregations: [{ function: "SUM", field: "deals.amount", alias: "s", filter: { operator: "AND", rules: [{ field: "deals.dealtype", op: "eq", value: evil }] } }],
    });
    expect(validateRecipeConfig(cfg)).toEqual([]);
    const { sql, params } = buildRecipeQuery(cfg, ORG);
    expect(sql).not.toContain("DROP TABLE");
    expect(params).toContain(evil);
  });

  it("rejects a filter on a recipe with joins, a field outside the base object and a bad operator", () => {
    const joined = config({
      joins: [{ object: "contacts", via: "associations", joinType: "LEFT" }],
      aggregations: [{ function: "COUNT", field: "deals.hs_object_id", alias: "n", filter: { operator: "AND", rules: [{ field: "deals.hs_is_closed", op: "eq", value: "true" }] } }],
    });
    expect(validateRecipeConfig(joined).join(" ")).toMatch(/not supported in a recipe with joins/);
    const foreign = config({
      aggregations: [{ function: "COUNT", field: "deals.hs_object_id", alias: "n", filter: { operator: "AND", rules: [{ field: "contacts.email", op: "eq", value: "a" }] } }],
    });
    expect(validateRecipeConfig(foreign).join(" ")).toMatch(/not the base object/);
    const badOp = config({
      aggregations: [{ function: "COUNT", field: "deals.hs_object_id", alias: "n", filter: { operator: "AND", rules: [{ field: "deals.amount", op: "drop", value: "1" }] } }],
    });
    expect(validateRecipeConfig(badOp).join(" ")).toMatch(/recognized operator/);
    const badGroupOp = config({
      aggregations: [{ function: "COUNT", field: "deals.hs_object_id", alias: "n", filter: { operator: "AND false OR" as "AND", rules: [] } }],
    });
    expect(validateRecipeConfig(badGroupOp).join(" ")).toMatch(/AND" or "OR/);
  });

  it("rejects HAVING on a filtered aggregation", () => {
    const cfg = { ...winRate(), having: { operator: "AND" as const, rules: [{ field: "won", op: "gt", value: 1 }] } };
    expect(validateRecipeConfig(cfg).join(" ")).toMatch(/HAVING cannot use the filtered aggregation "won"/);
  });

  it("an unfiltered config builds byte-identical SQL to before (no FILTER, no wrapper)", () => {
    const { sql } = buildRecipeQuery(
      config({ groupBy: ["deals.dealstage"], aggregations: [{ function: "SUM", field: "deals.amount", alias: "total" }] }),
      ORG
    );
    expect(sql).not.toContain("FILTER");
    expect(sql).not.toContain("AS q");
    expect(sql.startsWith("SELECT base.properties->>'dealstage' AS \"dealstage\"")).toBe(true);
  });
});

describe("ratio columns", () => {
  it("wraps the aggregation in a subquery and orders and limits outside it", () => {
    const { sql, params } = buildRecipeQuery(winRate(), ORG);
    expect(sql.startsWith('SELECT q.*, ROUND(((q."won" + 0.0)) / NULLIF(((q."closed" + 0.0)), 0) * $5::numeric, $6::int) AS "win_rate"')).toBe(true);
    expect(sql).toMatch(/\) AS q\nORDER BY "win_rate" DESC\nLIMIT 10000$/);
    expect(params.slice(4)).toEqual([100, 1]);
  });

  it("binds a constant denominator as a parameter", () => {
    const cfg = config({
      aggregations: [{ function: "SUM", field: "deals.amount", alias: "open_pipeline" }],
      ratios: [{ alias: "coverage", numerator: "open_pipeline", denominatorValue: 250000, decimals: 2 }],
    });
    expect(validateRecipeConfig(cfg)).toEqual([]);
    const { sql, params } = buildRecipeQuery(cfg, ORG);
    expect(sql).toContain(`NULLIF($3::numeric, 0) * $4::numeric, $5::int) AS "coverage"`);
    expect(params.slice(2)).toEqual([250000, 1, 2]);
  });

  it("validates numerator, denominator, multiplier and decimals, and the ratio alias is orderable", () => {
    const base = config({ aggregations: [{ function: "COUNT", field: "deals.hs_object_id", alias: "n" }] });
    const errs = (ratios: unknown) => validateRecipeConfig({ ...base, ratios } as RecipeConfig).join(" | ");
    expect(errs([{ alias: "r", numerator: "missing", denominator: "n" }])).toMatch(/numerator must name an aggregation alias/);
    expect(errs([{ alias: "r", numerator: "n" }])).toMatch(/exactly one of denominator/);
    expect(errs([{ alias: "r", numerator: "n", denominator: "n", denominatorValue: 3 }])).toMatch(/exactly one of denominator/);
    expect(errs([{ alias: "r", numerator: "n", denominatorValue: Infinity }])).toMatch(/finite number/);
    expect(errs([{ alias: "r", numerator: "n", denominator: "n", decimals: 2.5 }])).toMatch(/decimals/);
    expect(errs([{ alias: 'r"; drop', numerator: "n", denominator: "n" }])).toMatch(/invalid characters/);
    expect(errs([{ alias: "n", numerator: "n", denominator: "n" }])).toMatch(/Duplicate output column/);
    expect(errs([{ alias: "r", numerator: "n", denominator: "n" }])).toBe("");
    expect(validateRecipeConfig({ ...base, ratios: [{ alias: "r", numerator: "n", denominator: "n" }], joins: [{ object: "contacts", via: "associations", joinType: "LEFT" }] }).join(" ")).toMatch(/Ratios are not supported in a recipe with joins/);
    expect(validateRecipeConfig({ ...winRate() })).toEqual([]);
  });

  it("multiplies a list of aliases on either side (sales velocity)", () => {
    const cfg = config({
      aggregations: [
        { function: "SUM", field: "deals.amount", alias: "open_value" },
        { function: "COUNT", field: "deals.hs_object_id", alias: "won" },
        { function: "COUNT", field: "deals.hs_object_id", alias: "closed" },
        { function: "AVG", field: "deals.days_to_close", alias: "cycle" },
      ],
      ratios: [{ alias: "velocity", numerator: ["open_value", "won"], denominator: ["closed", "cycle"], decimals: 0 }],
    });
    expect(validateRecipeConfig(cfg)).toEqual([]);
    expect(buildRecipeQuery(cfg, ORG).sql).toContain('ROUND(((q."open_value" + 0.0) * (q."won" + 0.0)) / NULLIF(((q."closed" + 0.0) * (q."cycle" + 0.0)), 0)');
    expect(validateRecipeConfig({ ...cfg, ratios: [{ alias: "v", numerator: [], denominator: "won" }] }).join(" ")).toMatch(/numerator must name/);
    expect(validateRecipeConfig({ ...cfg, ratios: [{ alias: "v", numerator: ["won", "nope"], denominator: "won" }] }).join(" ")).toMatch(/numerator must name/);
  });

  it("parseRecipeConfig keeps aggregation filters and ratios", () => {
    const parsed = parseRecipeConfig(JSON.parse(JSON.stringify(winRate())));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.config.ratios?.[0].alias).toBe("win_rate");
    expect(parsed.config.aggregations[0].filter?.rules).toHaveLength(1);
  });
});

describe("relative period operators", () => {
  const rule = (op: string, value: string | number = "") =>
    config({ fields: [{ object: "deals", property: "dealname", alias: "dealname" }], filters: { operator: "AND", rules: [{ field: "deals.closedate", op, value }] } });

  it("accepts the new operators and checks day counts", () => {
    for (const op of ["this_month", "last_month", "last_quarter", "last_year", "before_today"]) {
      expect(validateRecipeConfig(rule(op))).toEqual([]);
    }
    expect(validateRecipeConfig(rule("in_next_days", "90"))).toEqual([]);
    expect(validateRecipeConfig(rule("older_than_days", 30))).toEqual([]);
    expect(validateRecipeConfig(rule("in_next_days", "soon")).join(" ")).toMatch(/whole number of days/);
    expect(validateRecipeConfig(rule("older_than_days", "0")).join(" ")).toMatch(/whole number of days/);
  });

  it("keeps calendar this_quarter SQL unchanged and binds a fiscal start month", () => {
    const calendar = buildRecipeQuery(rule("this_quarter"), ORG);
    expect(calendar.sql).toContain("DATE_TRUNC('quarter', (NOW() AT TIME ZONE 'UTC'))");
    expect(calendar.params).toEqual([ORG, "deals"]);
    const fiscal = buildRecipeQuery(rule("last_quarter", "4"), ORG);
    expect(fiscal.sql).toContain("make_interval(months => $3::int)");
    expect(fiscal.sql).toContain("- INTERVAL '3 months'");
    expect(fiscal.params).toEqual([ORG, "deals", 3]);
    // January (or anything that is not 2-12) is the calendar year.
    expect(buildRecipeQuery(rule("this_year", "1"), ORG).params).toEqual([ORG, "deals"]);
  });
});
