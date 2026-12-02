import { describe, it, expect } from "vitest";
import { buildRecipeQuery, validateRecipeConfig, SCHEDULE_PRESETS, sqlNumber } from "./engine";
import type { RecipeConfig, SqlFunction, AggFunction } from "@/types";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

// Money aggregates over deals.amount read the home-currency amount.
const HOME_AMOUNT = sqlNumber(`(${dealAmountHomeCurrencySql("base", sqlNumber)})::text`);

function makeConfig(overrides: Partial<RecipeConfig> = {}): RecipeConfig {
  return {
    baseObject: "deals",
    joins: [],
    fields: [
      { object: "deals", property: "dealname", alias: "Deal Name", sqlFunction: null },
      { object: "deals", property: "amount", alias: "Amount", sqlFunction: null },
    ],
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

describe("Recipe Engine", () => {
  // ─── Basic Query Generation ────────────────────────────────────────

  describe("buildRecipeQuery — basics", () => {
    it("generates basic SELECT query", () => {
      const config = makeConfig();
      const { sql, params } = buildRecipeQuery(config, "org-123");

      expect(sql).toContain("SELECT");
      expect(sql).toContain("FROM crm_objects AS base");
      expect(sql).toContain("base.org_id = $1");
      expect(sql).toContain("base.object_type = $2");
      expect(params[0]).toBe("org-123");
      expect(params[1]).toBe("deals");
    });

    it("defaults LIMIT to 10000", () => {
      const { sql } = buildRecipeQuery(makeConfig(), "org-1");
      expect(sql).toContain("LIMIT 10000");
    });

    it("applies custom LIMIT", () => {
      const { sql } = buildRecipeQuery(makeConfig({ limit: 500 }), "org-1");
      expect(sql).toContain("LIMIT 500");
    });

    it("caps LIMIT at 50000", () => {
      const { sql } = buildRecipeQuery(makeConfig({ limit: 999999 }), "org-1");
      expect(sql).toContain("LIMIT 50000");
    });

    it("generates ORDER BY clause", () => {
      const config = makeConfig({
        orderBy: [{ field: "Amount", direction: "DESC" }],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain('"Amount" DESC');
    });

    it("generates ORDER BY ASC clause", () => {
      const config = makeConfig({
        orderBy: [{ field: "Amount", direction: "ASC" }],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain('"Amount" ASC');
    });

    it("generates multiple ORDER BY clauses", () => {
      const config = makeConfig({
        orderBy: [
          { field: "Amount", direction: "DESC" },
          { field: "Deal Name", direction: "ASC" },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain('"Amount" DESC');
      expect(sql).toContain('"Deal Name" ASC');
    });
  });

  // ─── JOIN Types ────────────────────────────────────────────────────

  describe("buildRecipeQuery — joins", () => {
    it("generates LEFT JOIN clause", () => {
      const config = makeConfig({
        joins: [{ object: "companies", via: "deal_to_company", joinType: "LEFT" }],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("LEFT JOIN crm_objects AS j_companies");
    });

    it("generates INNER JOIN clause", () => {
      const config = makeConfig({
        joins: [{ object: "contacts", via: "deal_to_contact", joinType: "INNER" }],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("INNER JOIN crm_objects AS j_contacts");
    });

    it("generates RIGHT JOIN clause", () => {
      const config = makeConfig({
        joins: [{ object: "companies", via: "deal_to_company", joinType: "RIGHT" }],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("RIGHT JOIN crm_objects AS j_companies");
    });

    it("generates FULL OUTER JOIN clause", () => {
      const config = makeConfig({
        joins: [{ object: "companies", via: "deal_to_company", joinType: "FULL" }],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("FULL OUTER JOIN crm_objects AS j_companies");
    });

    it("defaults unknown join type to LEFT JOIN", () => {
      const config = makeConfig({
        joins: [{ object: "companies", via: "deal_to_company", joinType: "UNKNOWN" as never }],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("LEFT JOIN crm_objects AS j_companies");
    });

    it("handles multiple joins", () => {
      const config = makeConfig({
        joins: [
          { object: "companies", via: "deal_to_company", joinType: "LEFT" },
          { object: "contacts", via: "deal_to_contact", joinType: "INNER" },
        ],
        fields: [
          { object: "deals", property: "dealname", alias: "Deal Name", sqlFunction: null },
          { object: "companies", property: "name", alias: "Company", sqlFunction: null },
          { object: "contacts", property: "email", alias: "Email", sqlFunction: null },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("LEFT JOIN crm_objects AS j_companies");
      expect(sql).toContain("INNER JOIN crm_objects AS j_contacts");
      expect(sql).toContain("j_companies.properties->>'name'");
      expect(sql).toContain("j_contacts.properties->>'email'");
    });
  });

  // ─── SQL Functions (all 29) ────────────────────────────────────────

  describe("buildRecipeQuery — SQL functions on fields", () => {
    function fieldWithFn(fn: SqlFunction, args: string[] = []) {
      return makeConfig({
        fields: [
          { object: "deals", property: "amount", alias: "Result", sqlFunction: fn, sqlFunctionArgs: args },
        ],
      });
    }

    it("COALESCE wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("COALESCE"), "org-1");
      expect(sql).toContain("COALESCE(");
    });

    it("NULLIF wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("NULLIF"), "org-1");
      expect(sql).toContain("NULLIF(");
    });

    it("CAST wraps field with validated type", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("CAST", ["numeric"]), "org-1");
      // CAST to a number reads through the guarded reader, never a bare CAST.
      expect(sql).toContain(sqlNumber("base.properties->>'amount'"));
      expect(sql).not.toContain("CAST(");
    });

    it("CAST defaults invalid type to text", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("CAST", ["dangerous_type"]), "org-1");
      expect(sql).toContain("AS text");
    });

    it("ROUND wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("ROUND", ["2"]), "org-1");
      expect(sql).toContain("ROUND(");
      expect(sql).toContain("::numeric");
    });

    it("ROUND defaults precision to 2", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("ROUND"), "org-1");
      expect(sql).toContain(", 2)");
    });

    it("FLOOR wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("FLOOR"), "org-1");
      expect(sql).toContain("FLOOR(");
    });

    it("CEIL wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("CEIL"), "org-1");
      expect(sql).toContain("CEIL(");
    });

    it("ABS wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("ABS"), "org-1");
      expect(sql).toContain("ABS(");
    });

    it("UPPER wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("UPPER"), "org-1");
      expect(sql).toContain("UPPER(");
    });

    it("LOWER wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("LOWER"), "org-1");
      expect(sql).toContain("LOWER(");
    });

    it("TRIM wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("TRIM"), "org-1");
      expect(sql).toContain("TRIM(");
    });

    it("LENGTH wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("LENGTH"), "org-1");
      expect(sql).toContain("LENGTH(");
    });

    it("CONCAT wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("CONCAT"), "org-1");
      expect(sql).toContain("CONCAT(");
    });

    it("SUBSTRING wraps field with validated args", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("SUBSTRING", ["1", "10"]), "org-1");
      expect(sql).toContain("SUBSTRING(");
      expect(sql).toContain("FROM 1 FOR 10");
    });

    it("SUBSTRING defaults args for invalid input", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("SUBSTRING", ["abc", "xyz"]), "org-1");
      expect(sql).toContain("FROM 1 FOR 100");
    });

    it("REPLACE wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("REPLACE"), "org-1");
      expect(sql).toContain("REPLACE(");
    });

    it("LEFT_PAD wraps field as LPAD", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("LEFT_PAD", ["10"]), "org-1");
      expect(sql).toContain("LPAD(");
    });

    it("DATE_TRUNC wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("DATE_TRUNC", ["month"]), "org-1");
      expect(sql).toContain("DATE_TRUNC('month'");
    });

    it("DATE_TRUNC validates date part", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("DATE_TRUNC", ["evil_part"]), "org-1");
      expect(sql).toContain("DATE_TRUNC('month'"); // falls back to month
    });

    it("DATE_PART wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("DATE_PART", ["year"]), "org-1");
      expect(sql).toContain("DATE_PART('year'");
    });

    it("DATE_DIFF wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("DATE_DIFF"), "org-1");
      expect(sql).toContain("EXTRACT(EPOCH FROM");
      expect(sql).toContain("/ 86400");
    });

    it("NOW returns NOW()", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("NOW"), "org-1");
      expect(sql).toContain("NOW()");
    });

    it("AGE wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("AGE"), "org-1");
      expect(sql).toContain("AGE((NOW() AT TIME ZONE 'UTC'),");
    });

    it("EXTRACT wraps field with validated part", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("EXTRACT", ["quarter"]), "org-1");
      expect(sql).toContain("EXTRACT(quarter FROM");
    });

    it("TO_CHAR wraps field with validated format", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("TO_CHAR", ["YYYY-MM-DD"]), "org-1");
      expect(sql).toContain("TO_CHAR(");
      expect(sql).toContain("'YYYY-MM-DD'");
    });

    it("TO_CHAR rejects invalid format characters", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("TO_CHAR", ["'; DROP TABLE--"]), "org-1");
      expect(sql).toContain("'YYYY-MM-DD'"); // falls back to default
    });

    it("CASE_WHEN wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("CASE_WHEN", ["IS NOT NULL"]), "org-1");
      expect(sql).toContain("CASE WHEN");
      expect(sql).toContain("IS NOT NULL");
      expect(sql).toContain("END");
    });

    it("CASE_WHEN validates operator", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("CASE_WHEN", ["DROP TABLE"]), "org-1");
      expect(sql).toContain("IS NOT NULL"); // falls back to safe default
    });

    it("IF_NULL wraps as COALESCE", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("IF_NULL"), "org-1");
      expect(sql).toContain("COALESCE(");
    });

    it("GREATEST wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("GREATEST"), "org-1");
      expect(sql).toContain("GREATEST(");
    });

    it("LEAST wraps field", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("LEAST"), "org-1");
      expect(sql).toContain("LEAST(");
    });

    it("unknown function returns base expression unchanged", () => {
      const { sql } = buildRecipeQuery(fieldWithFn("NONEXISTENT_FN" as never), "org-1");
      // Should just have the raw property expression as the alias
      expect(sql).toContain("AS \"Result\"");
      expect(sql).not.toContain("NONEXISTENT_FN");
    });
  });

  // ─── Computed Fields ───────────────────────────────────────────────

  describe("buildRecipeQuery — computed fields", () => {
    it("builds computed field with field reference args", () => {
      const config = makeConfig({
        computedFields: [
          {
            alias: "Days Open",
            expression: "",
            sqlFunction: "DATE_DIFF",
            args: [
              { type: "field", value: "closedate", object: "deals" },
              { type: "field", value: "createdate", object: "deals" },
            ],
          },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("AS \"Days Open\"");
      expect(sql).toContain("EXTRACT(EPOCH FROM");
    });

    it("builds computed field with literal args", () => {
      const config = makeConfig({
        computedFields: [
          {
            alias: "Default Amount",
            expression: "",
            sqlFunction: "COALESCE",
            args: [
              { type: "field", value: "amount", object: "deals" },
              { type: "literal", value: "0" },
            ],
          },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("COALESCE(");
      expect(sql).toContain("'0'");
    });

    it("builds computed field with expression args", () => {
      const config = makeConfig({
        computedFields: [
          {
            alias: "Custom",
            expression: "",
            sqlFunction: "CAST",
            args: [
              { type: "field", value: "amount", object: "deals" },
              { type: "expression", value: "numeric" },
            ],
          },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain(sqlNumber("base.properties->>'amount'"));
      expect(sql).not.toContain("CAST(");
    });

    it("includes computed fields in GROUP BY when aggregating", () => {
      const config = makeConfig({
        fields: [],
        computedFields: [
          {
            alias: "Year",
            expression: "",
            sqlFunction: "EXTRACT",
            args: [
              { type: "field", value: "closedate", object: "deals" },
              { type: "expression", value: "year" },
            ],
          },
        ],
        groupBy: ["deals.pipeline"],
        aggregations: [
          { field: "deals.amount", function: "SUM", alias: "Total" },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("GROUP BY");
      expect(sql).toContain("EXTRACT(year FROM");
    });

    it("handles computed field referencing joined object", () => {
      const config = makeConfig({
        joins: [{ object: "companies", via: "deal_to_company", joinType: "LEFT" }],
        computedFields: [
          {
            alias: "Company Upper",
            expression: "",
            sqlFunction: "UPPER",
            args: [
              { type: "field", value: "name", object: "companies" },
            ],
          },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("UPPER(j_companies.properties->>'name')");
    });
  });

  // ─── Aggregation Functions ─────────────────────────────────────────

  describe("buildRecipeQuery — aggregations", () => {
    function aggConfig(fn: AggFunction, opts: { distinct?: boolean } = {}) {
      return makeConfig({
        fields: [],
        groupBy: ["deals.pipeline"],
        aggregations: [
          { field: "deals.amount", function: fn, alias: "Result", distinct: opts.distinct },
        ],
      });
    }

    it("COUNT generates COUNT(*)", () => {
      const { sql } = buildRecipeQuery(aggConfig("COUNT"), "org-1");
      expect(sql).toContain("COUNT(");
    });

    it("COUNT_DISTINCT generates COUNT(DISTINCT ...)", () => {
      const { sql } = buildRecipeQuery(aggConfig("COUNT_DISTINCT"), "org-1");
      expect(sql).toContain("COUNT(DISTINCT");
    });

    it("SUM generates SUM with numeric cast", () => {
      const { sql } = buildRecipeQuery(aggConfig("SUM"), "org-1");
      expect(sql).toContain("SUM(");
      expect(sql).toContain("::numeric");
    });

    it("SUM with distinct", () => {
      const { sql } = buildRecipeQuery(aggConfig("SUM", { distinct: true }), "org-1");
      expect(sql).toContain("SUM(DISTINCT");
    });

    it("AVG generates AVG with numeric cast", () => {
      const { sql } = buildRecipeQuery(aggConfig("AVG"), "org-1");
      expect(sql).toContain("AVG(");
    });

    it("MIN generates MIN with numeric cast", () => {
      const { sql } = buildRecipeQuery(aggConfig("MIN"), "org-1");
      expect(sql).toContain("MIN(");
    });

    it("MAX generates MAX with numeric cast", () => {
      const { sql } = buildRecipeQuery(aggConfig("MAX"), "org-1");
      expect(sql).toContain("MAX(");
    });

    it("MEDIAN generates PERCENTILE_CONT(0.5)", () => {
      const { sql } = buildRecipeQuery(aggConfig("MEDIAN"), "org-1");
      expect(sql).toContain("PERCENTILE_CONT(0.5)");
      expect(sql).toContain("WITHIN GROUP");
    });

    it("STDDEV generates STDDEV", () => {
      const { sql } = buildRecipeQuery(aggConfig("STDDEV"), "org-1");
      expect(sql).toContain("STDDEV(");
    });

    it("PERCENTILE_90 generates PERCENTILE_CONT(0.9)", () => {
      const { sql } = buildRecipeQuery(aggConfig("PERCENTILE_90"), "org-1");
      expect(sql).toContain("PERCENTILE_CONT(0.9)");
    });

    it("replaces SELECT with aggregation columns when grouping", () => {
      const config = makeConfig({
        fields: [
          { object: "deals", property: "dealname", alias: "Name", sqlFunction: null },
        ],
        groupBy: ["deals.pipeline"],
        aggregations: [
          { field: "deals.amount", function: "SUM", alias: "Total" },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      // Original field should NOT be in select (replaced by aggregation)
      expect(sql).not.toContain("AS \"Name\"");
      expect(sql).toContain("AS \"Total\"");
    });
  });

  // ─── Join fan-out dedup ──────────────────────────
  // A base record joined 1:N to a joined object must not be summed once per
  // joined row. In aggregation mode with joins and a base-object aggregation,
  // the engine builds the aggregate over an inner DISTINCT subquery keyed on
  // (group keys, base.hubspot_id) so each base record contributes once per
  // group. Cross-group appearance (a deal under two industries) stays correct.

  describe("buildRecipeQuery — join fan-out dedup", () => {
    it("join-free aggregation SQL is byte-identical to the pre-fix baseline", () => {
      const config = makeConfig({
        fields: [],
        groupBy: ["deals.pipeline"],
        aggregations: [
          { field: "deals.amount", function: "SUM", alias: "Total" },
          { field: "deals.hs_object_id", function: "COUNT", alias: "Cnt" },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      const expected = [
        `SELECT base.properties->>'pipeline' AS "pipeline",`,
        `       SUM(${HOME_AMOUNT}) AS "Total",`,
        `       COUNT(*) AS "Cnt"`,
        `FROM crm_objects AS base`,
        `WHERE base.org_id = $1`,
        `  AND base.object_type = $2`,
        `GROUP BY base.properties->>'pipeline'`,
        `LIMIT 10000`,
      ].join("\n");
      expect(sql).toBe(expected);
    });

    it("aggregation over a join builds a DISTINCT dedup subquery keyed on base.hubspot_id", () => {
      const config = makeConfig({
        fields: [],
        joins: [{ object: "companies", via: "associations", joinType: "LEFT" }],
        groupBy: ["companies.industry"],
        aggregations: [
          { field: "deals.amount", function: "SUM", alias: "total_amount" },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      // Inner subquery selects DISTINCT rows including the base id.
      expect(sql).toContain("SELECT DISTINCT");
      expect(sql).toContain("base.hubspot_id");
      // The SUM runs over the deduped alias in the outer query, not the raw join.
      expect(sql).toMatch(/FROM \(\s*SELECT DISTINCT/);
      expect(sql).toContain("SUM(");
      expect(sql).toContain('AS "total_amount"');
    });

    it("COUNT over a join counts deduped base rows, not fanned-out join rows", () => {
      const config = makeConfig({
        fields: [],
        joins: [{ object: "companies", via: "associations", joinType: "LEFT" }],
        groupBy: ["companies.industry"],
        aggregations: [
          { field: "deals.hs_object_id", function: "COUNT", alias: "deal_count" },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("SELECT DISTINCT");
      expect(sql).toContain('AS "deal_count"');
    });

    it("aggregation targeting only a joined object dedups on that object's id", () => {
      // A company linked to two deals in the same pipeline must be summed once
      // in that group; before this took the flat path and counted it twice.
      const config = makeConfig({
        fields: [],
        joins: [{ object: "companies", via: "associations", joinType: "LEFT" }],
        groupBy: ["deals.pipeline"],
        aggregations: [
          { field: "companies.numberofemployees", function: "SUM", alias: "emp" },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("SELECT DISTINCT gk_0, __id_companies, av_0 FROM fan WHERE __id_companies IS NOT NULL");
      expect(sql).toContain(`SUM(${sqlNumber("d.av_0")})`);
    });

    it("mixed base + joined aggregations dedup each aggregation on its own object's id", () => {
      const config = makeConfig({
        fields: [],
        joins: [{ object: "companies", via: "associations", joinType: "LEFT" }],
        groupBy: ["companies.industry"],
        aggregations: [
          { field: "deals.amount", function: "SUM", alias: "total_amount" },
          { field: "companies.numberofemployees", function: "SUM", alias: "emp" },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      // Before both were keyed on (group, base id, joined id), which
      // multiplied the deal amount by its number of companies.
      expect(sql).toContain("SELECT DISTINCT gk_0, __id_deals, av_0 FROM fan WHERE __id_deals IS NOT NULL");
      expect(sql).toContain("SELECT DISTINCT gk_0, __id_companies, av_1 FROM fan WHERE __id_companies IS NOT NULL");
    });
  });

  // ─── COUNT DISTINCT ──────────────────────────────

  describe("buildRecipeQuery — COUNT distinct field", () => {
    it("COUNT with distinct:true emits COUNT(DISTINCT <field expr>), never COUNT(DISTINCT *)", () => {
      const config = makeConfig({
        fields: [],
        groupBy: ["deals.pipeline"],
        aggregations: [
          { field: "deals.hubspot_owner_id", function: "COUNT", alias: "owners", distinct: true },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).not.toContain("COUNT(DISTINCT *)");
      expect(sql).toContain("COUNT(DISTINCT base.properties->>'hubspot_owner_id')");
    });

    it("plain COUNT (no distinct) stays COUNT(*)", () => {
      const config = makeConfig({
        fields: [],
        groupBy: ["deals.pipeline"],
        aggregations: [
          { field: "deals.hs_object_id", function: "COUNT", alias: "cnt" },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("COUNT(*)");
    });
  });

  // ─── HAVING on aggregation aliases ───────────────

  describe("buildRecipeQuery — HAVING on aggregate aliases", () => {
    it("HAVING on an aggregation alias emits the aggregate expression, not the alias name", () => {
      const config = makeConfig({
        fields: [],
        groupBy: ["deals.pipeline"],
        aggregations: [
          { field: "deals.amount", function: "SUM", alias: "total_amount" },
        ],
        having: {
          operator: "AND",
          rules: [{ field: "total_amount", op: "gt", value: 10000 }],
        },
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("HAVING");
      // The aggregate expression is rebuilt in the HAVING clause.
      expect(sql).toContain(`SUM(${HOME_AMOUNT}) > $3::numeric`);
      // No NULLIF wrapper around the aggregate itself (aggregates return numeric).
      expect(sql).not.toContain("NULLIF(SUM(");
    });

    it("HAVING on a groupBy field keeps the guarded number read", () => {
      const config = makeConfig({
        fields: [],
        groupBy: ["deals.amount"],
        aggregations: [
          { field: "deals.hs_object_id", function: "COUNT", alias: "cnt" },
        ],
        having: {
          operator: "AND",
          rules: [{ field: "deals.amount", op: "gt", value: 100 }],
        },
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("HAVING");
      expect(sql).toContain(`${sqlNumber("base.properties->>'amount'")} > $3::numeric`);
    });
  });

  // ─── Filter Operators ──────────────────────────────────────────────

  describe("buildRecipeQuery — filter operators", () => {
    function filterConfig(op: string, value: string | number | boolean) {
      return makeConfig({
        filters: {
          operator: "AND",
          rules: [{ field: "deals.amount", op, value }],
        },
      });
    }

    it("eq operator", () => {
      const { sql, params } = buildRecipeQuery(filterConfig("eq", "1000"), "org-1");
      expect(sql).toContain("= $3");
      expect(params[2]).toBe("1000");
    });

    it("neq operator", () => {
      const { sql } = buildRecipeQuery(filterConfig("neq", "0"), "org-1");
      expect(sql).toContain("!= $3");
    });

    it("gt operator compares numerically", () => {
      const { sql } = buildRecipeQuery(filterConfig("gt", 500), "org-1");
      expect(sql).toContain("> $3::numeric");
    });

    it("gte operator", () => {
      const { sql } = buildRecipeQuery(filterConfig("gte", 500), "org-1");
      expect(sql).toContain(">= $3::numeric");
    });

    it("lt operator", () => {
      const { sql } = buildRecipeQuery(filterConfig("lt", 500), "org-1");
      expect(sql).toContain("< $3::numeric");
    });

    it("lte operator", () => {
      const { sql } = buildRecipeQuery(filterConfig("lte", 500), "org-1");
      expect(sql).toContain("<= $3::numeric");
    });

    it("contains operator uses ILIKE", () => {
      const { sql, params } = buildRecipeQuery(filterConfig("contains", "test"), "org-1");
      expect(sql).toContain("ILIKE $3");
      expect(params[2]).toBe("%test%");
    });

    it("not_contains operator", () => {
      const { sql, params } = buildRecipeQuery(filterConfig("not_contains", "test"), "org-1");
      expect(sql).toContain("NOT ILIKE $3");
      expect(params[2]).toBe("%test%");
    });

    it("starts_with operator", () => {
      const { sql, params } = buildRecipeQuery(filterConfig("starts_with", "abc"), "org-1");
      expect(sql).toContain("ILIKE $3");
      expect(params[2]).toBe("abc%");
    });

    it("ends_with operator", () => {
      const { sql, params } = buildRecipeQuery(filterConfig("ends_with", "xyz"), "org-1");
      expect(sql).toContain("ILIKE $3");
      expect(params[2]).toBe("%xyz");
    });

    it("is_null operator", () => {
      const { sql, params } = buildRecipeQuery(filterConfig("is_null", ""), "org-1");
      expect(sql).toContain("IS NULL");
      // is_null should not add a param
      expect(params).toHaveLength(2);
    });

    it("is_not_null operator", () => {
      const { sql, params } = buildRecipeQuery(filterConfig("is_not_null", ""), "org-1");
      expect(sql).toContain("IS NOT NULL");
      expect(params).toHaveLength(2);
    });

    it("in operator uses ANY", () => {
      const { sql } = buildRecipeQuery(filterConfig("in", "a,b,c"), "org-1");
      expect(sql).toContain("= ANY($3)");
    });

    it("not_in operator", () => {
      const { sql } = buildRecipeQuery(filterConfig("not_in", "a,b"), "org-1");
      expect(sql).toContain("NOT (");
      expect(sql).toContain("= ANY($3)");
    });

    it("between operator uses two params", () => {
      const { sql, params } = buildRecipeQuery(filterConfig("between", "100,500"), "org-1");
      expect(sql).toContain(">= $3::numeric");
      expect(sql).toContain("<= $4::numeric");
      expect(params[2]).toBe("100");
      expect(params[3]).toBe("500");
    });

    it("in_last_days operator", () => {
      const { sql, params } = buildRecipeQuery(filterConfig("in_last_days", 30), "org-1");
      expect(sql).toContain(">= (NOW() AT TIME ZONE 'UTC') - make_interval(days => $3::int)");
      expect(params[2]).toBe(30);
    });

    it("this_quarter operator", () => {
      const { sql } = buildRecipeQuery(filterConfig("this_quarter", ""), "org-1");
      expect(sql).toContain("DATE_TRUNC('quarter', (NOW() AT TIME ZONE 'UTC'))");
    });

    it("this_year operator", () => {
      const { sql } = buildRecipeQuery(filterConfig("this_year", ""), "org-1");
      expect(sql).toContain("DATE_TRUNC('year', (NOW() AT TIME ZONE 'UTC'))");
    });

    it("unknown operator defaults to eq", () => {
      const { sql } = buildRecipeQuery(filterConfig("unknown_op", "val"), "org-1");
      expect(sql).toContain("= $3");
    });
  });

  // ─── Guarded casts  ────────────────
  // Every executed numeric or timestamp read of a JSONB property goes through
  // a regex-guarded reader: a value that is not a number (or not a date)
  // becomes NULL, so it is excluded instead of failing the whole query with
  // "invalid input syntax". used NULLIF(x, ''), which still threw on
  // "N/A", "1,000" or an epoch-ms date; replaced it with
  // sqlNumber / sqlUtcTimestamp. date-filters.db.test.ts proves the behavior
  // on real Postgres; these tests pin the emitted shape.

  describe("buildRecipeQuery — guarded casts", () => {
    function filterConfig(op: string, value: string | number | boolean, field = "deals.amount") {
      return makeConfig({
        filters: {
          operator: "AND",
          rules: [{ field, op, value }],
        },
      });
    }
    const NUMBER_READ = "(CASE WHEN btrim(base.properties->>'amount') ~ '";
    const AMOUNT_TS_READ = "CASE WHEN btrim(base.properties->>'amount') ~ '^[1-9][0-9]{3}-";
    const CLOSEDATE_TS_READ = "CASE WHEN btrim(base.properties->>'closedate') ~ '^[1-9][0-9]{3}-";

    for (const op of ["gt", "gte", "lt", "lte"] as const) {
      it(`${op} on a number reads the property through the guarded number reader`, () => {
        const { sql } = buildRecipeQuery(filterConfig(op, 500), "org-1");
        expect(sql).toContain(NUMBER_READ);
        expect(sql).toMatch(/END\) (>|>=|<|<=) \$3::numeric/);
      });
    }

    it("between on numbers reads both bounds through the guarded number reader", () => {
      const { sql } = buildRecipeQuery(filterConfig("between", "100,500"), "org-1");
      expect(sql).toContain(NUMBER_READ);
      expect(sql).toContain(">= $3::numeric");
      expect(sql).toContain("<= $4::numeric");
    });

    it("in_last_days, this_quarter and this_year read the property through the guarded timestamp reader", () => {
      for (const [op, value] of [["in_last_days", 30], ["this_quarter", ""], ["this_year", ""]] as const) {
        const { sql } = buildRecipeQuery(filterConfig(op, value), "org-1");
        expect(sql, op).toContain(AMOUNT_TS_READ);
        expect(sql, op).toContain("AT TIME ZONE 'UTC'");
      }
    });

    function fieldWithFn(fn: SqlFunction, args: string[] = []) {
      return makeConfig({
        fields: [
          { object: "deals", property: "closedate", alias: "Result", sqlFunction: fn, sqlFunctionArgs: args },
        ],
      });
    }

    for (const [fn, args] of [
      ["DATE_TRUNC", ["month"]],
      ["DATE_PART", ["year"]],
      ["DATE_DIFF", []],
      ["AGE", []],
      ["EXTRACT", ["quarter"]],
      ["TO_CHAR", ["YYYY-MM-DD"]],
    ] as const) {
      it(`${fn} reads the date through the guarded timestamp reader`, () => {
        const { sql } = buildRecipeQuery(fieldWithFn(fn, [...args]), "org-1");
        expect(sql).toContain(CLOSEDATE_TS_READ);
        expect(sql).not.toContain("NULLIF(base.properties->>'closedate', '')::timestamp");
      });
    }

    it("no property read in emitted SQL is cast without a regex guard", () => {
      const configs = [
        filterConfig("gt", 1),
        filterConfig("between", "1,2"),
        filterConfig("gt", "2026-01-01", "deals.closedate"),
        filterConfig("eq", "2026-01-01", "deals.closedate"),
        filterConfig("in_last_days", 7),
        filterConfig("this_quarter", ""),
        filterConfig("this_year", ""),
        fieldWithFn("DATE_TRUNC", ["month"]),
        fieldWithFn("DATE_PART", ["year"]),
        fieldWithFn("DATE_DIFF"),
        fieldWithFn("AGE"),
        fieldWithFn("EXTRACT", ["quarter"]),
        fieldWithFn("TO_CHAR", ["YYYY-MM-DD"]),
        fieldWithFn("CAST", ["numeric"]),
        fieldWithFn("ROUND", ["2"]),
        makeConfig({ fields: [], aggregations: [{ field: "deals.amount", function: "SUM", alias: "t" }] }),
      ];
      for (const config of configs) {
        const { sql } = buildRecipeQuery(config, "org-1");
        // Old NULLIF casts and bare property casts are gone.
        expect(sql, sql).not.toMatch(/NULLIF\(base\.properties->>'[^']*', ''\)::(numeric|timestamp)/);
        expect(sql, sql).not.toMatch(/(?<!btrim\()base\.properties->>'[^']*'\)?::(numeric|timestamp)/);
        // Every btrim(...)::type cast sits inside a CASE that regex-tests the same value first.
        for (const m of sql.matchAll(/btrim\((base\.properties->>'[^']*')\)::(numeric|timestamptz|timestamp|bigint)/g)) {
          expect(sql, sql).toContain(`WHEN btrim(${m[1]}) ~ '`);
        }
      }
    });
  });

  // ─── Recursive/Nested Filter Groups ────────────────────────────────

  describe("buildRecipeQuery — nested filter groups", () => {
    it("handles AND group with multiple rules", () => {
      const config = makeConfig({
        filters: {
          operator: "AND",
          rules: [
            { field: "deals.amount", op: "gt", value: 100 },
            { field: "deals.dealname", op: "contains", value: "Enterprise" },
          ],
        },
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("AND");
      expect(sql).toContain("> $3::numeric");
      expect(sql).toContain("ILIKE $4");
    });

    it("handles OR group", () => {
      const config = makeConfig({
        filters: {
          operator: "OR",
          rules: [
            { field: "deals.amount", op: "gt", value: 1000 },
            { field: "deals.amount", op: "lt", value: 100 },
          ],
        },
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("OR");
    });

    it("handles nested filter groups (recursive)", () => {
      const config = makeConfig({
        filters: {
          operator: "AND",
          rules: [
            { field: "deals.amount", op: "gt", value: 0 },
            {
              operator: "OR",
              rules: [
                { field: "deals.dealstage", op: "eq", value: "closedwon" },
                { field: "deals.dealstage", op: "eq", value: "closedlost" },
              ],
            },
          ],
        },
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      // Should have nested parentheses for the OR group
      expect(sql).toContain("(");
      expect(sql).toContain("OR");
      expect(sql).toContain("AND");
    });

    it("handles deeply nested filter groups", () => {
      const config = makeConfig({
        filters: {
          operator: "AND",
          rules: [
            {
              operator: "OR",
              rules: [
                { field: "deals.amount", op: "gt", value: 1000 },
                {
                  operator: "AND",
                  rules: [
                    { field: "deals.pipeline", op: "eq", value: "default" },
                    { field: "deals.dealstage", op: "neq", value: "closedlost" },
                  ],
                },
              ],
            },
          ],
        },
      });
      const { sql, params } = buildRecipeQuery(config, "org-1");
      expect(params.length).toBeGreaterThanOrEqual(5); // org, object, + 3 filter values
      expect(sql).toContain("AND");
      expect(sql).toContain("OR");
    });
  });

  // ─── HAVING Clause ─────────────────────────────────────────────────

  describe("buildRecipeQuery — HAVING", () => {
    it("generates HAVING clause when provided", () => {
      const config = makeConfig({
        fields: [],
        groupBy: ["deals.pipeline"],
        aggregations: [
          { field: "deals.amount", function: "SUM", alias: "Total" },
        ],
        having: {
          operator: "AND",
          rules: [{ field: "deals.amount", op: "gt", value: 10000 }],
        },
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("HAVING");
      expect(sql).toContain("GROUP BY");
    });
  });

  // ─── Raw SQL Mode ──────────────────────────────────────────────────

  describe("buildRecipeQuery — raw SQL mode", () => {
    it("reads the org-scoped view and is marked for the restricted executor", () => {
      const config = makeConfig({
        sqlMode: true,
        rawSql: "SELECT * FROM crm_objects WHERE object_type = 'deals'",
      });
      const { sql, params, restricted } = buildRecipeQuery(config, "org-123");

      expect(sql).toContain("FROM recipe_scoped_objects WHERE object_type");
      expect(sql).not.toContain("crm_objects WHERE object_type"); // replaced
      expect(restricted).toBe(true);
      expect(params).toEqual([]);
    });

    it("enforces LIMIT 10000 on raw SQL", () => {
      const config = makeConfig({
        sqlMode: true,
        rawSql: "SELECT * FROM crm_objects",
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("LIMIT 10000");
    });
  });

  // ─── Validation ────────────────────────────────────────────────────

  describe("validateRecipeConfig", () => {
    it("returns no errors for valid config", () => {
      expect(validateRecipeConfig(makeConfig())).toHaveLength(0);
    });

    it("requires base object", () => {
      const errors = validateRecipeConfig(makeConfig({ baseObject: "" }));
      expect(errors).toContain("Base object is required");
    });

    it("rejects invalid base object characters", () => {
      const errors = validateRecipeConfig(makeConfig({ baseObject: "DEALS!" }));
      expect(errors.some((e) => e.includes("invalid characters"))).toBe(true);
    });

    it("accepts valid lowercase base object", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          baseObject: "line_items",
          fields: [
            { object: "line_items", property: "name", alias: "Name", sqlFunction: null },
          ],
        })
      );
      expect(errors).toHaveLength(0);
    });

    it("requires at least one field or aggregation", () => {
      const errors = validateRecipeConfig(makeConfig({ fields: [], aggregations: [] }));
      expect(errors).toContain("At least one field or aggregation is required");
    });

    it("allows aggregation without fields", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          aggregations: [{ field: "deals.amount", function: "SUM", alias: "Total" }],
        })
      );
      expect(errors).toHaveLength(0);
    });

    it("rejects invalid field property characters", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [
            { object: "deals", property: "deal;name--", alias: "Bad", sqlFunction: null },
          ],
        })
      );
      expect(errors.some((e) => e.includes("invalid characters"))).toBe(true);
    });

    it("validates join object is required", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          joins: [{ object: "", via: "test", joinType: "LEFT" }],
        })
      );
      expect(errors).toContain("Join object is required");
    });

    it("validates join object characters", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          joins: [{ object: "BAD OBJECT", via: "test", joinType: "LEFT" }],
        })
      );
      expect(errors.some((e) => e.includes("invalid characters"))).toBe(true);
    });

    it("validates join type is required", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          joins: [{ object: "contacts", via: "test", joinType: "" as never }],
        })
      );
      expect(errors).toContain("Join type is required");
    });

    it("validates HAVING requires aggregations", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          having: { operator: "AND", rules: [{ field: "x", op: "gt", value: 5 }] },
          aggregations: [],
        })
      );
      expect(errors).toContain("HAVING requires at least one aggregation");
    });

    it("validates SQL mode requires rawSql", () => {
      const errors = validateRecipeConfig(
        makeConfig({ sqlMode: true, rawSql: undefined })
      );
      expect(errors).toContain("Raw SQL mode requires a SQL query");
    });

    it("accepts a HAVING rule referencing an aggregation alias", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          groupBy: ["deals.pipeline"],
          aggregations: [{ field: "deals.amount", function: "SUM", alias: "total_amount" }],
          having: {
            operator: "AND",
            rules: [{ field: "total_amount", op: "gt", value: 10000 }],
          },
        })
      );
      expect(errors).toHaveLength(0);
    });

    it("accepts a HAVING rule referencing a groupBy field", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          groupBy: ["deals.amount"],
          aggregations: [{ field: "deals.hs_object_id", function: "COUNT", alias: "cnt" }],
          having: {
            operator: "AND",
            rules: [{ field: "deals.amount", op: "gt", value: 100 }],
          },
        })
      );
      expect(errors).toHaveLength(0);
    });

    it("rejects a HAVING rule referencing neither an aggregation alias nor a groupBy field", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          groupBy: ["deals.pipeline"],
          aggregations: [{ field: "deals.amount", function: "SUM", alias: "total_amount" }],
          having: {
            operator: "AND",
            rules: [{ field: "deals.dealname", op: "eq", value: "x" }],
          },
        })
      );
      expect(
        errors.some(
          (e) => e.includes("HAVING") && e.includes("dealname")
        )
      ).toBe(true);
    });

    it("allows aggregations without group by", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          groupBy: [],
          aggregations: [{ field: "deals.amount", function: "COUNT", alias: "Total" }],
        })
      );
      expect(errors).toHaveLength(0);
    });
  });

  // ─── validation completeness (crash-shape configs) ──────

  describe("validateRecipeConfig — crash shapes", () => {
    it("rejects a field missing its alias (the live-evidence esc(undefined) crash)", () => {
      // POST /api/recipes accepted { object:'contacts', property:'email' } with
      // no alias; buildFieldExpression then called esc(undefined) → TypeError.
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [
            { object: "deals", property: "email" } as unknown as RecipeConfig["fields"][number],
          ],
        })
      );
      expect(errors.some((e) => e.includes("alias"))).toBe(true);
    });

    it("rejects a field with an empty-string alias", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [{ object: "deals", property: "amount", alias: "", sqlFunction: null }],
        })
      );
      expect(errors.some((e) => e.includes("alias"))).toBe(true);
    });

    it("rejects a field missing its property", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [
            { object: "deals", alias: "X" } as unknown as RecipeConfig["fields"][number],
          ],
        })
      );
      expect(errors.some((e) => e.includes("property"))).toBe(true);
    });

    it("rejects a field missing its object", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [
            { property: "amount", alias: "X" } as unknown as RecipeConfig["fields"][number],
          ],
        })
      );
      expect(errors.some((e) => e.includes("object"))).toBe(true);
    });

    it("rejects an aggregation with an empty alias", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          aggregations: [{ field: "deals.amount", function: "SUM", alias: "" }],
        })
      );
      expect(errors.some((e) => e.includes("alias"))).toBe(true);
    });

    it("rejects a COUNT aggregation with an empty alias (COUNT skips field but still emits AS alias)", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          aggregations: [
            { field: "deals.amount", function: "COUNT", alias: "" as unknown as string },
          ],
        })
      );
      expect(errors.some((e) => e.includes("alias"))).toBe(true);
    });

    it("rejects an aggregation missing its field for a non-COUNT function", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          aggregations: [
            { function: "SUM", alias: "Total" } as unknown as RecipeConfig["aggregations"][number],
          ],
        })
      );
      expect(errors.some((e) => e.toLowerCase().includes("aggregation"))).toBe(true);
    });

    it("rejects an empty-string groupBy entry", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          groupBy: [""],
          aggregations: [{ field: "deals.amount", function: "SUM", alias: "Total" }],
        })
      );
      expect(errors.some((e) => e.includes("Group-by"))).toBe(true);
    });

    it("rejects an orderBy field that is empty", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          orderBy: [{ field: "", direction: "DESC" }],
        })
      );
      expect(errors.some((e) => e.toLowerCase().includes("order"))).toBe(true);
    });

    it("rejects an orderBy field that matches no selected field alias", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [{ object: "deals", property: "amount", alias: "Amount", sqlFunction: null }],
          orderBy: [{ field: "NotAColumn", direction: "ASC" }],
        })
      );
      expect(errors.some((e) => e.toLowerCase().includes("order"))).toBe(true);
    });

    it("accepts an orderBy field that matches a selected field alias", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [{ object: "deals", property: "amount", alias: "Amount", sqlFunction: null }],
          orderBy: [{ field: "Amount", direction: "DESC" }],
        })
      );
      expect(errors).toHaveLength(0);
    });

    it("accepts an orderBy field that matches an aggregation alias", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          groupBy: ["deals.pipeline"],
          aggregations: [{ field: "deals.amount", function: "SUM", alias: "Total" }],
          orderBy: [{ field: "Total", direction: "DESC" }],
        })
      );
      expect(errors).toHaveLength(0);
    });
  });

  // ─── / esc() must not silently rename aliases ──────

  describe("esc() alias round-trip", () => {
    it("keeps a multi-word alias containing a SQL keyword intact in emitted SQL", () => {
      // "Days From Close" contains FROM. The old esc() stripped FROM →
      // AS "Days Close", silently renaming the column. Quoted identifiers make
      // keyword stripping unnecessary; the alias must round-trip verbatim.
      const config = makeConfig({
        fields: [
          {
            object: "deals",
            property: "days_to_close",
            alias: "Days From Close",
            sqlFunction: null,
          },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain(`AS "Days From Close"`);
    });

    it("escapes an embedded double-quote in an alias per SQL standard", () => {
      const config = makeConfig({
        fields: [
          {
            object: "deals",
            property: "amount",
            alias: 'weird"alias',
            sqlFunction: null,
          },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      // Standard SQL doubles the quote inside a quoted identifier.
      expect(sql).toContain(`AS "weird""alias"`);
    });

    it("validation rejects an alias with disallowed characters (e.g. a quote)", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [
            { object: "deals", property: "amount", alias: 'bad"alias', sqlFunction: null },
          ],
        })
      );
      expect(errors.some((e) => e.includes("alias"))).toBe(true);
    });

    it("validation accepts a multi-word alias with a keyword and punctuation", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [
            {
              object: "deals",
              property: "amount",
              alias: "Amount (USD) - From Close %",
              sqlFunction: null,
            },
          ],
        })
      );
      expect(errors).toHaveLength(0);
    });
  });

  // ─── Schedule Presets ──────────────────────────────────────────────

  describe("SCHEDULE_PRESETS", () => {
    it("has expected number of presets", () => {
      expect(SCHEDULE_PRESETS.length).toBe(8);
    });

    it("includes daily and weekly presets, with UTC qualifiers on clock-time labels", () => {
      const labels = SCHEDULE_PRESETS.map((p) => p.label);
      expect(labels).toContain("Daily at 8am (UTC)");
      expect(labels).toContain("Weekly (Monday 8am UTC)");
      // Clock-time presets must carry a UTC qualifier so users don't assume local time.
      for (const p of SCHEDULE_PRESETS) {
        if (/\d(am|pm)|midnight/i.test(p.label)) {
          expect(p.label).toContain("UTC");
        }
      }
    });

    it("includes Custom preset with empty cron", () => {
      const custom = SCHEDULE_PRESETS.find((p) => p.label === "Custom");
      expect(custom).toBeDefined();
      expect(custom!.cron).toBe("");
    });

    it("all non-custom presets have valid cron patterns", () => {
      const cronPattern = /^[\d*/,-]+ [\d*/,-]+ [\d*/,-]+ [\d*/,-]+ [\d*/,-]+$/;
      for (const preset of SCHEDULE_PRESETS.filter((p) => p.label !== "Custom")) {
        expect(preset.cron).toMatch(cronPattern);
      }
    });
  });

  // ─── Edge Cases / Security ─────────────────────────────────────────

  describe("edge cases and security", () => {
    it("rejects a field property containing special characters at validate time", () => {
      // esc() no longer strips content — the property charset is enforced up
      // front so a quote-bearing property never reaches an emitted JSONB key.
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [
            { object: "deals", property: "deal'name", alias: "Name", sqlFunction: null },
          ],
        })
      );
      expect(errors.some((e) => e.includes("invalid characters"))).toBe(true);
    });

    it("rejects a SQL-injection alias at validate time and never breaks out of the quoted identifier", () => {
      const badConfig = makeConfig({
        fields: [
          { object: "deals", property: "dealname", alias: "Name'; DROP TABLE--", sqlFunction: null },
        ],
      });
      // Primary defense: validation rejects the alias charset.
      const errors = validateRecipeConfig(badConfig);
      expect(errors.some((e) => e.includes("alias"))).toBe(true);

      // Defense in depth: even if a caller skips validation, the alias sits
      // inside a quoted identifier and any embedded quote is doubled, so the
      // injection cannot terminate the identifier and reach executable SQL.
      const { sql } = buildRecipeQuery(badConfig, "org-1");
      expect(sql).toContain(`AS "Name'; DROP TABLE--"`);
      // No lone (undoubled) double-quote inside the alias to break out with.
      expect(sql).not.toMatch(/AS "[^"]*"[^",\n]/);
    });

    it("handles empty fields array with aggregations", () => {
      const config = makeConfig({
        fields: [],
        groupBy: ["deals.pipeline"],
        aggregations: [
          { field: "deals.amount", function: "SUM", alias: "Total" },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("SELECT");
      expect(sql).toContain("SUM(");
    });

    it("handles config with no filters", () => {
      const config = makeConfig({ filters: { operator: "AND", rules: [] } });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("WHERE base.org_id = $1");
      expect(sql).not.toContain("$3");
    });

    it("handles joined field in base object position", () => {
      const config = makeConfig({
        joins: [{ object: "contacts", via: "deal_to_contact", joinType: "LEFT" }],
        fields: [
          { object: "contacts", property: "email", alias: "Email", sqlFunction: null },
        ],
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("j_contacts.properties->>'email'");
    });

    it("filters on joined object field use correct alias", () => {
      const config = makeConfig({
        joins: [{ object: "companies", via: "deal_to_company", joinType: "LEFT" }],
        filters: {
          operator: "AND",
          rules: [{ field: "companies.name", op: "contains", value: "Acme" }],
        },
      });
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("j_companies.properties->>'name'");
    });
  });

  // ─── segmentBy ────────────────────────────────

  describe("segmentBy — cross-module groupBy dimension", () => {
    const aggregatingConfig = (overrides: Partial<RecipeConfig> = {}) =>
      makeConfig({
        fields: [],
        aggregations: [{ field: "deals.amount", function: "SUM", alias: "total_amount" }],
        ...overrides,
      });

    // Backward-compat guard: this fixture captures the exact previous
    // SQL for an aggregating recipe with no segmentBy. Any future change to
    // buildRecipeQuery that alters this string for a config with no
    // segmentBy breaks backward compatibility.
    it("backward-compat: SQL is byte-identical to before segmentBy existed when absent", () => {
      const config = aggregatingConfig();
      const { sql, params } = buildRecipeQuery(config, "org-1");

      const expectedSql = [
        `SELECT SUM(${HOME_AMOUNT}) AS "total_amount"`,
        `FROM crm_objects AS base`,
        `WHERE base.org_id = $1\n  AND base.object_type = $2`,
        `LIMIT 10000`,
      ].join("\n");

      expect(sql).toBe(expectedSql);
      expect(params).toEqual(["org-1", "deals"]);
      expect(sql).not.toMatch(/THEN '[^']*'/); // no segment bucket labels
    });

    it("compiles buckets into a CASE WHEN grouping expression, first match wins", () => {
      const config = aggregatingConfig({
        segmentBy: {
          alias: "size_segment",
          buckets: [
            {
              label: "Enterprise",
              scope: { match: "all", rules: [{ field: "amount", operator: "gte", value: 100000 }] },
            },
            {
              label: "SMB",
              scope: { match: "all", rules: [{ field: "amount", operator: "lt", value: 100000 }] },
            },
          ],
          fallbackLabel: "Unclassified",
        },
      });
      const { sql, params } = buildRecipeQuery(config, "org-1");

      expect(sql).toContain(`CASE WHEN (NULLIF(base.properties->>'amount', '')::numeric >= $3::numeric) THEN 'Enterprise'`);
      expect(sql).toContain(`WHEN (NULLIF(base.properties->>'amount', '')::numeric < $4::numeric) THEN 'SMB'`);
      expect(sql).toContain(`ELSE 'Unclassified' END`);
      expect(sql).toContain(`AS "size_segment"`);
      expect(sql).toContain(`GROUP BY`);
      // GROUP BY must repeat the identical CASE expression (Postgres requires
      // every non-aggregated SELECT expression to appear in GROUP BY).
      const groupByLine = sql.split("\n").find((l) => l.startsWith("GROUP BY"))!;
      expect(groupByLine).toContain("CASE WHEN");
      expect(params).toEqual(["org-1", "deals", 100000, 100000]);
    });

    it("degrades safely for an empty-scope bucket (no rows match a TRUE/empty rule list)", () => {
      const config = aggregatingConfig({
        segmentBy: {
          alias: "seg",
          buckets: [{ label: "Everything", scope: { match: "all", rules: [] } }],
          fallbackLabel: "None",
        },
      });
      // An empty-rules bucket is skipped by buildSegmentByCase (mirrors
      // compileToSql's own "TRUE" no-op for an empty filter list) — never
      // throws, never emits invalid SQL.
      expect(() => buildRecipeQuery(config, "org-1")).not.toThrow();
      const { sql } = buildRecipeQuery(config, "org-1");
      expect(sql).toContain("ELSE 'None' END");
    });

    it("validateRecipeConfig rejects a malformed segmentBy before it reaches SQL generation", () => {
      const missingAlias = makeConfig({
        segmentBy: {
          alias: "",
          buckets: [{ label: "A", scope: { match: "all", rules: [] } }],
          fallbackLabel: "Other",
        },
      });
      expect(validateRecipeConfig(missingAlias)).toContain(
        "segmentBy.alias is required and must be alphanumeric/underscore"
      );

      const emptyBuckets = makeConfig({
        segmentBy: { alias: "seg", buckets: [], fallbackLabel: "Other" },
      });
      expect(validateRecipeConfig(emptyBuckets)).toContain("segmentBy.buckets must be a non-empty array");
    });

    it("config round-trip: a segmentBy value serialized to JSON and back compiles identically", () => {
      const original: RecipeConfig["segmentBy"] = {
        alias: "seg",
        buckets: [{ label: "Won", scope: { match: "all", rules: [{ field: "dealstage", operator: "eq", value: "closedwon" }] } }],
        fallbackLabel: "Other",
      };
      const roundTripped = JSON.parse(JSON.stringify(original)) as typeof original;

      const config1 = aggregatingConfig({ segmentBy: original });
      const config2 = aggregatingConfig({ segmentBy: roundTripped });

      expect(buildRecipeQuery(config1, "org-1").sql).toBe(buildRecipeQuery(config2, "org-1").sql);
    });
  });
});

// ─── SQL-mode dry run (R-U3) ─────────────────────────────
// A raw-SQL recipe has no baseObject or fields; validation and dry-run must
// not demand visual-builder concepts of it.

import { dryRunRecipe } from "./engine";

describe("sqlMode relaxation (R-U3)", () => {
  const sqlConfig = makeConfig({
    sqlMode: true,
    rawSql: "SELECT properties->>'dealname' AS name FROM crm_objects WHERE object_type = 'deals'",
    baseObject: "",
    fields: [],
    aggregations: [],
  });

  it("validateRecipeConfig accepts a sqlMode config without baseObject or fields", () => {
    expect(validateRecipeConfig(sqlConfig)).toHaveLength(0);
  });

  it("dryRunRecipe skips the baseObject count probe and previews the raw query", async () => {
    const topLevelQueries: string[] = [];
    const stub = {
      unsafe: async (q: unknown) => {
        topLevelQueries.push(String(q));
        return [{ cnt: "0" }];
      },
      begin: async <T>(
        cb: (tx: { unsafe: (...a: unknown[]) => Promise<unknown[]> }) => Promise<T>
      ): Promise<T> =>
        cb({
          unsafe: async (q: unknown) => {
            const text = String(q);
            // The executor's raw-SQL hardening check.
            if (text.includes("pg_roles")) return [{ has_role: true, has_view: true, can_set_config: false }];
            if (text.startsWith("SET ") || text.includes("set_config")) return [];
            return [{ cnt: "42" }];
          },
        }),
    };

    const result = await dryRunRecipe(
      sqlConfig,
      "org-1",
      stub as unknown as Parameters<typeof dryRunRecipe>[2]
    );

    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.rowPreview).toBe(42);
    // The visual-builder probe (`object_type = $2` COUNT) must never fire
    // with baseObject "" it would report "No  found in your CRM data".
    expect(topLevelQueries.some((q) => q.includes("object_type = $2"))).toBe(false);
  });
});

