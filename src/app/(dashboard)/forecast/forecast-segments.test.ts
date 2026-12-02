import { describe, it, expect } from "vitest";

/**
 * Tests for forecast segment filtering logic.
 *
 * The forecast page filters outputs by segmentKey. When a segment has no data,
 * it should fall back to _total to avoid showing empty cards.
 */

interface ForecastOutput {
  periodMonth: string;
  segmentKey: string;
  revenueTotal: number;
  arrTotal: number;
  bookingsTotal: number;
  totalCustomers: number;
}

function filterOutputsBySegment(
  outputs: ForecastOutput[],
  activeSegment: string
): ForecastOutput[] {
  const directMatch = outputs.filter((o) => o.segmentKey === activeSegment);
  // Fall back to _total if segment has no data
  return directMatch.length > 0
    ? directMatch
    : outputs.filter((o) => o.segmentKey === "_total");
}

function getAvailableSegmentKeys(outputs: ForecastOutput[]): Set<string> {
  return new Set(outputs.map((o) => o.segmentKey));
}

describe("Forecast segment filtering", () => {
  const sampleOutputs: ForecastOutput[] = [
    { periodMonth: "2026-01", segmentKey: "_total", revenueTotal: 100000, arrTotal: 80000, bookingsTotal: 60000, totalCustomers: 50 },
    { periodMonth: "2026-02", segmentKey: "_total", revenueTotal: 110000, arrTotal: 85000, bookingsTotal: 65000, totalCustomers: 52 },
    { periodMonth: "2026-01", segmentKey: "enterprise", revenueTotal: 70000, arrTotal: 55000, bookingsTotal: 40000, totalCustomers: 10 },
    { periodMonth: "2026-02", segmentKey: "enterprise", revenueTotal: 75000, arrTotal: 60000, bookingsTotal: 45000, totalCustomers: 11 },
    { periodMonth: "2026-01", segmentKey: "smb", revenueTotal: 30000, arrTotal: 25000, bookingsTotal: 20000, totalCustomers: 40 },
    { periodMonth: "2026-02", segmentKey: "smb", revenueTotal: 35000, arrTotal: 25000, bookingsTotal: 20000, totalCustomers: 41 },
  ];

  it("should return _total when All Markets selected", () => {
    const rows = filterOutputsBySegment(sampleOutputs, "_total");
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.segmentKey === "_total")).toBe(true);
  });

  it("should return segment data when a specific segment is selected", () => {
    const rows = filterOutputsBySegment(sampleOutputs, "enterprise");
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.segmentKey === "enterprise")).toBe(true);
    expect(rows[0].revenueTotal).toBe(70000);
  });

  it("should fall back to _total when segment has no data", () => {
    const rows = filterOutputsBySegment(sampleOutputs, "apac_market");
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.segmentKey === "_total")).toBe(true);
  });

  it("should detect available segment keys", () => {
    const keys = getAvailableSegmentKeys(sampleOutputs);
    expect(keys.has("_total")).toBe(true);
    expect(keys.has("enterprise")).toBe(true);
    expect(keys.has("smb")).toBe(true);
    expect(keys.has("nonexistent")).toBe(false);
  });

  it("should handle empty outputs", () => {
    const rows = filterOutputsBySegment([], "enterprise");
    expect(rows).toHaveLength(0);
  });

  it("should compute KPIs correctly from segment data", () => {
    const rows = filterOutputsBySegment(sampleOutputs, "enterprise");
    const currentYear = "2026";
    const yearRows = rows.filter((o) => o.periodMonth.startsWith(currentYear));

    const totalRevenue = yearRows.reduce((s, o) => s + o.revenueTotal, 0);
    const currentARR = yearRows[yearRows.length - 1]?.arrTotal || 0;
    const totalBookings = yearRows.reduce((s, o) => s + o.bookingsTotal, 0);
    const totalCustomers = yearRows[yearRows.length - 1]?.totalCustomers || 0;

    expect(totalRevenue).toBe(145000);
    expect(currentARR).toBe(60000);
    expect(totalBookings).toBe(85000);
    expect(totalCustomers).toBe(11);
  });
});
