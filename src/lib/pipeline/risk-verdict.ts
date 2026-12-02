/**
 * Canonical at-risk verdict for a deal — P2.1.
 *
 * The Pipeline page's four "at risk" surfaces (Risks tab, Deal Health tab,
 * Slipping tab, AI Insights panel) each keep their own detailed risk lens
 * (see risk-flags.ts, deal-health.ts, slipping-deals.ts, and
 * lib/ai/risk-scorer.ts) — those stay independent because each answers a
 * different question ("is this stale vs benchmark?", "what's the composite
 * health score?", "has the close date been pushed repeatedly?", "what does
 * the AI model think?").
 *
 * This module answers a single, simpler question every surface can agree on
 * as the *headline* verdict: is this deal at risk, yes or no, and why.
 * Built from signals already computed elsewhere (isStale, push count, health
 * score band, missing close date) — it doesn't introduce a new scoring
 * model, just a shared threshold on top of the existing ones.
 */

import { isStale } from "./risk-flags";

export interface RiskVerdictSignals {
  /** Days in current stage, or null if no deal_stage_history row exists yet (unknown, not 0). */
  daysInStage: number | null;
  /** Per-stage benchmark days, or null if the stage has no benchmark history yet. */
  benchmarkDays: number | null;
  /** Close date has already passed while the deal is still open. */
  closeDatePassed: boolean;
  /** Deal has no close date set at all. */
  missingCloseDate: boolean;
  /** Number of times the close date has been pushed later. */
  closeDatePushCount: number;
  /** Deal Health composite score (0-100), or null if not yet scored. */
  healthScore: number | null;
}

export type RiskVerdictReason =
  | "stale"
  | "close_date_passed"
  | "missing_close_date"
  | "close_date_pushed_repeatedly"
  | "low_health_score";

export interface RiskVerdict {
  atRisk: boolean;
  reasons: RiskVerdictReason[];
}

/** Deal Health score below this is a red-band deal — counts toward the verdict on its own. */
export const HEALTH_SCORE_AT_RISK_THRESHOLD = 40;
/** 3+ close-date pushes is the "repeatedly slipping" bar (matches Slipping tab's amber badge threshold). */
export const REPEATED_PUSH_THRESHOLD = 3;

/**
 * Compute the canonical at-risk verdict for one deal from signals already
 * produced by the four existing lenses. A deal is at risk if ANY reason
 * applies — reasons are returned so each surface can show which of its own
 * signals contributed, instead of a single unexplained flag.
 */
export function computeRiskVerdict(signals: RiskVerdictSignals): RiskVerdict {
  const reasons: RiskVerdictReason[] = [];

  if (isStale(signals.daysInStage, signals.benchmarkDays)) {
    reasons.push("stale");
  }
  if (signals.closeDatePassed) {
    reasons.push("close_date_passed");
  }
  if (signals.missingCloseDate) {
    reasons.push("missing_close_date");
  }
  if (signals.closeDatePushCount >= REPEATED_PUSH_THRESHOLD) {
    reasons.push("close_date_pushed_repeatedly");
  }
  if (signals.healthScore !== null && signals.healthScore < HEALTH_SCORE_AT_RISK_THRESHOLD) {
    reasons.push("low_health_score");
  }

  return { atRisk: reasons.length > 0, reasons };
}

export const RISK_VERDICT_REASON_LABELS: Record<RiskVerdictReason, string> = {
  stale: "Stalled in stage past benchmark",
  close_date_passed: "Close date has passed",
  missing_close_date: "No close date set",
  close_date_pushed_repeatedly: "Close date pushed repeatedly",
  low_health_score: "Low deal health score",
};
