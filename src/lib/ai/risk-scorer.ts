/**
 * Deal Risk Scoring Engine
 *
 * Rule-based risk scoring for deals. Analyzes deal properties, stage history,
 * and activity patterns to produce a risk score (0-100) with explanation.
 *
 * Works without LLM configured. With LLM, adds natural language summary
 * via risk-analyzer.ts.
 *
 * Scoring factors (weighted):
 * - Days since last stage change vs 14-day threshold (30%)
 * - Close date movement: slipped = +risk (20%)
 * - Stage direction: regression = high risk (20%)
 * - Field completeness: missing amount, owner, next steps (15%)
 * - Time in current stage vs expected velocity (15%)
 */

// ─── Types ──────────────────────────────────────────────────────

export interface DealData {
  hubspotId: string;
  dealName: string;
  amount: number | null;
  stage: string | null;
  closeDate: string | null;
  ownerId: string | null;
  pipeline: string | null;
  lastStageChangeAt: string | null;
  stageHistory: StageChange[];
  properties: Record<string, string | null>;
}

export interface StageChange {
  fromStageId: string | null;
  toStageId: string;
  fromStageLabel: string | null;
  toStageLabel: string;
  changedAt: string;
}

export interface RiskFactor {
  factor: string;
  description: string;
  weight: number;
  score: number; // 0-100 contribution from this factor
}

export interface RiskScore {
  dealId: string;
  dealName: string;
  score: number; // 0-100
  level: "low" | "medium" | "high";
  factors: RiskFactor[];
  topRisk: string;
}

// ─── Constants ──────────────────────────────────────────────────

const WEIGHTS = {
  staleness: 0.30,
  closeDate: 0.20,
  stageDirection: 0.20,
  completeness: 0.15,
  velocity: 0.15,
};

const STALE_THRESHOLD_DAYS = 14;
const VERY_STALE_THRESHOLD_DAYS = 30;
const REQUIRED_FIELDS = ["amount", "closedate", "hubspot_owner_id"];

// ─── Scoring Functions ──────────────────────────────────────────

/**
 * Staleness: how long since last stage change.
 * 0 days = 0 risk, 14 days = 50 risk, 30+ days = 100 risk.
 */
export function scoreStaleness(deal: DealData): RiskFactor {
  const lastChange = deal.lastStageChangeAt ? new Date(deal.lastStageChangeAt) : null;
  const daysSinceChange = lastChange
    ? Math.floor((Date.now() - lastChange.getTime()) / (1000 * 60 * 60 * 24))
    : 999;

  let score: number;
  if (daysSinceChange <= 3) score = 0;
  else if (daysSinceChange <= STALE_THRESHOLD_DAYS) score = Math.round((daysSinceChange / STALE_THRESHOLD_DAYS) * 50);
  else if (daysSinceChange <= VERY_STALE_THRESHOLD_DAYS) score = 50 + Math.round(((daysSinceChange - STALE_THRESHOLD_DAYS) / (VERY_STALE_THRESHOLD_DAYS - STALE_THRESHOLD_DAYS)) * 50);
  else score = 100;

  return {
    factor: "staleness",
    description: lastChange
      ? `${daysSinceChange} days since last stage change`
      : "No stage change history",
    weight: WEIGHTS.staleness,
    score,
  };
}

/**
 * Close date: has it slipped past today? Was it moved?
 */
