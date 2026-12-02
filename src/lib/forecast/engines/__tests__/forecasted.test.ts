import { describe, it, expect } from "vitest";
import { computeForecastedRevenue } from "../forecasted";
import { FLAT_SEASONALITY_WEIGHTS } from "../../drivers";
import type { ScenarioAssumptions, PerformanceTarget, StaffingPlan } from "../../types";

// ─── Spec worked example setup ──────────────────────────────────────────────
// Source:
//   - 2 AEs hired Jan 2026 (delta entry — persists forever)
//   - AE target: 0.5 deals/month in US
//   - Win rate (US): 30%
//   - Time to close (adjusted): 6 months
//   - avgARR: $120,000 (US)
//   - avgServiceRevenue: $15,000 (US)
//
// Expected month-by-month (US segment):
//   Jan 26: effectiveHC=0 (ramp), pipeline=0 → no closings → ARR=0, MRR=0
//   Feb 26: effectiveHC=1.0 (50%), pipeline=0.5 → closes Aug 26
//   Mar-Jul 26: effectiveHC=2.0 (100%), pipeline=1.0/mo → closes Sep-Jan
//   Aug 26: Feb pipeline closes → 0.5×30%=0.15 won → ARR=$18K, MRR=$1,500
//   Sep 26: Mar pipeline closes → 1.0×30%=0.30 won → ARR=$54K, MRR=$4,500
//   Oct 26: 0.30 won → ARR=$90K, MRR=$7,500

const baseAssumptions: ScenarioAssumptions[] = [
  {
    segmentKey: "us",
    winRate: 0.3,
    avgDealSize: 120000,
    avgARR: 120000,
    avgServiceRevenue: 15000,
    timeToClose: 6,
    timeToCloseAdjusted: 6,
    nrr: 1.0,
  },
];

const baseTargets: PerformanceTarget[] = [
  { roleKey: "account_executive", segmentKey: "us", dealsPerMonth: 0.5, customersManaged: null },
];

// Delta-based: 2 AEs hired Jan 2026. No further entries — they persist forever.
const baseStaffing: StaffingPlan[] = [
  { roleKey: "account_executive", segmentKey: "_all", headcountByMonth: { "2026-01": 2 } },
];

describe("computeForecastedRevenue — time-to-close delay", () => {
  it("produces zero revenue during the entire TTC window", () => {
    const result = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2026-07");
    const usMap = result.get("us")!;

    // Pipeline from Jan 2026 closes in Jul 2026 (idx 6). Pipeline from Feb closes Aug.
    // So Jan through Jul inclusive: zero closings, zero ARR, zero revenue.
    const zeroMonths = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07"];
    for (const month of zeroMonths) {
      const out = usMap.get(month);
      expect(out?.arrForecasted ?? 0, `${month} ARR should be 0`).toBe(0);
      expect(out?.revenueSoftware ?? 0, `${month} MRR should be 0`).toBe(0);
      expect(out?.revenueForecasted ?? 0, `${month} revenue should be 0`).toBe(0);
    }
  });

  it("first revenue appears in Aug 2026 when Feb pipeline closes", () => {
    const result = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2026-12");
    const usMap = result.get("us")!;

    // Jan–Jul: zero ARR
    for (const month of ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07"]) {
      expect(usMap.get(month)?.arrForecasted ?? 0, `${month} should have 0 ARR`).toBe(0);
    }

    // Aug 2026: Feb pipeline (0.5 deals) × 30% = 0.15 won × $120K = $18K ARR
    expect(usMap.get("2026-08")?.arrForecasted).toBeCloseTo(18000, 0);
    expect(usMap.get("2026-08")?.revenueSoftware).toBeCloseTo(1500, 0); // 18000/12

    // Sep 2026: Mar pipeline (1.0 deals) × 30% = 0.30 won × $120K = $36K → cumulative $54K
    expect(usMap.get("2026-09")?.arrForecasted).toBeCloseTo(54000, 0);
    expect(usMap.get("2026-09")?.revenueSoftware).toBeCloseTo(4500, 0); // 54000/12

    // Oct 2026: 0.30 won → $36K more → cumulative $90K
    expect(usMap.get("2026-10")?.arrForecasted).toBeCloseTo(90000, 0);
    expect(usMap.get("2026-10")?.revenueSoftware).toBeCloseTo(7500, 0); // 90000/12
  });
});

