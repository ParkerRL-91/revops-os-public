import { describe, it, expect } from "vitest";
import { formatWidgetValue, sortChartData, applyMaxCategories } from "../number-format";

describe("formatWidgetValue", () => {
  it("formats as plain number", () => {
    const result = formatWidgetValue(1234567, { numberFormat: "number", thousandsSeparator: true });
    expect(result).toContain("1,234,567");
  });

  it("formats as currency with A$ prefix", () => {
    const result = formatWidgetValue(1234567, {
      numberFormat: "currency",
      currencySymbol: "A$",
      currencyPlacement: "prefix",
      thousandsSeparator: true,
      decimalPlaces: 0,
    });
    expect(result).toContain("A$");
    expect(result).toContain("1,234,567");
  });

  it("formats as currency with suffix placement", () => {
    const result = formatWidgetValue(1000, {
      numberFormat: "currency",
      currencySymbol: "€",
      currencyPlacement: "suffix",
      thousandsSeparator: false,
      decimalPlaces: 0,
    });
    expect(result).toContain("€");
    expect(result).toContain("1000");
  });

  it("formats as percentage", () => {
    const result = formatWidgetValue(23.4, { numberFormat: "percentage", decimalPlaces: 1 });
    expect(result).toBe("23.4%");
  });

  it("abbreviates millions", () => {
    const result = formatWidgetValue(1234567, { abbreviate: true, numberFormat: "number", decimalPlaces: 1 });
    expect(result).toContain("1.2M");
  });

  it("abbreviates billions", () => {
    const result = formatWidgetValue(2500000000, { abbreviate: true, numberFormat: "number", decimalPlaces: 1 });
    expect(result).toContain("2.5B");
  });

  it("abbreviates thousands", () => {
    const result = formatWidgetValue(1500, { abbreviate: true, numberFormat: "number", decimalPlaces: 1 });
    expect(result).toContain("1.5K");
  });

  it("does not abbreviate values below 1000", () => {
    const result = formatWidgetValue(999, { abbreviate: true, numberFormat: "number", decimalPlaces: 0 });
    expect(result).not.toContain("K");
    expect(result).not.toContain("M");
  });

  it("shows null as dash when nullDisplay is dash", () => {
    expect(formatWidgetValue(null, { nullDisplay: "dash" })).toBe("—");
  });

  it("shows null as 0 when nullDisplay is zero", () => {
    const result = formatWidgetValue(null, { nullDisplay: "zero", numberFormat: "number", decimalPlaces: 0 });
    expect(result).toBe("0");
  });

  it("shows null as blank (default)", () => {
    expect(formatWidgetValue(null, {})).toBe("");
  });

  it("shows null as custom text", () => {
    expect(formatWidgetValue(null, { nullDisplay: "custom", nullCustomText: "N/A" })).toBe("N/A");
  });

  it("applies prefix and suffix", () => {
    const result = formatWidgetValue(100, {
      numberFormat: "number",
      decimalPlaces: 0,
      prefix: "ARR: ",
      suffix: " /mo",
    });
    expect(result).toContain("ARR: ");
    expect(result).toContain("/mo");
    expect(result).toContain("100");
  });
});

describe("sortChartData", () => {
  const data = [
    { name: "Banana", value: 2 },
    { name: "Apple", value: 5 },
    { name: "Cherry", value: 1 },
  ];

  it("sorts by value desc", () => {
    const sorted = sortChartData(data, "value_desc");
    expect(sorted[0].name).toBe("Apple");
    expect(sorted[2].name).toBe("Cherry");
  });

  it("sorts by value asc", () => {
    const sorted = sortChartData(data, "value_asc");
    expect(sorted[0].name).toBe("Cherry");
    expect(sorted[2].name).toBe("Apple");
  });

  it("sorts by label asc", () => {
    const sorted = sortChartData(data, "label_asc");
    expect(sorted[0].name).toBe("Apple");
    expect(sorted[2].name).toBe("Cherry");
  });

  it("preserves natural order when sortOrder is natural", () => {
    const sorted = sortChartData(data, "natural");
    expect(sorted[0].name).toBe("Banana");
  });
});

describe("applyMaxCategories", () => {
  it("passes through data when below limit", () => {
    const data = [{ name: "A", value: 1 }, { name: "B", value: 2 }];
    expect(applyMaxCategories(data, 5)).toHaveLength(2);
  });

  it("groups excess into Other", () => {
    const data = Array.from({ length: 10 }, (_, i) => ({ name: `Item${i}`, value: i + 1 }));
    const result = applyMaxCategories(data, 5);
    expect(result).toHaveLength(5);
    const other = result.find((d) => d.name.startsWith("Other"));
    expect(other).toBeDefined();
    expect(other!.value).toBeGreaterThan(0);
  });
});
