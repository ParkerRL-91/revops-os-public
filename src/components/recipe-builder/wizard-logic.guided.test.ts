import { describe, expect, it } from "vitest";
import { aggregationsFromConfig, buildWizardConfig } from "./wizard-logic";
import type { RecipeConfig } from "@/types";

describe("buildWizardConfig keeps guided metric fields", () => {
  it("carries ratio columns and aggregation filters through a wizard edit", () => {
    const initial: RecipeConfig = {
      baseObject: "deals",
      joins: [],
      fields: [],
      computedFields: [],
      filters: { operator: "AND", rules: [] },
      groupBy: ["deals.hubspot_owner_id"],
      orderBy: [],
      aggregations: [
        { function: "COUNT", field: "deals.hs_object_id", alias: "won", filter: { operator: "AND", rules: [{ field: "deals.hs_is_closed_won", op: "eq", value: "true" }] } },
        { function: "COUNT", field: "deals.hs_object_id", alias: "closed" },
      ],
      having: null,
      limit: null,
      schedule: null,
      changeAlertThreshold: null,
      ratios: [{ alias: "win_rate", numerator: "won", denominator: "closed", multiplier: 100, decimals: 1 }],
    };
    const out = buildWizardConfig(initial, {
      baseObject: "deals",
      joins: [],
      fields: [],
      filters: initial.filters,
      groupBy: initial.groupBy,
      aggregations: aggregationsFromConfig(initial),
      schedule: null,
      sqlMode: false,
      rawSql: "",
    });
    expect(out.ratios).toEqual(initial.ratios);
    expect(out.aggregations[0].filter).toEqual(initial.aggregations[0].filter);
  });
});
