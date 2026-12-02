import { describe, it, expect } from "vitest";
import { applyNRRToOutputs } from "../arr";
import { emptyOutput, monthRange } from "../utils";
import type { MonthlyOutput, ScenarioAssumptions } from "../../types";

describe("applyNRRToOutputs", () => {
  it("does not re-apply NRR to arrContracted that contracted.ts already compounded", () => {
    // contracted_nrr=1.05 and segment nrr=1.05: contracted.ts has already
    // compounded NRR into arrContracted via Math.pow(contractedNrr, renewalN).
    // arr.ts must not apply a second, independent NRR adjustment on top of it.
    const startMonth = "2026-01";
    const endMonth = "2030-12"; // 5-year horizon
    const months = monthRange(startMonth, endMonth);

    const outputs = new Map<string, Map<string, MonthlyOutput>>();
    const monthMap = new Map<string, MonthlyOutput>();
    const arrContractedFlat = 100000;
    for (const month of months) {
      const out = emptyOutput(month, "us");
      // arrContracted already carries compounded NRR from contracted.ts.
      // It does not grow further here — any growth in arrTotal beyond this
      // must come from arrForecasted, not from re-touching arrContracted.
      out.arrContracted = arrContractedFlat;
      out.arrForecasted = 0;
      monthMap.set(month, out);
    }
    outputs.set("us", monthMap);

    const assumptions: ScenarioAssumptions[] = [
      {
        segmentKey: "us",
        winRate: 0.3,
        avgDealSize: 120000,
        avgARR: 120000,
        avgServiceRevenue: 15000,
        timeToClose: 6,
        timeToCloseAdjusted: 6,
        nrr: 1.05,
      },
    ];

    applyNRRToOutputs(outputs, assumptions, startMonth, endMonth);

    const lastMonth = months[months.length - 1];
    const finalOut = monthMap.get(lastMonth)!;

    // arrContracted's compounding is owned exclusively by contracted.ts.
    // arr.ts's quarterly NRR delta must be zero when arrForecasted is zero,
    // since there is no non-overlapping base left for it to act on.
    expect(finalOut.arrNrrChange).toBe(0);
    expect(finalOut.arrTotal).toBe(arrContractedFlat);
  });

  it("still applies quarterly NRR growth to arrForecasted, which has no NRR baked in elsewhere", () => {
    const startMonth = "2026-01";
    const endMonth = "2026-12";
    const months = monthRange(startMonth, endMonth);

    const outputs = new Map<string, Map<string, MonthlyOutput>>();
    const monthMap = new Map<string, MonthlyOutput>();
    for (const month of months) {
      const out = emptyOutput(month, "us");
      out.arrContracted = 0;
      out.arrForecasted = 100000;
      monthMap.set(month, out);
    }
    outputs.set("us", monthMap);

    const assumptions: ScenarioAssumptions[] = [
      {
        segmentKey: "us",
        winRate: 0.3,
        avgDealSize: 120000,
        avgARR: 120000,
        avgServiceRevenue: 15000,
        timeToClose: 6,
        timeToCloseAdjusted: 6,
        nrr: 1.05,
      },
    ];

    applyNRRToOutputs(outputs, assumptions, startMonth, endMonth);

    const aprilOut = monthMap.get("2026-04")!; // i=3, first quarterly tick
    expect(aprilOut.arrNrrChange).toBe(5000); // 100000 * (1.05 - 1)
    expect(aprilOut.arrTotal).toBe(105000);
  });
});