describe("filter rule op validation", () => {
  const base = {
    baseObject: "deals",
    fields: [{ object: "deals", property: "dealname", alias: "name" }],
    joins: [],
    computedFields: [],
    groupBy: [],
    orderBy: [],
    aggregations: [],
    having: null,
    limit: 100,
    schedule: null,
    changeAlertThreshold: null,
  };

  it("rejects a leaf rule missing op (the wrong-key shape: operator instead of op)", () => {
    const config = {
      ...base,
      filters: {
        operator: "AND",
        rules: [{ field: "deals.amount", operator: "gt", value: "5" } as never],
      },
    } as RecipeConfig;
    const errors = validateRecipeConfig(config);
    expect(errors.some((e) => e.includes("deals.amount") && e.toLowerCase().includes("operator"))).toBe(true);
  });

  it("rejects a leaf rule with an unrecognized op", () => {
    const config = {
      ...base,
      filters: {
        operator: "AND",
        rules: [{ field: "deals.amount", op: "bogus_op", value: "5" }],
      },
    } as RecipeConfig;
    const errors = validateRecipeConfig(config);
    expect(errors.some((e) => e.includes("bogus_op"))).toBe(true);
  });

  it("accepts every operator buildOperator recognizes", () => {
    for (const op of ["eq","neq","gt","gte","lt","lte","contains","not_contains","starts_with","ends_with","is_null","is_not_null","in","not_in","between","in_last_days","this_quarter","this_year"]) {
      // between needs two values (validates comparison values)
      const value = op === "between" ? "1,5" : "5";
      const config = {
        ...base,
        filters: { operator: "AND", rules: [{ field: "deals.amount", op, value }] },
      } as RecipeConfig;
      expect(validateRecipeConfig(config)).toEqual([]);
    }
  });

  it("rejects malformed rules nested inside groups", () => {
    const config = {
      ...base,
      filters: {
        operator: "AND",
        rules: [
          { operator: "OR", rules: [{ field: "deals.dealstage", op: "not_an_op", value: "x" }] },
        ],
      },
    } as RecipeConfig;
    const errors = validateRecipeConfig(config);
    expect(errors.some((e) => e.includes("not_an_op"))).toBe(true);
  });
});

