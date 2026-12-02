import { describe, it, expect } from "vitest";
import {
  computeRiskVerdict,
  HEALTH_SCORE_AT_RISK_THRESHOLD,
  REPEATED_PUSH_THRESHOLD,
  type RiskVerdictSignals,
} from "./risk-verdict";

const baseSignals: RiskVerdictSignals = {
  daysInStage: 5,
  benchmarkDays: 10,
  closeDatePassed: false,
  missingCloseDate: false,
  closeDatePushCount: 0,
  healthScore: 80,
};

describe("computeRiskVerdict", () => {
  it("is not at risk when every signal is healthy", () => {
    const verdict = computeRiskVerdict(baseSignals);
    expect(verdict.atRisk).toBe(false);
    expect(verdict.reasons).toEqual([]);
  });

  it("flags stale deals past the benchmark threshold", () => {
    const verdict = computeRiskVerdict({ ...baseSignals, daysInStage: 20, benchmarkDays: 10 });
    expect(verdict.atRisk).toBe(true);
    expect(verdict.reasons).toContain("stale");
  });

  it("does NOT flag stale when daysInStage is null (no stage history yet)", () => {
    const verdict = computeRiskVerdict({ ...baseSignals, daysInStage: null, benchmarkDays: 10 });
    expect(verdict.reasons).not.toContain("stale");
  });

  it("a deal with no stage history and every other signal healthy is not at risk", () => {
    // Regression: no deal_stage_history
    // row should be neutral, not auto-flagged and not auto-cleared.
    const verdict = computeRiskVerdict({ ...baseSignals, daysInStage: null });
    expect(verdict.atRisk).toBe(false);
  });

  it("flags a passed close date", () => {
    const verdict = computeRiskVerdict({ ...baseSignals, closeDatePassed: true });
    expect(verdict.atRisk).toBe(true);
    expect(verdict.reasons).toContain("close_date_passed");
  });

  it("flags a missing close date", () => {
    const verdict = computeRiskVerdict({ ...baseSignals, missingCloseDate: true });
    expect(verdict.atRisk).toBe(true);
    expect(verdict.reasons).toContain("missing_close_date");
  });

  it("flags repeated close date pushes at the threshold", () => {
    const verdict = computeRiskVerdict({ ...baseSignals, closeDatePushCount: REPEATED_PUSH_THRESHOLD });
    expect(verdict.atRisk).toBe(true);
    expect(verdict.reasons).toContain("close_date_pushed_repeatedly");
  });

  it("does not flag pushes below the repeated threshold", () => {
    const verdict = computeRiskVerdict({ ...baseSignals, closeDatePushCount: REPEATED_PUSH_THRESHOLD - 1 });
    expect(verdict.reasons).not.toContain("close_date_pushed_repeatedly");
  });

  it("flags a low health score below the threshold", () => {
    const verdict = computeRiskVerdict({ ...baseSignals, healthScore: HEALTH_SCORE_AT_RISK_THRESHOLD - 1 });
    expect(verdict.atRisk).toBe(true);
    expect(verdict.reasons).toContain("low_health_score");
  });

  it("does not flag a health score at or above the threshold", () => {
    const verdict = computeRiskVerdict({ ...baseSignals, healthScore: HEALTH_SCORE_AT_RISK_THRESHOLD });
    expect(verdict.reasons).not.toContain("low_health_score");
  });

  it("does not flag a null health score (not yet scored)", () => {
    const verdict = computeRiskVerdict({ ...baseSignals, healthScore: null });
    expect(verdict.reasons).not.toContain("low_health_score");
  });

  it("accumulates multiple reasons when several signals fire", () => {
    const verdict = computeRiskVerdict({
      daysInStage: 30,
      benchmarkDays: 10,
      closeDatePassed: true,
      missingCloseDate: false,
      closeDatePushCount: 5,
      healthScore: 20,
    });
    expect(verdict.reasons).toEqual(
      expect.arrayContaining(["stale", "close_date_passed", "close_date_pushed_repeatedly", "low_health_score"])
    );
    expect(verdict.atRisk).toBe(true);
  });
});
