import { describe, it, expect } from "vitest";
import { computeForecastedRevenue } from "../forecasted";
import type { ScenarioAssumptions, PerformanceTarget, StaffingPlan } from "../../types";

// Fixed "now" keeps the planning horizon (2026-01 + 24 months = 2027-12) beyond every window below.
const NOW = new Date(2026, 5, 15);

function assumption(segmentKey: string, overrides: Partial<ScenarioAssumptions> = {}): ScenarioAssumptions {
  return {
    segmentKey,
    winRate: 1,
    avgDealSize: 1000,
    avgARR: 1000,
    avgServiceRevenue: 0,
    timeToClose: 0,
    timeToCloseAdjusted: 0,
    nrr: 1,
    ...overrides,
  };
}

function target(roleKey: string, segmentKey: string, dealsPerMonth: number): PerformanceTarget {
  return { roleKey, segmentKey, dealsPerMonth, customersManaged: null };
}

function bookings(
  result: ReturnType<typeof computeForecastedRevenue>,
  segment: string,
  month: string
): number | undefined {
  return result.get(segment)?.get(month)?.bookingsForecasted;
}

// ─── `_all`-only staffing keeps today's numbers ─────────────────────────
//
// Hand-computed (ramp [0, 0.5, 1]; pre-window hires fully ramped):
//   AE  _all {2026-01: +2, 2026-04: +1} → effective HC Jan 0, Feb 1, Mar 2, Apr 2, May 2.5, Jun 3
//   SDR _all {2025-12: +1}              → effective HC 1 every month
//   Targets: AE us 1, AE row 0.5, SDR us 0.5 (no SDR row target)
//   Pipeline us  = AE×1 + SDR×0.5 → Jan 0.5, Feb 1.5, Mar 2.5, Apr 2.5, May 3.0, Jun 3.5
//   Pipeline row = AE×0.5         → Jan 0,   Feb 0.5, Mar 1,   Apr 1,   May 1.25, Jun 1.5
//
//   us  (win 0.5, ARR 100,000, services 10,000, TTC 2):
//     Mar: Jan 0.5×0.5=0.25 won → +25,000 ARR, balance  25,000, MRR  2,083.33, services  2,500
//     Apr: Feb 1.5×0.5=0.75 won → +75,000 ARR, balance 100,000, MRR  8,333.33, services  7,500
//     May: Mar 2.5×0.5=1.25 won → +125,000,   balance 225,000, MRR 18,750,    services 12,500
//     Jun: Apr 2.5×0.5=1.25 won → +125,000,   balance 350,000, MRR 29,166.67, services 12,500
//   row (win 0.2, ARR 40,000, services 0, TTC 1):
//     Feb: Jan 0      → 0
//     Mar: Feb 0.5×0.2=0.1  won → +4,000,  balance  4,000, MRR   333.33
//     Apr: Mar 1×0.2=0.2    won → +8,000,  balance 12,000, MRR 1,000
//     May: Apr 1×0.2=0.2    won → +8,000,  balance 20,000, MRR 1,666.67
//     Jun: May 1.25×0.2=0.25 won → +10,000, balance 30,000, MRR 2,500
describe("computeForecastedRevenue — `_all`-only staffing is unchanged", () => {
  const assumptions = [
    assumption("us", { winRate: 0.5, avgARR: 100000, avgServiceRevenue: 10000, timeToCloseAdjusted: 2 }),
    assumption("row", { winRate: 0.2, avgARR: 40000, timeToCloseAdjusted: 1 }),
  ];
  const targets = [target("ae", "us", 1), target("ae", "row", 0.5), target("sdr", "us", 0.5)];
  const staffing: StaffingPlan[] = [
    { roleKey: "ae", segmentKey: "_all", headcountByMonth: { "2026-01": 2, "2026-04": 1 } },
    { roleKey: "sdr", segmentKey: "_all", headcountByMonth: { "2025-12": 1 } },
  ];

  const expected: Record<string, Record<string, [number, number, number, number]>> = {
    // month: [arrForecasted, revenueSoftware, revenueServices, bookingsForecasted]
    us: {
      "2026-01": [0, 0, 0, 0],
      "2026-02": [0, 0, 0, 0],
      "2026-03": [25000, 2083.33, 2500, 27500],
      "2026-04": [100000, 8333.33, 7500, 82500],
      "2026-05": [225000, 18750, 12500, 137500],
      "2026-06": [350000, 29166.67, 12500, 137500],
    },
    row: {
      "2026-01": [0, 0, 0, 0],
      "2026-02": [0, 0, 0, 0],
      "2026-03": [4000, 333.33, 0, 4000],
      "2026-04": [12000, 1000, 0, 8000],
      "2026-05": [20000, 1666.67, 0, 8000],
      "2026-06": [30000, 2500, 0, 10000],
    },
  };

  it("reproduces the hand-computed fixture for every market and month", () => {
    const result = computeForecastedRevenue(assumptions, targets, staffing, "2026-01", "2026-06", NOW);
    for (const [segment, months] of Object.entries(expected)) {
      for (const [month, [arr, mrr, services, booked]] of Object.entries(months)) {
        const out = result.get(segment)?.get(month);
        expect(out?.arrForecasted, `${segment} ${month} ARR`).toBeCloseTo(arr, 2);
        expect(out?.revenueSoftware, `${segment} ${month} MRR`).toBeCloseTo(mrr, 2);
        expect(out?.revenueServices, `${segment} ${month} services`).toBeCloseTo(services, 2);
        expect(out?.bookingsForecasted, `${segment} ${month} bookings`).toBeCloseTo(booked, 2);
      }
    }
  });
});

