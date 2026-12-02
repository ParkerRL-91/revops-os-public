import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUnsafe = vi.fn();
vi.mock("@/lib/db", () => ({
  client: { unsafe: mockUnsafe },
}));

const { computeQuarterlyAccuracy } = await import("./accuracy");

beforeEach(() => {
  mockUnsafe.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-30T00:00:00Z"));
});

describe("computeQuarterlyAccuracy — forecast_outputs fallback", () => {
  it("compares TCV actuals against bookings_total (not revenue_total) for a multi-year deal", async () => {
    // 7 earlier quarters: no closed-won actuals → skipped immediately
    for (let i = 0; i < 7; i++) {
      mockUnsafe.mockResolvedValueOnce([{ total: "0" }]);
    }

    // Final quarter (2026-Q1): a single $360,000 TCV 3-year deal closed-won
    mockUnsafe.mockResolvedValueOnce([{ total: "360000" }]);
    // forecast_submissions: none available
    mockUnsafe.mockResolvedValueOnce([]);
    // forecast_weekly_snapshots: none available
    mockUnsafe.mockResolvedValueOnce([]);
    // forecast_outputs fallback: bookings_total reflects the full TCV booked in the close month
    mockUnsafe.mockResolvedValueOnce([{ total: "360000" }]);

    const result = await computeQuarterlyAccuracy("org-1");

    expect(result.quarters).toHaveLength(1);
    const q = result.quarters[0];
    expect(q.actualAmount).toBe(360000);
    expect(q.forecastAmount).toBe(360000);
    expect(q.accuracy).toBe(100);

    const outputsCall = mockUnsafe.mock.calls.find(([sql]) =>
      sql.includes("FROM forecast_outputs")
    );
    expect(outputsCall![0]).toContain("bookings_total");
    expect(outputsCall![0]).not.toContain("revenue_total");
  });
});
