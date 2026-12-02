import { describe, it, expect } from "vitest";
import { buildSnapshotComparisonEntry, buildAssumptionDiffVsBaseline, type SnapshotRow } from "./snapshot-compare";

describe("buildSnapshotComparisonEntry", () => {
  it("builds a comparison entry from a snapshot's frozen outputs and assumptions", () => {
    const snapshot: SnapshotRow = {
      id: "snap-1",
      scenarioId: "scenario-1",
      label: "Q1 Board Plan",
      createdAt: "2026-01-15T00:00:00.000Z",
      outputs: [
        { segmentKey: "_total", periodMonth: "2026-01", revenueTotal: 100000 },
      ],
      assumptions: [
        { segmentKey: "us", winRate: 0.3 },
      ],
    };

    const entry = buildSnapshotComparisonEntry(snapshot, "Plan Scenario");

    expect(entry.scenario.name).toBe('Plan Scenario (snapshot: "Q1 Board Plan")');
    expect(entry.outputs).toEqual(snapshot.outputs);
    expect(entry.assumptions).toEqual(snapshot.assumptions);
  });

  it("falls back to a generic label when the snapshot has no label", () => {
    const snapshot: SnapshotRow = {
      id: "snap-2",
      scenarioId: "scenario-1",
      label: null,
      createdAt: "2026-02-01T00:00:00.000Z",
      outputs: [],
      assumptions: [],
    };

    const entry = buildSnapshotComparisonEntry(snapshot, "Plan Scenario");

    const expectedDate = new Date(snapshot.createdAt).toLocaleDateString();
    expect(entry.scenario.name).toBe(`Plan Scenario (snapshot: ${expectedDate})`);
  });

  it("defaults missing outputs/assumptions arrays to empty arrays", () => {
    const snapshot = {
      id: "snap-3",
      scenarioId: "scenario-1",
      label: "Sparse",
      createdAt: "2026-03-01T00:00:00.000Z",
    } as unknown as SnapshotRow;

    const entry = buildSnapshotComparisonEntry(snapshot, "Plan Scenario");

    expect(entry.outputs).toEqual([]);
    expect(entry.assumptions).toEqual([]);
  });
});

describe("buildAssumptionDiffVsBaseline", () => {
  const baselineAssumptions = [
    { segmentKey: "us", winRate: 0.3, avgDealSize: 90000, avgARR: 75000, avgServiceRevenue: 15000, timeToClose: 12, timeToCloseAdjusted: 14, nrr: 1.0 },
  ];

  it("computes a zero diff for a scenario identical to baseline", () => {
    const diff = buildAssumptionDiffVsBaseline("baseline-1", "scenario-1", baselineAssumptions, baselineAssumptions);
    expect(diff.baselineScenarioId).toBe("baseline-1");
    expect(diff.scenarioId).toBe("scenario-1");
    expect(diff.segments).toHaveLength(1);
    expect(diff.segments[0].segmentKey).toBe("us");
    for (const d of diff.segments[0].drivers) {
      expect(d.delta).toBe(0);
      expect(d.percentChange).toBe(0);
      expect(d.baselineValue).toBe(d.scenarioValue);
    }
  });

  it("computes a nonzero delta and percentChange for a changed driver", () => {
    const scenarioAssumptions = [{ ...baselineAssumptions[0], winRate: 0.45 }];
    const diff = buildAssumptionDiffVsBaseline("baseline-1", "scenario-1", baselineAssumptions, scenarioAssumptions);
    const winRateDiff = diff.segments[0].drivers.find((d) => d.driver === "winRate")!;
    expect(winRateDiff.baselineValue).toBe(0.3);
    expect(winRateDiff.scenarioValue).toBe(0.45);
    expect(winRateDiff.delta).toBeCloseTo(0.15, 10);
    expect(winRateDiff.percentChange).toBeCloseTo(0.5, 10);
  });

  it("includes every driver field even when a value is missing (defaults to 0)", () => {
    const sparseBaseline = [{ segmentKey: "us", winRate: 0.3 }];
    const diff = buildAssumptionDiffVsBaseline("baseline-1", "scenario-1", sparseBaseline, sparseBaseline);
    const drivers = diff.segments[0].drivers.map((d) => d.driver);
    expect(drivers).toEqual(["winRate", "avgDealSize", "avgARR", "avgServiceRevenue", "timeToClose", "timeToCloseAdjusted", "nrr"]);
  });

  it("returns null percentChange when baseline value is exactly 0 (avoids divide-by-zero)", () => {
    const zeroBaseline = [{ segmentKey: "us", nrr: 0 }];
    const nonzeroScenario = [{ segmentKey: "us", nrr: 1.0 }];
    const diff = buildAssumptionDiffVsBaseline("baseline-1", "scenario-1", zeroBaseline, nonzeroScenario);
    const nrrDiff = diff.segments[0].drivers.find((d) => d.driver === "nrr")!;
    expect(nrrDiff.percentChange).toBeNull();
    expect(nrrDiff.delta).toBe(1.0);
  });

  it("includes a segment present in only the scenario, with baseline values defaulted to 0", () => {
    const scenarioAssumptions = [
      ...baselineAssumptions,
      { segmentKey: "emea", winRate: 0.25, avgDealSize: 50000, avgARR: 40000, avgServiceRevenue: 5000, timeToClose: 10, timeToCloseAdjusted: 12, nrr: 0.95 },
    ];
    const diff = buildAssumptionDiffVsBaseline("baseline-1", "scenario-1", baselineAssumptions, scenarioAssumptions);
    expect(diff.segments.map((s) => s.segmentKey)).toEqual(["emea", "us"]);
    const emeaWinRate = diff.segments.find((s) => s.segmentKey === "emea")!.drivers.find((d) => d.driver === "winRate")!;
    expect(emeaWinRate.baselineValue).toBe(0);
    expect(emeaWinRate.scenarioValue).toBe(0.25);
  });

  it("includes a segment present in only the baseline, with scenario values defaulted to 0", () => {
    const scenarioAssumptions: typeof baselineAssumptions = [];
    const diff = buildAssumptionDiffVsBaseline("baseline-1", "scenario-1", baselineAssumptions, scenarioAssumptions);
    expect(diff.segments).toHaveLength(1);
    const usWinRate = diff.segments[0].drivers.find((d) => d.driver === "winRate")!;
    expect(usWinRate.baselineValue).toBe(0.3);
    expect(usWinRate.scenarioValue).toBe(0);
  });

  it("returns an empty segments array for two empty assumption lists (never throws)", () => {
    const diff = buildAssumptionDiffVsBaseline("baseline-1", "scenario-1", [], []);
    expect(diff.segments).toEqual([]);
  });
});
