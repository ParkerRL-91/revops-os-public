import { describe, it, expect } from "vitest";
import {
  calcWinRate,
  calcRoi,
  calcAvgDealSize,
  calcTimeToClose,
  formatWinRate,
  formatRoi,
  formatAvgDealSize,
  formatDaysToClose,
} from "./calculations";

// ---------------------------------------------------------------------------
// calcWinRate
// ---------------------------------------------------------------------------

describe("calcWinRate", () => {
  it("returns null when no closed deals (zero denominator)", () => {
    expect(calcWinRate(0, 0)).toBeNull();
  });

  it("returns 0 when won=0 but there are losses", () => {
    expect(calcWinRate(0, 5)).toBe(0);
  });

  it("returns 100 when all closed deals are won", () => {
    expect(calcWinRate(10, 0)).toBe(100);
  });

  it("calculates 50% win rate correctly", () => {
    expect(calcWinRate(5, 5)).toBe(50);
  });

  it("rounds to 1 decimal place", () => {
    // 1/3 ≈ 33.3%
    expect(calcWinRate(1, 2)).toBe(33.3);
  });

  it("rounds correctly for non-trivial fractions", () => {
    // 7/12 ≈ 58.3%
    expect(calcWinRate(7, 5)).toBe(58.3);
  });

  it("ignores negative inputs gracefully — treats as zero", () => {
    // Defensive: negative counts are nonsensical, result is null
    expect(calcWinRate(-1, -1)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// calcRoi
// ---------------------------------------------------------------------------

describe("calcRoi", () => {
  it("returns null when spend is 0", () => {
    expect(calcRoi(10000, 0)).toBeNull();
  });

  it("returns null when spend is null", () => {
    expect(calcRoi(10000, null)).toBeNull();
  });

  it("returns null when spend is undefined", () => {
    expect(calcRoi(10000, undefined)).toBeNull();
  });

  it("returns null when spend is negative", () => {
    expect(calcRoi(10000, -500)).toBeNull();
  });

  it("calculates positive ROI", () => {
    // wonAcv = 15000, spend = 5000 → (15000-5000)/5000 * 100 = 200%
    expect(calcRoi(15000, 5000)).toBe(200);
  });

  it("calculates negative ROI when wonAcv < spend", () => {
    // wonAcv = 1000, spend = 5000 → (1000-5000)/5000 * 100 = -80%
    expect(calcRoi(1000, 5000)).toBe(-80);
  });

  it("returns 0 when wonAcv equals spend (break even)", () => {
    expect(calcRoi(5000, 5000)).toBe(0);
  });

  it("returns null when wonAcv is 0 and spend is 0", () => {
    expect(calcRoi(0, 0)).toBeNull();
  });

  it("rounds to 1 decimal place", () => {
    // wonAcv=10000, spend=3000 → (7000/3000)*100 = 233.333...% → 233.3%
    expect(calcRoi(10000, 3000)).toBe(233.3);
  });
});

// ---------------------------------------------------------------------------
// calcAvgDealSize
// ---------------------------------------------------------------------------

describe("calcAvgDealSize", () => {
  it("returns null when dealCount is 0", () => {
    expect(calcAvgDealSize(100000, 0)).toBeNull();
  });

  it("calculates simple average", () => {
    expect(calcAvgDealSize(30000, 3)).toBe(10000);
  });

  it("rounds to nearest dollar", () => {
    // 10000 / 3 ≈ 3333.33 → rounds to 3333
    expect(calcAvgDealSize(10000, 3)).toBe(3333);
  });

  it("returns 0 when totalAcv is 0 but dealCount > 0", () => {
    expect(calcAvgDealSize(0, 5)).toBe(0);
  });

  it("handles large numbers correctly", () => {
    expect(calcAvgDealSize(1_000_000, 4)).toBe(250000);
  });
});

// ---------------------------------------------------------------------------
// calcTimeToClose
// ---------------------------------------------------------------------------

describe("calcTimeToClose", () => {
  it("returns null when createDate is null", () => {
    expect(calcTimeToClose(null, "2026-03-15T00:00:00.000Z")).toBeNull();
  });

  it("returns null when closeDate is null", () => {
    expect(calcTimeToClose("2026-01-01T00:00:00.000Z", null)).toBeNull();
  });

  it("returns null when both dates are null", () => {
    expect(calcTimeToClose(null, null)).toBeNull();
  });

  it("returns null for invalid date strings", () => {
    expect(calcTimeToClose("not-a-date", "2026-03-15T00:00:00.000Z")).toBeNull();
  });

  it("returns null when closeDate is before createDate", () => {
    expect(
      calcTimeToClose("2026-03-15T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
    ).toBeNull();
  });

  it("returns 0 for same-day close", () => {
    expect(
      calcTimeToClose("2026-03-15T00:00:00.000Z", "2026-03-15T00:00:00.000Z")
    ).toBe(0);
  });

  it("returns 1 for next-day close", () => {
    expect(
      calcTimeToClose("2026-03-15T00:00:00.000Z", "2026-03-16T00:00:00.000Z")
    ).toBe(1);
  });

  it("calculates a 90-day sales cycle correctly", () => {
    expect(
      calcTimeToClose("2026-01-01T00:00:00.000Z", "2026-04-01T00:00:00.000Z")
    ).toBe(90);
  });

  it("calculates a 365-day cycle (1 year)", () => {
    expect(
      calcTimeToClose("2025-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
    ).toBe(365);
  });

  it("handles ISO dates without time component", () => {
    expect(calcTimeToClose("2026-01-01", "2026-01-31")).toBe(30);
  });
});

// ---------------------------------------------------------------------------
// Formatters
// ---------------------------------------------------------------------------

describe("formatWinRate", () => {
  it("formats null as dash", () => {
    expect(formatWinRate(null)).toBe("—");
  });

  it("formats 0 as 0%", () => {
    expect(formatWinRate(0)).toBe("0%");
  });

  it("formats 42.3 as 42.3%", () => {
    expect(formatWinRate(42.3)).toBe("42.3%");
  });

  it("formats 100 as 100%", () => {
    expect(formatWinRate(100)).toBe("100%");
  });
});

describe("formatRoi", () => {
  it("formats null as dash", () => {
    expect(formatRoi(null)).toBe("—");
  });

  it("formats positive ROI with plus sign", () => {
    expect(formatRoi(250.5)).toBe("+250.5%");
  });

  it("formats negative ROI without extra sign", () => {
    expect(formatRoi(-30)).toBe("-30%");
  });

  it("formats zero as +0%", () => {
    expect(formatRoi(0)).toBe("+0%");
  });
});

describe("formatAvgDealSize", () => {
  it("formats null as dash", () => {
    expect(formatAvgDealSize(null)).toBe("—");
  });

  it("formats a dollar amount without cents", () => {
    const result = formatAvgDealSize(10000);
    expect(result).toContain("10,000");
  });
});

describe("formatDaysToClose", () => {
  it("formats null as dash", () => {
    expect(formatDaysToClose(null)).toBe("—");
  });

  it("formats 0 as 0d", () => {
    expect(formatDaysToClose(0)).toBe("0d");
  });

  it("formats 45 as 45d", () => {
    expect(formatDaysToClose(45)).toBe("45d");
  });
});