// ─── SQL correctness classes (review P2 list) ──────────────
describe("recipe SQL correctness classes", () => {
  const segment = (overrides: Partial<NonNullable<RecipeConfig["segmentBy"]>> = {}): NonNullable<RecipeConfig["segmentBy"]> => ({
    alias: "size_segment",
    buckets: [
      { label: "Enterprise", scope: { match: "all", rules: [{ field: "amount", operator: "gte", value: 100000 }] } },
      { label: "SMB", scope: { match: "all", rules: [{ field: "amount", operator: "lt", value: 100000 }] } },
    ],
    fallbackLabel: "Unclassified",
    ...overrides,
  });

  describe("class 1: segmentBy without aggregations", () => {
    it("selects the segment CASE as a per-row column so every pushed parameter is referenced", () => {
      const { sql, params } = buildRecipeQuery(makeConfig({ segmentBy: segment() }), "org-1");
      expect(sql).toMatch(/\(CASE WHEN .* END\) AS "size_segment"/);
      // Every bound parameter must be referenced, or Postgres rejects the count.
      for (let i = 1; i <= params.length; i++) expect(sql).toMatch(new RegExp(`\\$${i}(?!\\d)`));
      expect(sql).not.toContain("GROUP BY");
    });

    it("a segmentBy whose buckets all have empty scopes still compiles to a CASE with a WHEN", () => {
      const everything = segment({ buckets: [{ label: "Everything", scope: { match: "all", rules: [] } }] });
      expect(buildRecipeQuery(makeConfig({ segmentBy: everything }), "org-1").sql).not.toMatch(/CASE\s+ELSE/);
      const agg = makeConfig({
        fields: [],
        aggregations: [{ field: "deals.amount", function: "SUM", alias: "total" }],
        segmentBy: everything,
      });
      expect(buildRecipeQuery(agg, "org-1").sql).not.toMatch(/CASE\s+ELSE/);
    });
  });

  describe("class 1: segmentBy with a group-by and no aggregations", () => {
    const grouped = () =>
      makeConfig({
        fields: [{ object: "deals", property: "dealstage", alias: "dealstage" }],
        groupBy: ["deals.dealstage"],
        segmentBy: segment(),
        aggregations: [],
      });

    it("puts the segment CASE in GROUP BY whenever a GROUP BY clause is emitted", () => {
      const { sql } = buildRecipeQuery(grouped(), "org-1");
      const groupBy = sql.split("\n").find((line) => line.startsWith("GROUP BY"));
      expect(groupBy).toBeDefined();
      expect(groupBy).toMatch(/\(CASE WHEN .* END\)/);
    });

    it("puts a computed field in GROUP BY whenever a GROUP BY clause is emitted", () => {
      const { sql } = buildRecipeQuery(
        makeConfig({
          fields: [{ object: "deals", property: "dealstage", alias: "dealstage" }],
          groupBy: ["deals.dealstage"],
          computedFields: [{ alias: "Name Upper", expression: "", sqlFunction: "UPPER", args: [{ type: "field", value: "dealname" }] }],
        }),
        "org-1"
      );
      const groupBy = sql.split("\n").find((line) => line.startsWith("GROUP BY"));
      expect(groupBy).toContain("UPPER(base.properties->>'dealname')");
    });
  });

  describe("group-by without aggregations returns one row per group", () => {
    it("rejects a selected field that is not a group-by key, naming the field", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [
            { object: "deals", property: "dealname", alias: "dealname" },
            { object: "deals", property: "dealstage", alias: "dealstage" },
          ],
          groupBy: ["deals.dealstage"],
        })
      );
      const msg = errors.find((e) => e.includes('"dealname"'));
      expect(msg).toBeDefined();
      expect(msg).toContain("group-by");
      expect(errors.some((e) => e.includes('"dealstage"'))).toBe(false);
    });

    it("rejects ordering by a group-by key that is not a selected field", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [{ object: "deals", property: "amount", alias: "amount" }],
          groupBy: ["deals.amount", "deals.dealstage"],
          orderBy: [{ field: "dealstage", direction: "ASC" }],
        })
      );
      expect(errors).toContain(
        'Order-by field "dealstage" is a group-by key but is not a selected field; add it to the selected fields to order by it'
      );
    });

    it("accepts ordering by a group-by key once it is selected", () => {
      expect(
        validateRecipeConfig(
          makeConfig({
            fields: [{ object: "deals", property: "dealstage", alias: "dealstage" }],
            groupBy: ["deals.dealstage"],
            orderBy: [{ field: "dealstage", direction: "ASC" }],
          })
        )
      ).toEqual([]);
    });
  });

  describe("class 2: unknown segment-bucket operators", () => {
    const badOp = () =>
      makeConfig({
        segmentBy: segment({
          buckets: [{ label: "Won", scope: { match: "all", rules: [{ field: "dealstage", operator: "equals" as never, value: "won" }] } }],
        }),
      });

    it("validateRecipeConfig rejects an unknown bucket operator and lists the allowed ones", () => {
      const msg = validateRecipeConfig(badOp()).find((e) => e.includes('"equals"'));
      expect(msg).toBeDefined();
      expect(msg).toContain("Won");
      expect(msg).toContain("eq, neq, gt, gte, lt, lte, contains, is_empty, is_not_empty");
    });

    it("buildRecipeQuery throws on an unknown bucket operator instead of compiling it to TRUE", () => {
      expect(() => buildRecipeQuery(badOp(), "org-1")).toThrow(/Unsupported rule operator "equals"/);
    });

    it("validateRecipeConfig rejects a bucket rule with no usable field", () => {
      const cfg = makeConfig({
        segmentBy: segment({
          buckets: [{ label: "Bad", scope: { match: "all", rules: [{ field: "", operator: "eq", value: "x" }] } }],
        }),
      });
      expect(validateRecipeConfig(cfg).some((e) => e.includes("Bad") && e.toLowerCase().includes("field"))).toBe(true);
    });
  });

  describe("class 3: ORDER BY an output that aggregation mode drops", () => {
    const aggBase = {
      fields: [{ object: "deals", property: "dealname", alias: "Deal Name", sqlFunction: null }],
      groupBy: ["deals.dealstage"],
      aggregations: [{ field: "deals.amount", function: "SUM" as const, alias: "Total" }],
    };

    it("rejects ordering by a selected-field alias in aggregation mode, naming the field and why", () => {
      const errors = validateRecipeConfig(makeConfig({ ...aggBase, orderBy: [{ field: "Deal Name", direction: "ASC" }] }));
      const msg = errors.find((e) => e.includes('"Deal Name"'));
      expect(msg).toBeDefined();
      expect(msg!.toLowerCase()).toContain("aggregation");
    });

    it("rejects the same in the joined aggregation path", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          ...aggBase,
          joins: [{ object: "contacts", via: "associations", joinType: "LEFT" }],
          orderBy: [{ field: "Deal Name", direction: "ASC" }],
        })
      );
      expect(errors.some((e) => e.includes('"Deal Name"'))).toBe(true);
    });

    it("accepts group-by, segment, aggregation and computed outputs in aggregation mode", () => {
      const ok = (field: string) =>
        validateRecipeConfig(
          makeConfig({
            ...aggBase,
            computedFields: [{ alias: "Stage Upper", expression: "", sqlFunction: "UPPER", args: [{ type: "field", value: "dealstage" }] }],
            segmentBy: segment(),
            orderBy: [{ field, direction: "DESC" }],
          })
        );
      for (const f of ["dealstage", "size_segment", "Total", "Stage Upper"]) expect(ok(f)).toEqual([]);
    });

    it("accepts the segment alias in non-aggregate mode now that it is a selected column", () => {
      expect(
        validateRecipeConfig(makeConfig({ segmentBy: segment(), orderBy: [{ field: "size_segment", direction: "ASC" }] }))
      ).toEqual([]);
    });
  });

  describe("class 4: duplicate output aliases", () => {
    it("rejects two group-bys that share a property name across objects", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          joins: [{ object: "companies", via: "associations", joinType: "LEFT" }],
          groupBy: ["deals.name", "companies.name"],
          aggregations: [{ field: "deals.hs_object_id", function: "COUNT", alias: "n" }],
        })
      );
      expect(errors.some((e) => /duplicate/i.test(e) && e.includes('"name"'))).toBe(true);
    });

    it("rejects two fields with the same alias in non-aggregate mode", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [
            { object: "deals", property: "dealname", alias: "Name" },
            { object: "deals", property: "amount", alias: "Name" },
          ],
        })
      );
      expect(errors.some((e) => /duplicate/i.test(e) && e.includes('"Name"'))).toBe(true);
    });

    it("rejects aggregation aliases that collide with a group-by output and with the segment alias", () => {
      const errors = validateRecipeConfig(
        makeConfig({
          fields: [],
          groupBy: ["deals.dealstage"],
          aggregations: [
            { field: "deals.amount", function: "SUM", alias: "dealstage" },
            { field: "deals.hs_object_id", function: "COUNT", alias: "size_segment" },
          ],
          segmentBy: segment(),
        })
      );
      const dup = errors.find((e) => /duplicate/i.test(e));
      expect(dup).toBeDefined();
      expect(dup).toContain('"dealstage"');
      expect(dup).toContain('"size_segment"');
    });

    it("does not count a selected field that aggregation mode drops as a duplicate", () => {
      expect(
        validateRecipeConfig(
          makeConfig({
            fields: [{ object: "deals", property: "dealstage", alias: "dealstage" }],
            groupBy: ["deals.dealstage"],
            aggregations: [{ field: "deals.hs_object_id", function: "COUNT", alias: "n" }],
          })
        )
      ).toEqual([]);
    });
  });

  // Found by the sql-correctness.db.test.ts matrix: validation allows plain
  // COUNT without a field, but the flat builder read agg.field.split and threw.
  describe("sibling: COUNT without a field", () => {
    it("builds COUNT(*) in the flat path and in HAVING", () => {
      const cfg = makeConfig({
        fields: [],
        groupBy: ["deals.dealstage"],
        aggregations: [{ function: "COUNT", alias: "n" } as never],
        having: { operator: "AND", rules: [{ field: "n", op: "gt", value: "1" }] },
      });
      expect(validateRecipeConfig(cfg)).toEqual([]);
      const { sql } = buildRecipeQuery(cfg, "org-1");
      expect(sql).toContain(`COUNT(*) AS "n"`);
      expect(sql).toContain("HAVING COUNT(*) > $3::numeric");
    });

    it("a distinct COUNT must name its field", () => {
      const errors = validateRecipeConfig(
        makeConfig({ fields: [], aggregations: [{ function: "COUNT", alias: "n", distinct: true } as never] })
      );
      expect(errors.some((e) => e.includes("COUNT") && e.includes("field"))).toBe(true);
    });
  });

  describe("class 5: filter values and limit", () => {
    it("rejects a blank or non-numeric value on a numeric bucket rule (rules bind Number(value))", () => {
      for (const value of ["", "abc", "1,000"]) {
        const cfg = makeConfig({
          segmentBy: segment({
            buckets: [{ label: "Big", scope: { match: "all", rules: [{ field: "amount", operator: "gt", value }] } }],
          }),
        });
        expect(validateRecipeConfig(cfg).some((e) => e.includes("Big") && /number/i.test(e))).toBe(true);
      }
    });

    it("validateRecipeConfig rejects a limit that is not a whole number in range", () => {
      for (const limit of ["abc", Number.NaN, 0, 1.5, 50001]) {
        expect(validateRecipeConfig(makeConfig({ limit: limit as never })).some((e) => e.startsWith("Limit"))).toBe(true);
      }
    });

    it("buildRecipeQuery refuses an unvalidated limit instead of emitting LIMIT NaN", () => {
      expect(() => buildRecipeQuery(makeConfig({ limit: "abc" as never }), "org-1")).toThrow(/Limit/);
      const joinedAgg = makeConfig({
        fields: [],
        joins: [{ object: "contacts", via: "associations", joinType: "LEFT" }],
        aggregations: [{ field: "deals.hs_object_id", function: "COUNT", alias: "n" }],
        limit: "abc" as never,
      });
      expect(() => buildRecipeQuery(joinedAgg, "org-1")).toThrow(/Limit/);
    });
  });
});

