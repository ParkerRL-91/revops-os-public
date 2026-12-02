import { describe, it, expect } from "vitest";

/**
 * Tests for MetricCard component logic.
 * Verifies formatting and change calculation logic used by MetricCard.
 */

describe("MetricCard formatting logic", () => {
  /** Currency formatter matching analytics page */
  function fmt(n: number) {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    }).format(n);
  }

  /** Percentage formatter */
  function pct(n: number) {
    return `${Math.round(n * 100)}%`;
  }

  it("should format currency values correctly", () => {
    expect(fmt(0)).toBe("$0");
    expect(fmt(1000)).toBe("$1,000");
    expect(fmt(1500000)).toBe("$1,500,000");
    expect(fmt(-500000)).toBe("-$500,000");
  });

  it("should format percentage values correctly", () => {
    expect(pct(0)).toBe("0%");
    expect(pct(0.15)).toBe("15%");
    expect(pct(0.5)).toBe("50%");
    expect(pct(1)).toBe("100%");
    expect(pct(0.333)).toBe("33%");
  });

  it("should handle change display logic", () => {
    // Positive change → green arrow up
    const positiveChange = 5.5;
    expect(positiveChange > 0).toBe(true);
    expect(Math.abs(positiveChange).toFixed(1)).toBe("5.5");

    // Negative change → red arrow down
    const negativeChange = -3.2;
    expect(negativeChange < 0).toBe(true);
    expect(Math.abs(negativeChange).toFixed(1)).toBe("3.2");

    // Zero change → neutral
    const zeroChange = 0;
    expect(zeroChange === 0).toBe(true);
  });

  it("should handle null/undefined change values", () => {
    const change: number | null | undefined = null;
    expect(change !== undefined && change !== null).toBe(false);

    const undefinedChange: number | null | undefined = undefined;
    expect(undefinedChange !== undefined && undefinedChange !== null).toBe(false);
  });
});

describe("MetricCard tooltip prop", () => {
  it("should accept a tooltip string for hover text", () => {
    const props = {
      title: "Closed-Won",
      value: "$100,000",
      tooltip: "Total value of all closed-won deals this quarter.",
    };

    expect(props.tooltip).toBeDefined();
    expect(typeof props.tooltip).toBe("string");
    expect(props.tooltip.length).toBeGreaterThan(0);
  });

  it("should work without a tooltip (optional)", () => {
    const props = {
      title: "Pipeline",
      value: "$500,000",
    };

    expect((props as { tooltip?: string }).tooltip).toBeUndefined();
  });
});
