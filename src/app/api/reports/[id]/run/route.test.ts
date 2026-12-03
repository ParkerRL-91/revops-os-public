import { describe, it, expect, vi } from "vitest";
import type { RecipeConfig } from "@/types";

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {},
  client: {},
  schema: { reports: {}, recipes: {} },
}));

const { resolveReportConfig } = await import("./route");

const baseRecipeConfig: RecipeConfig = {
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
};

describe("resolveReportConfig", () => {
  it("resolves a recipe-backed report to the linked recipe's config", () => {
    const report = { sourceType: "recipe", recipeId: "recipe-1", preBuiltKey: null };
    const recipe = { id: "recipe-1", orgId: "org-1", config: baseRecipeConfig };

    const result = resolveReportConfig(report, recipe);

    expect(result).toEqual({ ok: true, config: baseRecipeConfig });
  });

  it("resolves a guided metric report to its generated recipe's config", () => {
    const report = { sourceType: "guided_metric", recipeId: "recipe-g", preBuiltKey: null };
    const recipe = { id: "recipe-g", orgId: "org-1", config: baseRecipeConfig };
    expect(resolveReportConfig(report, recipe)).toEqual({ ok: true, config: baseRecipeConfig });
    expect(resolveReportConfig(report, null)).toEqual({ ok: false, error: "Linked recipe not found" });
  });

  it("errors when a recipe-backed report has no linked recipe", () => {
    const report = { sourceType: "recipe", recipeId: "recipe-missing", preBuiltKey: null };

    const result = resolveReportConfig(report, null);

    expect(result).toEqual({ ok: false, error: "Linked recipe not found" });
  });

  it("resolves a pre-built report to the matching PRE_BUILT_REPORTS config", () => {
    const report = { sourceType: "pre_built", recipeId: null, preBuiltKey: "pipeline_by_stage" };

    const result = resolveReportConfig(report, null);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.baseObject).toBe("deals");
      expect(result.config.groupBy).toContain("deals.dealstage");
    }
  });

  it("errors when preBuiltKey does not match any known pre-built report", () => {
    const report = { sourceType: "pre_built", recipeId: null, preBuiltKey: "does_not_exist" };

    const result = resolveReportConfig(report, null);

    expect(result).toEqual({ ok: false, error: "Unknown preBuiltKey: does_not_exist" });
  });

  it("errors when sourceType is pre_built but preBuiltKey is missing", () => {
    const report = { sourceType: "pre_built", recipeId: null, preBuiltKey: null };

    const result = resolveReportConfig(report, null);

    expect(result).toEqual({ ok: false, error: "Report has no preBuiltKey set" });
  });

  it("errors for an unsupported sourceType", () => {
    const report = { sourceType: "manual", recipeId: null, preBuiltKey: null };

    const result = resolveReportConfig(report, null);

    expect(result).toEqual({ ok: false, error: "Unsupported sourceType: manual" });
  });
});