describe("computeForecastedRevenue — ARR accumulation", () => {
  it("ARR grows as a step function (never flat, never resets)", () => {
    const result = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2026-12");
    const usMap = result.get("us")!;

    const aug = usMap.get("2026-08")?.arrForecasted ?? 0;
    const sep = usMap.get("2026-09")?.arrForecasted ?? 0;
    const oct = usMap.get("2026-10")?.arrForecasted ?? 0;
    const nov = usMap.get("2026-11")?.arrForecasted ?? 0;
    const dec = usMap.get("2026-12")?.arrForecasted ?? 0;

    // Each month more deals close → balance grows strictly
    expect(sep).toBeGreaterThan(aug);
    expect(oct).toBeGreaterThan(sep);
    expect(nov).toBeGreaterThan(oct);
    expect(dec).toBeGreaterThan(nov);
  });

  it("monthly software revenue equals arrBalance / 12 in every month", () => {
    const result = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2026-12");
    const usMap = result.get("us")!;

    for (const month of ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]) {
      const out = usMap.get(month)!;
      const expectedMRR = (out.arrForecasted ?? 0) / 12;
      expect(out.revenueSoftware).toBeCloseTo(expectedMRR, 1);
    }
  });
});

describe("computeForecastedRevenue — delta headcount semantics", () => {
  it("one delta entry in Jan drives headcount for all subsequent months without re-entering", () => {
    // Use TTC=0 and win rate=1.0 so we can observe headcount effect directly
    const immAssumptions: ScenarioAssumptions[] = [
      {
        segmentKey: "us",
        winRate: 1.0,
        avgDealSize: 12000,
        avgARR: 12000,
        avgServiceRevenue: 0,
        timeToClose: 0,
        timeToCloseAdjusted: 0,
        nrr: 1.0,
      },
    ];
    const immTargets: PerformanceTarget[] = [
      { roleKey: "account_executive", segmentKey: "us", dealsPerMonth: 1, customersManaged: null },
    ];
    // Single delta entry: 2 AEs hired Jan 2026
    const immStaffing: StaffingPlan[] = [
      { roleKey: "account_executive", segmentKey: "_all", headcountByMonth: { "2026-01": 2 } },
    ];

    const result = computeForecastedRevenue(immAssumptions, immTargets, immStaffing, "2026-01", "2026-06");
    const usMap = result.get("us")!;

    // Jan (hire month): ramp=0% → effectiveHC=0 → pipeline=0 → ARR=0
    expect(usMap.get("2026-01")?.arrForecasted).toBe(0);

    // Feb (month+1): ramp=50% → effectiveHC=1.0 → pipeline=1.0 → dealsWon=1.0 → ARR=12K
    expect(usMap.get("2026-02")?.arrForecasted).toBeCloseTo(12000, 0);

    // Mar (month+2): ramp=100% → effectiveHC=2.0 → pipeline=2.0 → dealsWon=2.0 → ARR=36K
    expect(usMap.get("2026-03")?.arrForecasted).toBeCloseTo(36000, 0);

    // Apr–Jun: still 2 AEs (no new delta), fully ramped → +24K/month each
    expect(usMap.get("2026-04")?.arrForecasted).toBeCloseTo(60000, 0);
    expect(usMap.get("2026-05")?.arrForecasted).toBeCloseTo(84000, 0);
    expect(usMap.get("2026-06")?.arrForecasted).toBeCloseTo(108000, 0);
  });

  it("termination delta reduces headcount immediately", () => {
    const immAssumptions: ScenarioAssumptions[] = [
      {
        segmentKey: "us",
        winRate: 1.0,
        avgDealSize: 12000,
        avgARR: 12000,
        avgServiceRevenue: 0,
        timeToClose: 0,
        timeToCloseAdjusted: 0,
        nrr: 1.0,
      },
    ];
    const immTargets: PerformanceTarget[] = [
      { roleKey: "account_executive", segmentKey: "us", dealsPerMonth: 1, customersManaged: null },
    ];
    // Hire 2 in Jan, terminate 1 in Apr
    const immStaffing: StaffingPlan[] = [
      {
        roleKey: "account_executive",
        segmentKey: "_all",
        headcountByMonth: { "2026-01": 2, "2026-04": -1 },
      },
    ];

    const result = computeForecastedRevenue(immAssumptions, immTargets, immStaffing, "2026-01", "2026-06");
    const usMap = result.get("us")!;

    // Mar: 2 AEs fully ramped → 2 deals → +24K
    const marARR = usMap.get("2026-03")?.arrForecasted ?? 0;
    expect(marARR).toBeCloseTo(36000, 0); // 0 + 12K + 24K

    // Apr: termination reduces to 1 AE → 1 deal (effective HC after termination)
    // effectiveHC(Apr): preWindow=0; in-window: Jan+2 (elapsed=3,ramp=1.0) → +2, Apr-1 (delta<0) → -1 = 1
    const aprDeals = 1; // 1 AE × 1 deal/month
    const aprIncrement = aprDeals * 12000; // = 12000
    expect(usMap.get("2026-04")?.arrForecasted).toBeCloseTo(marARR + aprIncrement, 0);
  });

  it("pre-window hires are treated as fully ramped on day 1 of the forecast", () => {
    const immAssumptions: ScenarioAssumptions[] = [
      {
        segmentKey: "us",
        winRate: 1.0,
        avgDealSize: 12000,
        avgARR: 12000,
        avgServiceRevenue: 0,
        timeToClose: 0,
        timeToCloseAdjusted: 0,
        nrr: 1.0,
      },
    ];
    const immTargets: PerformanceTarget[] = [
      { roleKey: "account_executive", segmentKey: "us", dealsPerMonth: 1, customersManaged: null },
    ];
    // Hire happened in Nov 2025 — before the forecast window starts Jan 2026
    const immStaffing: StaffingPlan[] = [
      { roleKey: "account_executive", segmentKey: "_all", headcountByMonth: { "2025-11": 2 } },
    ];

    const result = computeForecastedRevenue(immAssumptions, immTargets, immStaffing, "2026-01", "2026-03");
    const usMap = result.get("us")!;

    // Jan 2026: pre-window hire → fully ramped → effectiveHC=2 → 2 deals → ARR=24K
    expect(usMap.get("2026-01")?.arrForecasted).toBeCloseTo(24000, 0);
    // Feb, Mar: same → ARR grows by 24K each
    expect(usMap.get("2026-02")?.arrForecasted).toBeCloseTo(48000, 0);
    expect(usMap.get("2026-03")?.arrForecasted).toBeCloseTo(72000, 0);
  });
});

