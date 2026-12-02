import { describe, it, expect } from "vitest";

/**
 * Tests for Live vs. Scenario mode revenue/ARR consistency.
 *
 * In Live mode (isScenarioMode === false), every metric on the Forecast page
 * must exclude the Forecasted layer — it shows contracted + pipeline only,
 * matching the "Live Pipeline Forecast" banner. In Scenario mode, the
 * Forecasted layer is included via the *Total fields.
 */

interface ForecastOutput {
  periodMonth: string;
  revenueTotal: number;
  revenueContracted: number;
  revenuePipeline: number;
  arrTotal: number;
  arrContracted: number;
  arrPipelineCumulative: number;
}

function buildArrChartData(rows: ForecastOutput[], isScenarioMode: boolean) {
  return rows.map((o) => ({
    name: o.periodMonth,
    value: isScenarioMode ? o.arrTotal : o.arrContracted + o.arrPipelineCumulative,
  }));
}

function buildQuarterlyTable(rows: ForecastOutput[], isScenarioMode: boolean) {
  const quarters = new Map<string, { revenue: number; arr: number }>();

  for (const o of rows) {
    const [y, m] = o.periodMonth.split("-");
    const q = `Q${Math.ceil(parseInt(m) / 3)} ${y}`;

    const revenue = isScenarioMode ? o.revenueTotal : o.revenueContracted + o.revenuePipeline;
    const arr = isScenarioMode ? o.arrTotal : o.arrContracted + o.arrPipelineCumulative;

    const existing = quarters.get(q) || { revenue: 0, arr: 0 };
    existing.revenue += revenue;
    existing.arr = Math.max(existing.arr, arr);
    quarters.set(q, existing);
  }

  return Array.from(quarters.entries()).map(([quarter, data]) => ({ Quarter: quarter, ...data }));
}

const sampleRows: ForecastOutput[] = [
  {
    periodMonth: "2026-01",
    revenueTotal: 150000,
    revenueContracted: 80000,
    revenuePipeline: 40000,
    arrTotal: 500000,
    arrContracted: 300000,
    arrPipelineCumulative: 100000,
  },
  {
    periodMonth: "2026-02",
    revenueTotal: 160000,
    revenueContracted: 85000,
    revenuePipeline: 45000,
    arrTotal: 520000,
    arrContracted: 310000,
    arrPipelineCumulative: 110000,
  },
];

describe("ARR chart data — mode consistency", () => {
  it("Live mode excludes the Forecasted layer (arrContracted + arrPipelineCumulative)", () => {
    const data = buildArrChartData(sampleRows, false);
    expect(data).toEqual([
      { name: "2026-01", value: 400000 },
      { name: "2026-02", value: 420000 },
    ]);
  });

  it("Scenario mode includes the Forecasted layer (arrTotal)", () => {
    const data = buildArrChartData(sampleRows, true);
    expect(data).toEqual([
      { name: "2026-01", value: 500000 },
      { name: "2026-02", value: 520000 },
    ]);
  });
});

describe("Quarterly summary table — mode consistency", () => {
  it("Live mode accumulates revenue/arr from contracted + pipeline only", () => {
    const table = buildQuarterlyTable(sampleRows, false);
    expect(table).toEqual([
      { Quarter: "Q1 2026", revenue: 250000, arr: 420000 },
    ]);
  });

  it("Scenario mode accumulates revenue/arr from the *Total fields (includes Forecasted)", () => {
    const table = buildQuarterlyTable(sampleRows, true);
    expect(table).toEqual([
      { Quarter: "Q1 2026", revenue: 310000, arr: 520000 },
    ]);
  });
});