export function scoreCloseDate(deal: DealData): RiskFactor {
  if (!deal.closeDate) {
    return {
      factor: "close_date",
      description: "No close date set",
      weight: WEIGHTS.closeDate,
      score: 60,
    };
  }

  const closeDate = new Date(deal.closeDate);
  const now = new Date();
  const daysUntilClose = Math.floor((closeDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  let score: number;
  let description: string;

  if (daysUntilClose < 0) {
    // Already past close date
    const daysPast = Math.abs(daysUntilClose);
    score = Math.min(100, 70 + daysPast);
    description = `Close date passed ${daysPast} days ago`;
  } else if (daysUntilClose <= 7) {
    score = 40;
    description = `Closing in ${daysUntilClose} days`;
  } else if (daysUntilClose <= 30) {
    score = 20;
    description = `Closing in ${daysUntilClose} days`;
  } else {
    score = 0;
    description = `Closing in ${daysUntilClose} days`;
  }

  return {
    factor: "close_date",
    description,
    weight: WEIGHTS.closeDate,
    score,
  };
}

/**
 * Stage direction: did the deal regress (move backward)?
 */
export function scoreStageDirection(deal: DealData): RiskFactor {
  if (deal.stageHistory.length < 2) {
    return {
      factor: "stage_direction",
      description: "Insufficient stage history",
      weight: WEIGHTS.stageDirection,
      score: 10,
    };
  }

  // Check last stage change — if from_stage_id > to_stage_id alphabetically
  // this is a rough heuristic. Better: check if stage order decreased.
  const lastChange = deal.stageHistory[0]; // most recent
  const hasRegression = deal.stageHistory.some((change, idx) => {
    if (idx === 0) return false;
    const prev = deal.stageHistory[idx - 1];
    // Simple heuristic: if toStageLabel of earlier change equals fromStageLabel of later = progression
    // If the reverse, it's regression
    return prev.toStageLabel === change.fromStageLabel && change.toStageLabel === prev.fromStageLabel;
  });

  if (hasRegression) {
    return {
      factor: "stage_direction",
      description: "Deal has regressed to a previous stage",
      weight: WEIGHTS.stageDirection,
      score: 90,
    };
  }

  return {
    factor: "stage_direction",
    description: `Deal has progressed through ${deal.stageHistory.length} stages`,
    weight: WEIGHTS.stageDirection,
    score: 0,
  };
}

/**
 * Completeness: are key fields filled in?
 */
export function scoreCompleteness(deal: DealData): RiskFactor {
  const missing: string[] = [];
  if (!deal.amount || deal.amount === 0) missing.push("amount");
  if (!deal.closeDate) missing.push("close date");
  if (!deal.ownerId) missing.push("owner");

  // Check next_step or hs_next_step in properties
  const nextStep = deal.properties?.hs_next_step || deal.properties?.next_step;
  if (!nextStep || nextStep.trim() === "") missing.push("next step");

  const missingPct = missing.length / 4; // 4 key fields
  const score = Math.round(missingPct * 100);

  return {
    factor: "completeness",
    description: missing.length > 0
      ? `Missing: ${missing.join(", ")}`
      : "All key fields complete",
    weight: WEIGHTS.completeness,
    score,
  };
}

/**
 * Velocity: time in current stage compared to a reasonable threshold.
 */
export function scoreVelocity(deal: DealData): RiskFactor {
  const lastChange = deal.lastStageChangeAt ? new Date(deal.lastStageChangeAt) : null;
  if (!lastChange) {
    return {
      factor: "velocity",
      description: "No stage history to assess velocity",
      weight: WEIGHTS.velocity,
      score: 30,
    };
  }

  const daysInStage = Math.floor((Date.now() - lastChange.getTime()) / (1000 * 60 * 60 * 24));

  // Simple threshold: 0-7 days = fine, 7-21 = moderate, 21+ = slow
  let score: number;
  let description: string;

  if (daysInStage <= 7) {
    score = 0;
    description = `${daysInStage} days in current stage (normal)`;
  } else if (daysInStage <= 21) {
    score = Math.round(((daysInStage - 7) / 14) * 60);
    description = `${daysInStage} days in current stage (moderate)`;
  } else {
    score = Math.min(100, 60 + Math.round((daysInStage - 21) * 2));
    description = `${daysInStage} days in current stage (slow)`;
  }

  return {
    factor: "velocity",
    description,
    weight: WEIGHTS.velocity,
    score,
  };
}

// ─── Main Scorer ────────────────────────────────────────────────

/**
 * Compute risk score for a single deal.
 */
export function computeRiskScore(deal: DealData): RiskScore {
  const factors = [
    scoreStaleness(deal),
    scoreCloseDate(deal),
    scoreStageDirection(deal),
    scoreCompleteness(deal),
    scoreVelocity(deal),
  ];

  // Weighted average
  const totalWeight = factors.reduce((sum, f) => sum + f.weight, 0);
  const weightedScore = factors.reduce((sum, f) => sum + f.score * f.weight, 0);
  const score = Math.round(weightedScore / totalWeight);

  const level: "low" | "medium" | "high" =
    score <= 33 ? "low" : score <= 66 ? "medium" : "high";

  // Top risk = highest weighted contribution
  const sorted = [...factors].sort((a, b) => b.score * b.weight - a.score * a.weight);
  const topRisk = sorted[0].description;

  return {
    dealId: deal.hubspotId,
    dealName: deal.dealName,
    score,
    level,
    factors,
    topRisk,
  };
}

/**
 * Compute risk scores for multiple deals.
 */
export function computeBulkRiskScores(deals: DealData[]): RiskScore[] {
  return deals.map(computeRiskScore).sort((a, b) => b.score - a.score);
}