describe("computeForecastedRevenue — edge cases", () => {
  it("returns zero revenue with empty staffing plans", () => {
    const result = computeForecastedRevenue(baseAssumptions, baseTargets, [], "2026-01", "2026-06");
    const usMap = result.get("us")!;

    for (const [, out] of usMap) {
      expect(out.revenueForecasted).toBe(0);
      expect(out.arrForecasted).toBe(0);
    }
  });

  it("returns zero with zero headcount delta", () => {
    const staffing: StaffingPlan[] = [
      { roleKey: "account_executive", segmentKey: "_all", headcountByMonth: { "2026-01": 0 } },
    ];

    const result = computeForecastedRevenue(baseAssumptions, baseTargets, staffing, "2026-01", "2026-01");
    const jan = result.get("us")?.get("2026-01");
    expect(jan?.revenueForecasted).toBe(0);
    expect(jan?.arrForecasted).toBe(0);
  });

  it("handles multiple segments independently from shared headcount", () => {
    const multiAssumptions: ScenarioAssumptions[] = [
      {
        segmentKey: "us",
        winRate: 0.3,
        avgDealSize: 120000,
        avgARR: 120000,
        avgServiceRevenue: 0,
        timeToClose: 0,
        timeToCloseAdjusted: 0,
        nrr: 1.0,
      },
      {
        segmentKey: "row",
        winRate: 0.25,
        avgDealSize: 80000,
        avgARR: 80000,
        avgServiceRevenue: 0,
        timeToClose: 0,
        timeToCloseAdjusted: 0,
        nrr: 1.0,
      },
    ];
    const multiTargets: PerformanceTarget[] = [
      { roleKey: "account_executive", segmentKey: "us", dealsPerMonth: 0.5, customersManaged: null },
      { roleKey: "account_executive", segmentKey: "row", dealsPerMonth: 0.25, customersManaged: null },
    ];
    // Single headcount pool — 4 AEs shared across both markets
    const multiStaffing: StaffingPlan[] = [
      { roleKey: "account_executive", segmentKey: "_all", headcountByMonth: { "2026-01": 4 } },
    ];

    // Use 3-month window; by Mar AEs are fully ramped (2 months after hire)
    const result = computeForecastedRevenue(multiAssumptions, multiTargets, multiStaffing, "2026-01", "2026-04");

    expect(result.has("us")).toBe(true);
    expect(result.has("row")).toBe(true);

    // Mar 2026 (fully ramped):
    //   US: 4 AEs × 0.5 = 2 pipeline × 30% = 0.60 won × $120K = $72K new ARR
    //   ROW: 4 AEs × 0.25 = 1 pipeline × 25% = 0.25 won × $80K = $20K new ARR
    //   (Plus Feb partial-ramp contributions accumulated)
    // US ARR should substantially exceed ROW ARR
    const usARR = result.get("us")?.get("2026-03")?.arrForecasted ?? 0;
    const rowARR = result.get("row")?.get("2026-03")?.arrForecasted ?? 0;
    expect(usARR).toBeGreaterThan(rowARR);
    expect(usARR).toBeGreaterThan(0);
    expect(rowARR).toBeGreaterThan(0);
  });

  it("bookings are recognized in the closing month only", () => {
    const result = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2026-12");
    const usMap = result.get("us")!;

    // Months before first close: bookings = 0
    for (const month of ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07"]) {
      expect(usMap.get(month)?.bookingsSoftware ?? 0).toBe(0);
    }

    // Aug 2026: 0.15 won × $120K = $18K bookings
    expect(usMap.get("2026-08")?.bookingsSoftware).toBeCloseTo(18000, 0);

    // Sep-Dec: 0.30 won × $120K = $36K bookings each month
    for (const month of ["2026-09", "2026-10", "2026-11", "2026-12"]) {
      expect(usMap.get(month)?.bookingsSoftware).toBeCloseTo(36000, 0);
    }
  });

  it("attributes bookings to the Forecasted layer only", () => {
    const result = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2026-12");
    const usMap = result.get("us")!;

    // Aug 2026: software $18K + services (0.15 won × $15K = $2,250) = $20,250,
    // all attributed to the Forecasted layer
    const aug = usMap.get("2026-08")!;
    expect(aug.bookingsForecasted).toBeCloseTo(20250, 0);
    expect(aug.bookingsForecasted).toBe(aug.bookingsTotal);
    // The other layers are never written by this engine
    expect(aug.bookingsContracted).toBeUndefined();
    expect(aug.bookingsPipeline).toBeUndefined();
  });
});

