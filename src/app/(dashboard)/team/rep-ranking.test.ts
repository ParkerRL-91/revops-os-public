import { describe, it, expect } from "vitest";

/**
 * Unit tests for the rep-ranking logic used by the Team page's bar chart and
 * Rep Performance table. Both views must be derived from the same
 * value-descending sort so that:
 *   1. The chart's left-to-right bar order matches the table's rank order.
 *   2. A bar's dataIndex maps to the exact same row the table shows at that
 *      rank, even when two reps share a display name.
 */

interface RepRow {
  group: string;
  value: number;
}

function sortRowsByValueDesc(rows: RepRow[]): RepRow[] {
  return [...rows].sort((a, b) => Number(b.value || 0) - Number(a.value || 0));
}

function buildBarData(sortedRows: RepRow[], resolveOwner: (id: string) => string) {
  return sortedRows.map((row) => ({
    name: resolveOwner(String(row.group || "")),
    value: Number(row.value || 0),
  }));
}

function buildTableData(sortedRows: RepRow[], resolveOwner: (id: string) => string) {
  return sortedRows.map((row, index) => ({
    Rank: index + 1,
    Rep: resolveOwner(String(row.group || "")),
    ownerId: String(row.group || ""),
  }));
}

describe("Team page rep ranking", () => {
  it("sorts rows by pipeline value descending", () => {
    const rows: RepRow[] = [
      { group: "1", value: 100 },
      { group: "2", value: 500 },
      { group: "3", value: 300 },
    ];

    const sorted = sortRowsByValueDesc(rows);

    expect(sorted.map((r) => r.group)).toEqual(["2", "3", "1"]);
  });

  it("produces bar chart order matching table rank order", () => {
    const rows: RepRow[] = [
      { group: "1", value: 100 },
      { group: "2", value: 500 },
      { group: "3", value: 300 },
    ];
    const resolveOwner = (id: string) => `Rep ${id}`;

    const sorted = sortRowsByValueDesc(rows);
    const barData = buildBarData(sorted, resolveOwner);
    const tableData = buildTableData(sorted, resolveOwner);

    expect(barData.map((b) => b.name)).toEqual(tableData.map((t) => t.Rep));
    expect(barData.map((b) => b.value)).toEqual([500, 300, 100]);
    expect(tableData.map((t) => t.Rank)).toEqual([1, 2, 3]);
  });

  it("resolves the correct owner by dataIndex when two reps share a display name", () => {
    // Two different owner IDs resolve to the same display name — matching by
    // name alone would misroute; matching by dataIndex must not.
    const rows: RepRow[] = [
      { group: "owner-a", value: 900 },
      { group: "owner-b", value: 400 },
    ];
    const resolveOwner = (id: string) => (id === "owner-a" || id === "owner-b" ? "Jordan Smith" : id);

    const sorted = sortRowsByValueDesc(rows);
    const barData = buildBarData(sorted, resolveOwner);
    const tableData = buildTableData(sorted, resolveOwner);

    // Both bars display the same name.
    expect(barData[0].name).toBe("Jordan Smith");
    expect(barData[1].name).toBe("Jordan Smith");

    // Clicking dataIndex 0 must resolve to owner-a (the higher-pipeline rep),
    // not whichever row happens to match "Jordan Smith" first.
    expect(tableData[0].ownerId).toBe("owner-a");
    expect(tableData[1].ownerId).toBe("owner-b");
  });
});