// ─── Schema drift in the dry run ─────────────────────────
// A property deleted or renamed in HubSpot still compiles and runs: it reads
// as NULL on every row. The dry run warns, naming the property, against the
// org's current schema snapshot.

describe("dryRunRecipe schema drift warnings", () => {
  const stub = {
    unsafe: async () => [{ cnt: "3" }],
    begin: async <T>(
      cb: (tx: { unsafe: (...a: unknown[]) => Promise<unknown[]> }) => Promise<T>
    ): Promise<T> =>
      cb({
        unsafe: async (q: unknown) => (String(q).startsWith("SET ") ? [] : [{ cnt: "3" }]),
      }),
  } as unknown as Parameters<typeof dryRunRecipe>[2];

  const schemaSnapshot = {
    objects: ["deals"],
    pipelines: [],
    properties: {
      deals: ["dealname", "amount"].map((name) => ({
        name,
        label: name,
        type: "string",
        fieldType: "text",
        groupName: "dealinformation",
      })),
    },
    associations: [],
    owners: [],
    accountInfo: {},
    discoveredAt: "2026-11-07T00:00:00.000Z",
  };

  it("warns about a referenced property missing from the snapshot and stays valid", async () => {
    const config = makeConfig({
      filters: {
        operator: "AND",
        rules: [{ field: "deals.definitely_missing_prop_392", op: "is_not_null", value: "" }],
      },
    });
    const result = await dryRunRecipe(config, "org-1", stub, { schemaSnapshot });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings.some((w) => w.includes('"definitely_missing_prop_392"'))).toBe(true);
  });

  it("adds no drift warning when every property exists or no snapshot is known", async () => {
    const ok = await dryRunRecipe(makeConfig(), "org-1", stub, { schemaSnapshot });
    expect(ok.warnings).toEqual([]);
    const missing = makeConfig({ fields: [{ object: "deals", property: "gone", alias: "g" }] });
    const unknown = await dryRunRecipe(missing, "org-1", stub, { schemaSnapshot: null });
    expect(unknown.warnings).toEqual([]);
  });
});