// ─── planning horizon cutoff regression ────────────────────────────
// Scenario: a hypothetical staffing plan (3 US AEs, 2 ROW AEs, 2 US SDRs,
// staffed starting month 1 with no further entries — the common "hire and
// they stay" case) computed over the orchestrator's real ~72-month default
// window (startMonth = Jan of currentYear-1, endMonth = Nov of currentYear+4).
//
// The `now` anchor is fixed to 2026-07-01 so this test is deterministic
// regardless of wall-clock date. With that anchor, the Staffing UI's 24-month
// input window (generateMonthColumns(new Date().getFullYear(), 24), i.e.
// 2026-01 .. 2027-12) is the true planning horizon: the engine must not
// originate brand-new pipeline cohorts from a plateaued headcount past
// 2027-12, even though the orchestrator's compute window runs through 2031.
//
// Before the fix, headcount held flat forever past the Staffing UI's 24-month
// window while pipeline generation (and therefore arrBalance) kept
// originating new cohorts every month indefinitely — with no cap tied to
// what the user can actually configure. After the fix, new pipeline
// generation freezes at the planning horizon; arrBalance still recognizes
// revenue from deals already in flight, but stops compounding new cohorts.
describe("computeForecastedRevenue — planning horizon cutoff", () => {
  const FIXED_NOW = new Date(2026, 6, 1); // 2026-07-01 → horizon = 2027-12

  const horizonAssumptions: ScenarioAssumptions[] = [
    {
      segmentKey: "us",
      winRate: 0.3,
      avgDealSize: 90000,
      avgARR: 90000,
      avgServiceRevenue: 0,
      timeToClose: 6,
      timeToCloseAdjusted: 6,
      nrr: 1.0,
    },
    {
      segmentKey: "row",
      winRate: 0.3,
      avgDealSize: 90000,
      avgARR: 90000,
      avgServiceRevenue: 0,
      timeToClose: 6,
      timeToCloseAdjusted: 6,
      nrr: 1.0,
    },
  ];

  const horizonTargets: PerformanceTarget[] = [
    { roleKey: "account_executive_us", segmentKey: "us", dealsPerMonth: 0.5, customersManaged: null },
    { roleKey: "account_executive_row", segmentKey: "row", dealsPerMonth: 0.5, customersManaged: null },
    { roleKey: "sdr_us", segmentKey: "us", dealsPerMonth: 0.2, customersManaged: null },
  ];

  // 3 US AEs + 2 ROW AEs + 2 US SDRs, all hired once in month 1 with no
  // further entries — never re-entered.
  const horizonStaffing: StaffingPlan[] = [
    { roleKey: "account_executive_us", segmentKey: "_all", headcountByMonth: { "2026-01": 3 } },
    { roleKey: "account_executive_row", segmentKey: "_all", headcountByMonth: { "2026-01": 2 } },
    { roleKey: "sdr_us", segmentKey: "_all", headcountByMonth: { "2026-01": 2 } },
  ];

  it("keeps Forecasted ARR by year 3 within a sane order of magnitude of the staffed capacity, not compounding to $200M+", () => {
    // ~6-year window matching the orchestrator's real default (startMonth-1 .. +4y+11mo)
    const result = computeForecastedRevenue(
      horizonAssumptions,
      horizonTargets,
      horizonStaffing,
      "2026-01",
      "2031-12",
      FIXED_NOW
    );

    const totalArrByMonth = (month: string) =>
      (result.get("us")?.get(month)?.arrForecasted ?? 0) +
      (result.get("row")?.get(month)?.arrForecasted ?? 0);

    // Year 3 (2028) and beyond must stay in the low millions, nowhere near the
    // hundreds of millions an unbounded engine would compound to.
    for (const month of ["2028-12", "2029-12", "2030-12", "2031-12"]) {
      expect(totalArrByMonth(month)).toBeLessThan(5_000_000);
    }
  });

  it("freezes new pipeline (and therefore new ARR growth) once past the planning horizon, while still recognizing MRR from ARR already on the books", () => {
    const result = computeForecastedRevenue(
      horizonAssumptions,
      horizonTargets,
      horizonStaffing,
      "2026-01",
      "2031-12",
      FIXED_NOW
    );
    const usMap = result.get("us")!;

    // Pipeline entering after the horizon (2027-12) closes timeToCloseAdjusted (6)
    // months later, i.e. by 2028-06. After that, ARR must be perfectly flat forever:
    // no new cohorts originate past the horizon.
    const arrAt = (m: string) => usMap.get(m)?.arrForecasted ?? 0;
    const plateauValue = arrAt("2028-06");

    for (const month of ["2028-07", "2029-06", "2030-06", "2031-12"]) {
      expect(arrAt(month)).toBeCloseTo(plateauValue, 0);
    }

    // Revenue (MRR) must still be recognized from the ARR balance every month:
    // freezing new pipeline must not zero out revenue from deals already won.
    expect(usMap.get("2031-12")?.revenueSoftware ?? 0).toBeGreaterThan(0);
    expect(usMap.get("2031-12")?.revenueSoftware).toBeCloseTo(plateauValue / 12, 0);
  });

  it("sanity check: pushing 'now' out so the horizon exceeds the whole compute window disables the freeze", () => {
    // Confirms the freeze is actually horizon-driven: with "now" set so the
    // resulting horizon falls after the entire compute window, ARR keeps
    // growing all the way through instead of plateauing.
    const noHorizonResult = computeForecastedRevenue(
      horizonAssumptions,
      horizonTargets,
      horizonStaffing,
      "2026-01",
      "2031-12",
      new Date(2031, 0, 1) // "now" = 2031 → horizon = 2032-12, i.e. past the whole compute window
    );
    const usMap = noHorizonResult.get("us")!;
    const arrAt = (m: string) => usMap.get(m)?.arrForecasted ?? 0;

    // With no effective horizon inside the window, ARR keeps growing all the way through.
    expect(arrAt("2031-12")).toBeGreaterThan(arrAt("2028-06"));
  });
});

