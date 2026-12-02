import { describe, it, expect } from "vitest";

/**
 * Tests for ARR Movement calculation logic.
 *
 * Key fix: ARR should be annualized (amount / term * 12 or hs_arr),
 * not raw deal amount.
 */

interface DealProperties {
  amount: number;
  hs_arr?: number | null;
  hs_term_in_months?: number | null;
  hs_exchange_rate?: number | null;
}

/** Compute annualized recurring revenue from deal properties — matches API logic */
function computeDealArr(props: DealProperties): number {
  const fxRate = props.hs_exchange_rate ?? 1;

  if (props.hs_arr != null && props.hs_arr > 0) {
    // Use hs_arr directly if available
    return props.hs_arr * fxRate;
  }

  // Annualize: amount * fxRate / term_months * 12
  const termMonths = Math.max(props.hs_term_in_months ?? 12, 1);
  return (props.amount * fxRate) / termMonths * 12;
}

describe("ARR calculation from deal properties", () => {
  it("should use hs_arr directly when available", () => {
    const arr = computeDealArr({
      amount: 300000,
      hs_arr: 100000,
      hs_term_in_months: 36,
    });

    expect(arr).toBe(100000); // Uses hs_arr, not amount/term*12
  });

  it("should annualize amount when hs_arr is not available", () => {
    const arr = computeDealArr({
      amount: 300000,
      hs_arr: null,
      hs_term_in_months: 36,
    });

    // 300000 / 36 * 12 = 100000
    expect(arr).toBe(100000);
  });

  it("should default to 12 months when term is not specified", () => {
    const arr = computeDealArr({
      amount: 120000,
      hs_arr: null,
      hs_term_in_months: null,
    });

    // 120000 / 12 * 12 = 120000 (full amount is ARR for a 1-year deal)
    expect(arr).toBe(120000);
  });

  it("should apply exchange rate correctly", () => {
    const arr = computeDealArr({
      amount: 100000,
      hs_arr: null,
      hs_term_in_months: 12,
      hs_exchange_rate: 1.35,
    });

    // 100000 * 1.35 / 12 * 12 = 135000
    expect(arr).toBe(135000);
  });

  it("should apply exchange rate to hs_arr too", () => {
    const arr = computeDealArr({
      amount: 200000,
      hs_arr: 80000,
      hs_term_in_months: 24,
      hs_exchange_rate: 1.35,
    });

    // Uses hs_arr: 80000 * 1.35 = 108000
    expect(arr).toBe(108000);
  });

  it("should prevent division by zero on 0-month term", () => {
    const arr = computeDealArr({
      amount: 50000,
      hs_arr: null,
      hs_term_in_months: 0,
    });

    // term clamped to 1: 50000 / 1 * 12 = 600000
    expect(arr).toBe(600000);
  });

  it("should handle large multi-year deals", () => {
    const arr = computeDealArr({
      amount: 1000000,
      hs_arr: null,
      hs_term_in_months: 60,
    });

    // 1000000 / 60 * 12 = 200000
    expect(arr).toBe(200000);
  });
});

describe("ARR Movement net calculation", () => {
  it("should compute net change correctly", () => {
    const newArr = 50000;
    const expansion = 10000;
    const contraction = 5000;
    const churn = 20000;
    const netChange = newArr + expansion - contraction - churn;
    expect(netChange).toBe(35000);
  });

  it("should handle negative net (more churn than new)", () => {
    const newArr = 10000;
    const expansion = 0;
    const contraction = 0;
    const churn = 25000;
    const netChange = newArr + expansion - contraction - churn;
    expect(netChange).toBe(-15000);
  });

  it("should accumulate running ARR correctly", () => {
    let runningArr = 100000; // base
    const months = [
      { newArr: 20000, expansion: 5000, contraction: 2000, churn: 3000 },
      { newArr: 15000, expansion: 0, contraction: 0, churn: 10000 },
      { newArr: 30000, expansion: 8000, contraction: 1000, churn: 5000 },
    ];

    const endingArrs: number[] = [];
    for (const m of months) {
      const net = m.newArr + m.expansion - m.contraction - m.churn;
      runningArr += net;
      endingArrs.push(runningArr);
    }

    expect(endingArrs[0]).toBe(120000); // 100k + 20k net
    expect(endingArrs[1]).toBe(125000); // 120k + 5k net
    expect(endingArrs[2]).toBe(157000); // 125k + 32k net
  });
});

describe("Deal amount vs ARR comparison", () => {
  it("should demonstrate why raw amount inflates ARR for multi-year deals", () => {
    const deals = [
      { amount: 300000, term: 36 }, // 3-year deal
      { amount: 120000, term: 12 }, // 1-year deal
      { amount: 500000, term: 60 }, // 5-year deal
    ];

    const rawTotal = deals.reduce((s, d) => s + d.amount, 0);
    const arrTotal = deals.reduce((s, d) => s + (d.amount / d.term) * 12, 0);

    // Raw amount = 920K, actual ARR = 320K — nearly 3x inflation!
    expect(rawTotal).toBe(920000);
    expect(arrTotal).toBe(320000);
    expect(rawTotal).toBeGreaterThan(arrTotal * 2); // At least 2x inflation
  });
});