// ─── per-market headcount stays in its market ────────────────────
// winRate 1, TTC 0 and ARR 1,000 make bookings = new pipeline × 1,000 in the same month,
// and pre-window hires (2025-12) are fully ramped, so bookings read pipeline before ramp.
describe("computeForecastedRevenue — per-market headcount", () => {
  it("AE headcount 3 in US and 2 in ROW at 1 deal per month gives pipeline 3 in US and 2 in ROW", () => {
    const assumptions = [assumption("us"), assumption("row")];
    const targets = [target("ae", "us", 1), target("ae", "row", 1)];
    const usFirst: StaffingPlan[] = [
      { roleKey: "ae", segmentKey: "us", headcountByMonth: { "2025-12": 3 } },
      { roleKey: "ae", segmentKey: "row", headcountByMonth: { "2025-12": 2 } },
    ];
    const rowFirst = [...usFirst].reverse();

    for (const staffing of [usFirst, rowFirst]) {
      const result = computeForecastedRevenue(assumptions, targets, staffing, "2026-01", "2026-03", NOW);
      for (const month of ["2026-01", "2026-02", "2026-03"]) {
        expect(bookings(result, "us", month), `us ${month}`).toBe(3000);
        expect(bookings(result, "row", month), `row ${month}`).toBe(2000);
      }
    }
  });

  it("one Solutions Engineer staffed in EMEA only produces revenue in EMEA only", () => {
    const markets = ["us", "row", "emea", "apac"];
    const result = computeForecastedRevenue(
      markets.map((m) => assumption(m)),
      markets.map((m) => target("se", m, 1)),
      [{ roleKey: "se", segmentKey: "emea", headcountByMonth: { "2025-12": 1 } }],
      "2026-01",
      "2026-02",
      NOW
    );
    expect(bookings(result, "emea", "2026-02")).toBe(1000);
    expect(bookings(result, "us", "2026-02")).toBe(0);
    expect(bookings(result, "row", "2026-02")).toBe(0);
    expect(bookings(result, "apac", "2026-02")).toBe(0);
  });

  // AE: _all 4 plus us 3 → us uses 3, row and emea fall back to 4.
  // SE: emea 1 only     → emea 1, us and row 0.
  // Bookings per month: us 3×1,000 = 3,000; row 4×1,000 = 4,000; emea (4+1)×1,000 = 5,000.
  it("a market's own plan wins, markets without one fall back to `_all`, and a role with neither contributes 0", () => {
    const markets = ["us", "row", "emea"];
    const targets = markets.flatMap((m) => [target("ae", m, 1), target("se", m, 1)]);
    const allLast: StaffingPlan[] = [
      { roleKey: "ae", segmentKey: "us", headcountByMonth: { "2025-12": 3 } },
      { roleKey: "se", segmentKey: "emea", headcountByMonth: { "2025-12": 1 } },
      { roleKey: "ae", segmentKey: "_all", headcountByMonth: { "2025-12": 4 } },
    ];
    const allFirst = [...allLast].reverse();

    for (const staffing of [allLast, allFirst]) {
      const result = computeForecastedRevenue(
        markets.map((m) => assumption(m)),
        targets,
        staffing,
        "2026-01",
        "2026-02",
        NOW
      );
      for (const month of ["2026-01", "2026-02"]) {
        expect(bookings(result, "us", month), `us ${month}`).toBe(3000);
        expect(bookings(result, "row", month), `row ${month}`).toBe(4000);
        expect(bookings(result, "emea", month), `emea ${month}`).toBe(5000);
      }
    }
  });

  // us {2026-01: +1} ramps 0 → 0.5 → 1; row {2025-12: +1} is fully ramped from the start.
  // Bookings: us Jan 0, Feb 500, Mar 1,000; row 1,000 every month.
  it("each market's hires ramp on that market's own hire dates", () => {
    const result = computeForecastedRevenue(
      [assumption("us"), assumption("row")],
      [target("ae", "us", 1), target("ae", "row", 1)],
      [
        { roleKey: "ae", segmentKey: "us", headcountByMonth: { "2026-01": 1 } },
        { roleKey: "ae", segmentKey: "row", headcountByMonth: { "2025-12": 1 } },
      ],
      "2026-01",
      "2026-03",
      NOW
    );
    expect(bookings(result, "us", "2026-01")).toBe(0);
    expect(bookings(result, "us", "2026-02")).toBe(500);
    expect(bookings(result, "us", "2026-03")).toBe(1000);
    for (const month of ["2026-01", "2026-02", "2026-03"]) {
      expect(bookings(result, "row", month), `row ${month}`).toBe(1000);
    }
  });
});