// ─── Dry-run sample rows ─────────────────────────────────

describe("dryRunRecipe sample rows", () => {
  const sqlConfig = makeConfig({
    sqlMode: true,
    rawSql: "SELECT properties->>'dealname' AS name FROM crm_objects WHERE object_type = 'deals'",
    baseObject: "",
    fields: [],
    aggregations: [],
  });

  function stubWith(total: number, opts: { failSample?: boolean } = {}) {
    const executed: string[] = [];
    const stub = {
      unsafe: async () => [{ cnt: "0" }],
      begin: async <T>(
        cb: (tx: { unsafe: (...a: unknown[]) => Promise<unknown[]> }) => Promise<T>
      ): Promise<T> =>
        cb({
          unsafe: async (q: unknown) => {
            const text = String(q);
            if (text.includes("pg_roles")) return [{ has_role: true, has_view: true, can_set_config: false }];
            if (text.startsWith("SET ") || text.includes("set_config")) return [];
            executed.push(text);
            if (text.includes("COUNT(*)")) return [{ cnt: String(total) }];
            if (opts.failSample) throw new Error("boom");
            const limit = Number(/LIMIT (\d+)\s*$/.exec(text)?.[1] ?? 1000);
            return Array.from({ length: Math.min(total, limit) }, (_, i) => ({ name: `deal-${i}` }));
          },
        }),
    };
    return { stub: stub as unknown as Parameters<typeof dryRunRecipe>[2], executed };
  }

  it("returns the first 10 rows and flags truncation when more rows exist", async () => {
    const { stub } = stubWith(25);
    const result = await dryRunRecipe(sqlConfig, "org-1", stub);
    expect(result.rowPreview).toBe(25);
    expect(result.sampleRows).toHaveLength(10);
    expect(result.sampleRows?.[0]).toEqual({ name: "deal-0" });
    expect(result.sampleTruncated).toBe(true);
  });

  it("does not flag truncation when the recipe returns exactly 10 rows", async () => {
    const { stub } = stubWith(10);
    const result = await dryRunRecipe(sqlConfig, "org-1", stub);
    expect(result.sampleRows).toHaveLength(10);
    expect(result.sampleTruncated).toBe(false);
  });

  it("returns an empty sample without truncation for a zero-row recipe", async () => {
    const { stub } = stubWith(0);
    const result = await dryRunRecipe(sqlConfig, "org-1", stub);
    expect(result.valid).toBe(true);
    expect(result.sampleRows).toEqual([]);
    expect(result.sampleTruncated).toBe(false);
  });

  it("surfaces a failing sample query as an error, never as an empty sample", async () => {
    const { stub } = stubWith(25, { failSample: true });
    const result = await dryRunRecipe(sqlConfig, "org-1", stub);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.sampleRows).toBeUndefined();
  });

  describe("deal amount aggregates resolve to home currency", () => {
    const cfg = (fn: AggFunction, joins: RecipeConfig["joins"] = []): RecipeConfig => ({
      baseObject: "deals", joins, fields: [], computedFields: [],
      filters: { operator: "AND", rules: [] }, groupBy: ["deals.dealstage"], orderBy: [],
      aggregations: [{ field: "deals.amount", function: fn, alias: "a" }],
      having: null, limit: null, schedule: null, changeAlertThreshold: null,
    });

    it("SUM and AVG over deals.amount read the home-currency amount", () => {
      for (const fn of ["SUM", "AVG"] as AggFunction[]) {
        const { sql } = buildRecipeQuery(cfg(fn), "org-1");
        expect(sql).toContain(`${fn}(${HOME_AMOUNT})`);
      }
    });

    it("the joined aggregation path also reads the home-currency amount", () => {
      const { sql } = buildRecipeQuery(cfg("SUM", [{ object: "companies", via: "associations", joinType: "LEFT" }]), "org-1");
      expect(sql).toContain("amount_in_home_currency");
    });

    it("COUNT over deals.amount is unchanged", () => {
      const { sql } = buildRecipeQuery(cfg("COUNT"), "org-1");
      expect(sql).not.toContain("amount_in_home_currency");
    });
  });
});
