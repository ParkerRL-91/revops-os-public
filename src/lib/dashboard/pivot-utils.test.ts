import { describe, it, expect } from "vitest";
import { buildPivotCsv } from "./pivot-utils";

describe("buildPivotCsv", () => {
  const rows = [
    { stage: "Prospecting", owner: "Alice", amount: 100 },
    { stage: "Prospecting", owner: "Bob", amount: 200 },
    { stage: "Closed Won", owner: "Alice", amount: 300 },
    { stage: "Closed Won", owner: "Bob", amount: 400 },
  ];

  it("pivots rows by a single row dimension and value with sum aggregator", () => {
    const csv = buildPivotCsv(rows, {
      rows: ["stage"],
      cols: [],
      vals: ["amount"],
      aggregatorName: "Sum",
    });
    const lines = csv.split("\n");
    expect(lines[0]).toBe("stage,Total");
    expect(lines).toContain("Prospecting,300");
    expect(lines).toContain("Closed Won,700");
    // Grand total row
    expect(lines[lines.length - 1]).toBe("Total,1000");
  });

  it("pivots rows by row + column dimensions with sum aggregator", () => {
    const csv = buildPivotCsv(rows, {
      rows: ["stage"],
      cols: ["owner"],
      vals: ["amount"],
      aggregatorName: "Sum",
    });
    const lines = csv.split("\n");
    // Header: stage,Alice,Bob,Total
    expect(lines[0]).toBe("stage,Alice,Bob,Total");
    expect(lines).toContain("Prospecting,100,200,300");
    expect(lines).toContain("Closed Won,300,400,700");
    expect(lines[lines.length - 1]).toBe("Total,400,600,1000");
  });

  it("supports the Count aggregator with no value field", () => {
    const csv = buildPivotCsv(rows, {
      rows: ["stage"],
      cols: [],
      vals: [],
      aggregatorName: "Count",
    });
    const lines = csv.split("\n");
    expect(lines[0]).toBe("stage,Total");
    expect(lines).toContain("Prospecting,2");
    expect(lines).toContain("Closed Won,2");
    expect(lines[lines.length - 1]).toBe("Total,4");
  });

  it("supports the Average aggregator", () => {
    const csv = buildPivotCsv(rows, {
      rows: ["stage"],
      cols: [],
      vals: ["amount"],
      aggregatorName: "Average",
    });
    const lines = csv.split("\n");
    expect(lines).toContain("Prospecting,150");
    expect(lines).toContain("Closed Won,350");
  });

  it("returns just a header + Total row when there are no rows or cols configured", () => {
    const csv = buildPivotCsv(rows, {
      rows: [],
      cols: [],
      vals: ["amount"],
      aggregatorName: "Sum",
    });
    const lines = csv.split("\n");
    expect(lines[0]).toBe("Total");
    expect(lines[1]).toBe("1000");
  });

  it("quotes cell values containing commas", () => {
    const dataWithCommas = [{ stage: "Foo, Bar", amount: 5 }];
    const csv = buildPivotCsv(dataWithCommas, {
      rows: ["stage"],
      cols: [],
      vals: ["amount"],
      aggregatorName: "Sum",
    });
    expect(csv).toContain('"Foo, Bar",5');
  });

  it("returns an empty-but-headered CSV when given no data rows", () => {
    const csv = buildPivotCsv([], {
      rows: ["stage"],
      cols: [],
      vals: ["amount"],
      aggregatorName: "Sum",
    });
    const lines = csv.split("\n");
    expect(lines[0]).toBe("stage,Total");
    expect(lines[lines.length - 1]).toBe("Total,0");
  });
});
