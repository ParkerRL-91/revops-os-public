import { describe, it, expect } from "vitest";
import {
  computeRiskScore,
  computeBulkRiskScores,
  scoreStaleness,
  scoreCloseDate,
  scoreStageDirection,
  scoreCompleteness,
  scoreVelocity,
  type DealData,
} from "./risk-scorer";

// ─── Test Helpers ───────────────────────────────────────────────

function makeDeal(overrides: Partial<DealData> = {}): DealData {
  return {
    hubspotId: "deal-1",
    dealName: "Test Deal",
    amount: 50000,
    stage: "proposal",
    closeDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(), // 30 days from now
    ownerId: "owner-1",
    pipeline: "default",
    lastStageChangeAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(), // 3 days ago
    stageHistory: [
      { fromStageId: "s1", toStageId: "s2", fromStageLabel: "Qualification", toStageLabel: "Proposal", changedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString() },
    ],
    properties: { dealname: "Test Deal", amount: "50000", closedate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() },
    ...overrides,
  };
}

// ─── scoreStaleness ─────────────────────────────────────────────

describe("scoreStaleness", () => {
  it("returns 0 score for recently changed deal (3 days)", () => {
    const deal = makeDeal({ lastStageChangeAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString() });
    const result = scoreStaleness(deal);
    expect(result.score).toBe(0);
    expect(result.factor).toBe("staleness");
  });

  it("returns moderate score for deal at threshold (14 days)", () => {
    const deal = makeDeal({ lastStageChangeAt: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString() });
    const result = scoreStaleness(deal);
    expect(result.score).toBe(50);
  });

  it("returns 100 for very stale deal (45 days)", () => {
    const deal = makeDeal({ lastStageChangeAt: new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString() });
    const result = scoreStaleness(deal);
    expect(result.score).toBe(100);
  });

  it("returns 100 for deal with no stage history", () => {
    const deal = makeDeal({ lastStageChangeAt: null });
    const result = scoreStaleness(deal);
    expect(result.score).toBe(100);
  });
});

// ─── scoreCloseDate ─────────────────────────────────────────────

describe("scoreCloseDate", () => {
  it("returns 0 for deal closing in 60 days", () => {
    const deal = makeDeal({ closeDate: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString() });
    const result = scoreCloseDate(deal);
    expect(result.score).toBe(0);
  });

  it("returns moderate score for deal closing in 7 days", () => {
    const deal = makeDeal({ closeDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() });
    const result = scoreCloseDate(deal);
    expect(result.score).toBe(40);
  });

  it("returns high score for deal past close date", () => {
    const deal = makeDeal({ closeDate: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString() });
    const result = scoreCloseDate(deal);
    expect(result.score).toBeGreaterThanOrEqual(70);
  });

  it("returns 60 for deal with no close date", () => {
    const deal = makeDeal({ closeDate: null });
    const result = scoreCloseDate(deal);
    expect(result.score).toBe(60);
  });
});

// ─── scoreStageDirection ────────────────────────────────────────

describe("scoreStageDirection", () => {
  it("returns low score for deal with single stage change", () => {
    const deal = makeDeal({ stageHistory: [{ fromStageId: null, toStageId: "s1", fromStageLabel: null, toStageLabel: "New", changedAt: new Date().toISOString() }] });
    const result = scoreStageDirection(deal);
    expect(result.score).toBe(10);
  });

  it("returns 0 for deal with progression", () => {
    const deal = makeDeal({
      stageHistory: [
        { fromStageId: "s1", toStageId: "s2", fromStageLabel: "Qual", toStageLabel: "Proposal", changedAt: new Date().toISOString() },
        { fromStageId: "s0", toStageId: "s1", fromStageLabel: "New", toStageLabel: "Qual", changedAt: new Date(Date.now() - 86400000).toISOString() },
      ],
    });
    const result = scoreStageDirection(deal);
    expect(result.score).toBe(0);
  });
});

// ─── scoreCompleteness ──────────────────────────────────────────

describe("scoreCompleteness", () => {
  it("returns 0 for complete deal", () => {
    const deal = makeDeal({ properties: { hs_next_step: "Demo scheduled" } });
    const result = scoreCompleteness(deal);
    expect(result.score).toBe(0);
  });

  it("returns 25 for deal missing one field", () => {
    const deal = makeDeal({ amount: null, properties: { hs_next_step: "Demo" } });
    const result = scoreCompleteness(deal);
    expect(result.score).toBe(25);
  });

  it("returns 100 for deal missing all fields", () => {
    const deal = makeDeal({ amount: null, closeDate: null, ownerId: null, properties: {} });
    const result = scoreCompleteness(deal);
    expect(result.score).toBe(100);
  });
});

// ─── scoreVelocity ──────────────────────────────────────────────

describe("scoreVelocity", () => {
  it("returns 0 for deal recently changed", () => {
    const deal = makeDeal({ lastStageChangeAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString() });
    const result = scoreVelocity(deal);
    expect(result.score).toBe(0);
  });

  it("returns moderate score for deal at 14 days", () => {
    const deal = makeDeal({ lastStageChangeAt: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString() });
    const result = scoreVelocity(deal);
    expect(result.score).toBeGreaterThan(0);
    expect(result.score).toBeLessThan(60);
  });

  it("returns high score for deal at 30 days", () => {
    const deal = makeDeal({ lastStageChangeAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString() });
    const result = scoreVelocity(deal);
    expect(result.score).toBeGreaterThanOrEqual(60);
  });
});

// ─── computeRiskScore ───────────────────────────────────────────

describe("computeRiskScore", () => {
  it("returns low risk for healthy deal", () => {
    const deal = makeDeal({ properties: { hs_next_step: "Demo" } });
    const result = computeRiskScore(deal);
    expect(result.level).toBe("low");
    expect(result.score).toBeLessThanOrEqual(33);
    expect(result.factors).toHaveLength(5);
  });

  it("returns high risk for stale deal past close date", () => {
    const deal = makeDeal({
      lastStageChangeAt: new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString(),
      closeDate: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
      amount: null,
      ownerId: null,
      properties: {},
    });
    const result = computeRiskScore(deal);
    expect(result.level).toBe("high");
    expect(result.score).toBeGreaterThan(66);
  });

  it("includes topRisk description", () => {
    const deal = makeDeal({ lastStageChangeAt: null });
    const result = computeRiskScore(deal);
    expect(result.topRisk).toBeTruthy();
  });
});

// ─── computeBulkRiskScores ──────────────────────────────────────

describe("computeBulkRiskScores", () => {
  it("sorts by score descending", () => {
    const deals = [
      makeDeal({ hubspotId: "healthy", properties: { hs_next_step: "Call" } }),
      makeDeal({ hubspotId: "risky", lastStageChangeAt: null, closeDate: null, amount: null, properties: {} }),
    ];
    const scores = computeBulkRiskScores(deals);
    expect(scores[0].dealId).toBe("risky");
    expect(scores[1].dealId).toBe("healthy");
  });

  it("handles empty array", () => {
    expect(computeBulkRiskScores([])).toEqual([]);
  });
});
