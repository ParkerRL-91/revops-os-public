import { describe, it, expect } from "vitest";
import { buildAxisTooltipContent, buildItemTooltipContent } from "../tooltip-builder";

describe("buildAxisTooltipContent", () => {
  it("formats single series bar tooltip", () => {
    const result = buildAxisTooltipContent(
      [{ name: "Closed Won", value: 125000, seriesName: "Amount", color: "#6366f1", axisValue: "Closed Won" }],
      { numberFormat: "currency", currencySymbol: "A$", decimalPlaces: 0 }
    );
    expect(result).toContain("A$");
    expect(result).toContain("125,000");
  });

  it("formats line chart tooltip with month date label", () => {
    const result = buildAxisTooltipContent(
      [{ name: "2026-03-01", value: 50000, seriesName: "MRR", color: "#22c55e", axisValue: "2026-03-01" }],
      { numberFormat: "currency", currencySymbol: "$", decimalPlaces: 0 },
      "month"
    );
    expect(result).toContain("March 2026");
    expect(result).toContain("50,000");
  });

  it("includes series name for multi-series", () => {
    const result = buildAxisTooltipContent(
      [
        { name: "2026-01-01", value: 10000, seriesName: "New ARR", color: "#6366f1", axisValue: "2026-01-01" },
        { name: "2026-01-01", value: 5000, seriesName: "Churn ARR", color: "#f43f5e", axisValue: "2026-01-01" },
      ],
      { numberFormat: "number", decimalPlaces: 0 },
      "month"
    );
    expect(result).toContain("New ARR");
    expect(result).toContain("Churn ARR");
    expect(result).toContain("January 2026");
  });

  it("returns empty string for empty params", () => {
    expect(buildAxisTooltipContent([], {})).toBe("");
  });
});

describe("buildItemTooltipContent", () => {
  it("formats pie tooltip with percentage", () => {
    const result = buildItemTooltipContent(
      { name: "Closed Won", value: 45000, percent: 34.5 },
      { numberFormat: "currency", currencySymbol: "$", decimalPlaces: 0 }
    );
    expect(result).toContain("Closed Won");
    expect(result).toContain("34.5% of total");
    expect(result).toContain("45,000");
  });

  it("formats pie tooltip without percentage when percent undefined", () => {
    const result = buildItemTooltipContent(
      { name: "Stage A", value: 10 },
      {}
    );
    expect(result).toContain("Stage A");
    expect(result).not.toContain("% of total");
  });

  it("formats scatter tooltip with x/y values", () => {
    const result = buildItemTooltipContent(
      { name: "ACME Corp", value: [5000, 30] as unknown as number },
      { numberFormat: "number", decimalPlaces: 0 }
    );
    expect(result).toContain("ACME Corp");
    expect(result).toContain("X:");
    expect(result).toContain("Y:");
  });
});