// ─── Seasonality curve ─────────────────────────────────

describe("computeForecastedRevenue — seasonality curve backward-compat guard", () => {
  it("no-seasonality-arg call equals explicit-FLAT_SEASONALITY_WEIGHTS call", () => {
    const noArg = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2027-12");
    const explicit = computeForecastedRevenue(
      baseAssumptions,
      baseTargets,
      baseStaffing,
      "2026-01",
      "2027-12",
      new Date(),
      undefined,
      FLAT_SEASONALITY_WEIGHTS
    );
    expect(serializeMap(explicit)).toEqual(serializeMap(noArg));
  });

  it("flat weights reproduce today's arithmetic exactly for a non-trivial multi-month run", () => {
    const flat = computeForecastedRevenue(
      baseAssumptions,
      baseTargets,
      baseStaffing,
      "2026-01",
      "2027-12",
      new Date(),
      undefined,
      FLAT_SEASONALITY_WEIGHTS
    );
    const legacy = computeForecastedRevenue(baseAssumptions, baseTargets, baseStaffing, "2026-01", "2027-12");
    expect(serializeMap(flat)).toEqual(serializeMap(legacy));
  });

  it("a non-flat curve changes monthly phasing: a Q4-heavy curve shifts new pipeline (and downstream bookings) toward Q4", () => {
    // Q4-heavy: months 0-8 (Jan-Sep) get low weight, Oct-Dec get high weight.
    // Raw weights sum to 12; dividing by 12 normalizes to sum-to-1 (the
    // shape resolveSeasonalityWeights already produces) while keeping the
    // "×12" multiplier in the engine centered around 1 for these low months.
    const rawWeights = [0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 2.3, 3.0, 4.0];
    expect(rawWeights.reduce((s, w) => s + w, 0)).toBeCloseTo(12, 5);
    const q4Heavy = rawWeights.map((w) => w / 12);
    expect(q4Heavy.reduce((s, w) => s + w, 0)).toBeCloseTo(1, 5);

    const flatResult = computeForecastedRevenue(
      baseAssumptions,
      baseTargets,
      baseStaffing,
      "2026-01",
      "2027-06",
      new Date(),
      undefined,
      FLAT_SEASONALITY_WEIGHTS
    );
    const seasonalResult = computeForecastedRevenue(
      baseAssumptions,
      baseTargets,
      baseStaffing,
      "2026-01",
      "2027-06",
      new Date(),
      undefined,
      q4Heavy
    );

    expect(serializeMap(seasonalResult)).not.toEqual(serializeMap(flatResult));

    // Pipeline generated in March (a low-weight month) closes 6 months later
    // in September. With Q4-heavy weighting, March's contribution should be
    // smaller than under flat weighting.
    const flatSep = flatResult.get("us")!.get("2026-09")?.bookingsSoftware ?? 0;
    const seasonalSep = seasonalResult.get("us")!.get("2026-09")?.bookingsSoftware ?? 0;
    expect(seasonalSep).toBeLessThan(flatSep);
  });
});

function serializeMap(map: Map<string, Map<string, unknown>>): unknown {
  return Array.from(map.entries()).map(([segment, monthMap]) => [
    segment,
    Array.from(monthMap.entries()),
  ]);
}
