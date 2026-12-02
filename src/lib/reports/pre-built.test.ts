import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PRE_BUILT_REPORTS } from "./pre-built";
import { buildRecipeQuery, validateRecipeConfig } from "@/lib/recipes/engine";

describe("PRE_BUILT_REPORTS", () => {
  const orgId = "org-1";

  for (const [key, report] of Object.entries(PRE_BUILT_REPORTS)) {
    describe(key, () => {
      it("passes structural validation", () => {
        const errors = validateRecipeConfig(report.config);
        expect(errors).toEqual([]);
      });

      it("builds a query through the real recipe engine without throwing", () => {
        // This is the exact call the reports run route makes
        // (src/app/api/reports/[id]/run/route.ts). Pre-built configs that use
        // bare property names instead of the "object.property" format the
        // engine expects crash here with "Cannot read properties of
        // undefined (reading 'replace')" — this test is the fixture that
        // would have caught that regression.
        const { sql, params, restricted } = buildRecipeQuery(report.config, orgId);
        expect(sql).toContain("FROM");
        expect(sql).not.toContain("undefined");
        if (report.config.sqlMode) {
          // Raw SQL is scoped by the restricted executor, not a bound org parameter.
          expect(restricted).toBe(true);
          expect(params).toEqual([]);
        } else {
          expect(params[0]).toBe(orgId);
        }
      });

      it("does not reference a computed-field alias in groupBy", () => {
        // buildRecipeQuery auto-appends computed-field expressions to
        // GROUP BY when aggregations + computedFields are both present.
        // Listing the alias again in groupBy would try to read it as a
        // real crm_objects property (which doesn't exist) instead.
        const computedAliases = new Set(
          (report.config.computedFields ?? []).map((c) => c.alias)
        );
        for (const groupField of report.config.groupBy) {
          const prop = groupField.includes(".")
            ? groupField.split(".")[1]
            : groupField;
          expect(computedAliases.has(prop)).toBe(false);
        }
      });
    });
  }

  it("covers all 6 known pre-built report keys", () => {
    expect(Object.keys(PRE_BUILT_REPORTS).sort()).toEqual(
      [
        "closed_deals_by_month",
        "deal_velocity",
        "pipeline_by_stage",
        "rep_activity_summary",
        "revenue_waterfall",
        "win_loss_analysis",
      ].sort()
    );
  });
});

// Bug-class guard: portals with custom pipelines store numeric stage
// IDs, so a literal closedwon/closedlost filter silently matches nothing.
// Default reports and recipes must decide open/won/lost from hs_is_closed and
// hs_is_closed_won.
describe("default reports decide closed and won from HubSpot flags", () => {
  const files = ["src/lib/reports/pre-built.ts", "src/lib/recipes/defaults.ts"];
  const LITERAL_STAGE_RE = /['"`](closedwon|closedlost)\b[^'"`\n]*['"`]|dealstage'\s*(=|IN|<>|!=)\s*'closed/gi;

  for (const file of files) {
    it(`${file} has no literal closed-stage filter`, () => {
      const src = fs.readFileSync(path.join(process.cwd(), file), "utf8");
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(code.match(LITERAL_STAGE_RE) ?? []).toEqual([]);
    });
  }

  it("no pre-built report filters dealstage", () => {
    for (const report of Object.values(PRE_BUILT_REPORTS)) {
      const fields = JSON.stringify(report.config.filters);
      expect(fields).not.toContain("deals.dealstage");
    }
  });

  it("Pipeline by Stage and Rep Activity Summary are restricted to open deals", () => {
    for (const key of ["pipeline_by_stage", "rep_activity_summary"]) {
      expect(PRE_BUILT_REPORTS[key].config.filters.rules).toContainEqual({
        field: "deals.hs_is_closed",
        op: "eq",
        value: "false",
      });
    }
  });

  it("Deal Velocity raw SQL filters won deals on hs_is_closed_won", () => {
    const sql = PRE_BUILT_REPORTS.deal_velocity.config.rawSql ?? "";
    expect(sql).toContain("properties->>'hs_is_closed_won' = 'true'");
  });
});

// Bug-class guard: money aggregates in default reports are summed in
// the portal home currency, never over raw mixed-currency deals.amount.
describe("default report money aggregates use home currency", () => {
  for (const [key, report] of Object.entries(PRE_BUILT_REPORTS)) {
    it(`${key} never aggregates raw deals.amount`, () => {
      const { sql } = buildRecipeQuery(report.config, "org-1");
      const money = /\b(SUM|AVG)\(/.test(sql);
      if (!money) return;
      expect(sql).toContain("amount_in_home_currency");
      // A SUM/AVG whose argument starts with a bare amount read is a raw aggregate.
      expect(sql).not.toMatch(/\b(SUM|AVG)\(\s*(\(CASE WHEN btrim\()?(NULLIF\()?[a-z_]*\.?properties->>'amount'/);
    });

    it(`${key} declares a label and format for every result column`, () => {
      for (const col of report.columns) {
        expect(col.label.length).toBeGreaterThan(0);
      }
      const moneyAliases = report.config.aggregations
        .filter((a) => a.field === "deals.amount")
        .map((a) => a.alias);
      for (const alias of moneyAliases) {
        expect(report.columns.find((c) => c.key === alias)?.format).toBe("currency");
      }
    });
  }
});
