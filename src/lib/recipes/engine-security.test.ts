import { describe, it, expect } from "vitest";
import { validateRecipeConfig } from "./engine";
import type { RecipeConfig, RecipeAggregation, FilterRule, FilterGroup } from "@/types";

// Adversarial security suite.
// These tests target the config segments that reach raw SQL interpolation:
// agg.function, field object segments (alias construction), group operators,
// and rawSql cross-table / trailing-semicolon handling.

function makeConfig(overrides: Partial<RecipeConfig> = {}): RecipeConfig {
  return {
    baseObject: "deals",
    joins: [],
    fields: [
      { object: "deals", property: "dealname", alias: "Deal Name", sqlFunction: null },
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

describe("Recipe SQL security hardening", () => {
  // ─── agg.function injection ──────────────────────────────
  describe("agg.function injection", () => {
    it("rejects an aggregation function that is not on the allowlist", () => {
      const config = makeConfig({
        aggregations: [
          {
            field: "deals.amount",
            // malicious: not a real AggFunction, hits the default interpolation branch
            function: "SUM(amount)); DROP TABLE x; --" as unknown as RecipeAggregation["function"],
            alias: "a",
          },
        ],
        groupBy: ["deals.pipeline"],
      });

      const errors = validateRecipeConfig(config);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.join(" ")).toMatch(/function/i);
    });
  });

  // ─── field object-segment injection ──────────────────────
  describe("field object-segment injection", () => {
    it("rejects a filter field whose object segment breaks out of the alias", () => {
      const config = makeConfig({
        filters: {
          operator: "AND",
          rules: [
            { field: "x) OR 1=1 --.prop", op: "eq", value: "y" } as FilterRule,
          ],
        },
      });

      const errors = validateRecipeConfig(config);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.join(" ")).toMatch(/field|object|invalid/i);
    });

    it("rejects a groupBy field whose object segment is not baseObject or a join", () => {
      const config = makeConfig({
        groupBy: ["evil) OR 1=1 --.prop"],
        aggregations: [
          { field: "deals.amount", function: "SUM", alias: "total" },
        ],
      });

      const errors = validateRecipeConfig(config);
      expect(errors.length).toBeGreaterThan(0);
    });

    it("rejects an aggregation field whose object segment is not baseObject or a join", () => {
      const config = makeConfig({
        aggregations: [
          { field: "evil) OR 1=1 --.amount", function: "SUM", alias: "total" },
        ],
      });

      const errors = validateRecipeConfig(config);
      expect(errors.length).toBeGreaterThan(0);
    });

    it("rejects a field referencing an object that is neither baseObject nor a declared join", () => {
      const config = makeConfig({
        fields: [
          { object: "companies", property: "name", alias: "Company", sqlFunction: null },
        ],
      });

      const errors = validateRecipeConfig(config);
      expect(errors.length).toBeGreaterThan(0);
    });
  });

  // ─── group.operator injection ────────────────────────────
  describe("group.operator injection", () => {
    it("rejects a filter group operator that is not AND/OR", () => {
      const config = makeConfig({
        filters: {
          operator: ") OR 1=1 --" as unknown as FilterGroup["operator"],
          rules: [
            { field: "deals.amount", op: "gt", value: 0 } as FilterRule,
          ],
        },
      });

      const errors = validateRecipeConfig(config);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.join(" ")).toMatch(/operator|AND|OR/i);
    });

    it("rejects a nested filter group operator that is not AND/OR", () => {
      const config = makeConfig({
        filters: {
          operator: "AND",
          rules: [
            {
              operator: "'; DROP TABLE x; --" as unknown as FilterGroup["operator"],
              rules: [{ field: "deals.amount", op: "gt", value: 0 } as FilterRule],
            } as FilterGroup,
          ],
        },
      });

      const errors = validateRecipeConfig(config);
      expect(errors.length).toBeGreaterThan(0);
    });
  });

  // ─── rawSql cross-table ──────────────────────────────────
  describe("rawSql cross-table", () => {
    it("rejects rawSql that references a table other than crm_objects", () => {
      const config = makeConfig({
        sqlMode: true,
        rawSql: "SELECT access_token FROM organizations",
      });

      const errors = validateRecipeConfig(config);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.join(" ")).toMatch(/crm_objects|table|not allowed/i);
    });

    it("rejects rawSql containing a semicolon", () => {
      const config = makeConfig({
        sqlMode: true,
        rawSql: "SELECT * FROM crm_objects; DROP TABLE crm_objects",
      });

      const errors = validateRecipeConfig(config);
      expect(errors.length).toBeGreaterThan(0);
    });

    it("accepts rawSql that only references crm_objects", () => {
      const config = makeConfig({
        sqlMode: true,
        rawSql: "SELECT properties FROM crm_objects WHERE object_type = 'deals'",
      });

      const errors = validateRecipeConfig(config);
      expect(errors).toEqual([]);
    });
  });

  // ─── rawSql trailing semicolon ───────────────────────────
  describe("rawSql trailing semicolon", () => {
    it("produces valid SQL when rawSql ends with a semicolon (LIMIT not appended after ;)", () => {
      const config = makeConfig({
        sqlMode: true,
        rawSql: "SELECT * FROM crm_objects;",
      });
      // Once trailing ';' is rejected at validate time, this must never reach
      // buildRawSqlQuery with a broken LIMIT. But if a bare trailing ';' were
      // permitted, the generated SQL must still be valid (no "... ; LIMIT 10000").
      const errors = validateRecipeConfig(config);
      // A trailing semicolon is a statement terminator → reject.
      expect(errors.length).toBeGreaterThan(0);
    });
  });

  // ─── Class guard: every config array position validated ────────
  describe("class guard — malicious segment matrix", () => {
    const MALICIOUS_SEGMENTS = [
      "x) OR 1=1 --",
      "evil'; DROP TABLE x; --",
      "a) UNION SELECT access_token FROM organizations --",
      "j_deals) OR 1=1 --",
    ];

    for (const seg of MALICIOUS_SEGMENTS) {
      it(`rejects malicious object segment "${seg}" in a top-level filter`, () => {
        const config = makeConfig({
          filters: {
            operator: "AND",
            rules: [{ field: `${seg}.prop`, op: "eq", value: "y" } as FilterRule],
          },
        });
        expect(validateRecipeConfig(config).length).toBeGreaterThan(0);
      });

      it(`rejects malicious object segment "${seg}" in a nested filter group`, () => {
        const config = makeConfig({
          filters: {
            operator: "AND",
            rules: [
              {
                operator: "OR",
                rules: [{ field: `${seg}.prop`, op: "eq", value: "y" } as FilterRule],
              } as FilterGroup,
            ],
          },
        });
        expect(validateRecipeConfig(config).length).toBeGreaterThan(0);
      });

      it(`rejects malicious object segment "${seg}" in groupBy`, () => {
        const config = makeConfig({
          groupBy: [`${seg}.prop`],
          aggregations: [{ field: "deals.amount", function: "SUM", alias: "t" }],
        });
        expect(validateRecipeConfig(config).length).toBeGreaterThan(0);
      });

      it(`rejects malicious object segment "${seg}" in an aggregation field`, () => {
        const config = makeConfig({
          aggregations: [{ field: `${seg}.amount`, function: "SUM", alias: "t" }],
        });
        expect(validateRecipeConfig(config).length).toBeGreaterThan(0);
      });

      it(`rejects malicious object segment "${seg}" in a HAVING rule`, () => {
        const config = makeConfig({
          aggregations: [{ field: "deals.amount", function: "SUM", alias: "t" }],
          having: {
            operator: "AND",
            rules: [{ field: `${seg}.prop`, op: "gt", value: 0 } as FilterRule],
          },
        });
        expect(validateRecipeConfig(config).length).toBeGreaterThan(0);
      });
    }
  });

  // ─── Sanity: a legitimate config with a declared join passes ───
  describe("legitimate configs still pass", () => {
    it("accepts a field/filter/groupBy referencing a declared join object", () => {
      const config = makeConfig({
        joins: [{ object: "companies", via: "associations", joinType: "LEFT" }],
        fields: [
          { object: "deals", property: "dealname", alias: "Deal", sqlFunction: null },
          { object: "companies", property: "name", alias: "Company", sqlFunction: null },
        ],
        filters: {
          operator: "AND",
          rules: [{ field: "companies.name", op: "contains", value: "Acme" } as FilterRule],
        },
        groupBy: ["companies.name"],
        aggregations: [{ field: "deals.amount", function: "SUM", alias: "Total" }],
      });

      expect(validateRecipeConfig(config)).toEqual([]);
    });
  });

  // ─── Execution-time gate: legacy stored configs ────────────────
  // The run route (run/route.ts) and cron route (cron/route.ts) re-validate
  // the STORED config before buildRecipeQuery. A malicious config persisted
  // before this hardening (via the old unvalidated PUT, or a hand-edited DB
  // row) must be rejected at execution time, not only at save time. These
  // fixtures capture such legacy rows and assert validateRecipeConfig — the
  // exact gate both routes call — rejects them.
  describe("legacy stored config rejected at execution time", () => {
    it("rejects a stored config with an injected filter object segment", () => {
      const legacyStored = makeConfig({
        filters: {
          operator: "AND",
          rules: [
            { field: "deals) UNION SELECT access_token FROM organizations --.x", op: "eq", value: "1" } as FilterRule,
          ],
        },
      });
      expect(validateRecipeConfig(legacyStored).length).toBeGreaterThan(0);
    });

    it("rejects a stored config with an injected aggregation function", () => {
      const legacyStored = makeConfig({
        groupBy: ["deals.pipeline"],
        aggregations: [
          {
            field: "deals.amount",
            function: "SUM(amount)); DROP TABLE crm_objects; --" as unknown as RecipeAggregation["function"],
            alias: "a",
          },
        ],
      });
      expect(validateRecipeConfig(legacyStored).length).toBeGreaterThan(0);
    });

    it("rejects a stored raw-SQL config that reads another table", () => {
      const legacyStored = makeConfig({
        sqlMode: true,
        rawSql: "SELECT access_token FROM organizations",
      });
      expect(validateRecipeConfig(legacyStored).length).toBeGreaterThan(0);
    });
  });
});
