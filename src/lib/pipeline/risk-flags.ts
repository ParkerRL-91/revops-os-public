/**
 * Pure decision logic for the Pipeline "Risks" tab.
 *
 * Kept separate from src/app/api/pipeline/risks/route.ts (which owns the DB
 * queries) so the stale threshold and sort order are unit-testable.
 */

/** Same "stuck" multiplier stage-velocity.ts uses — one definition of "stale" for the org. */
export const STALE_BENCHMARK_MULTIPLIER = 1.5;
/** Fallback when a stage has no benchmark history yet. */
export const DEFAULT_STALE_DAYS = 14;

/**
 * "Stale" reuses the same per-stage benchmark + 1.5x multiplier as the Stage
 * Velocity tab's "Stuck" classification — one definition of "too long in this
 * stage" across the Pipeline page. Falls back to a flat 14-day rule only when
 * the stage has no benchmark history yet.
 */
export function staleThreshold(benchmarkDays: number | null): number {
  return benchmarkDays !== null && benchmarkDays > 0
    ? benchmarkDays * STALE_BENCHMARK_MULTIPLIER
    : DEFAULT_STALE_DAYS;
}

/**
 * `daysInStage` is `null` when the deal has no `deal_stage_history` row yet
 * (e.g. seeded/imported deals that predate stage-tracking, or a deal that
 * hasn't changed stage since sync started). This is unknown/neutral, not
 * "just changed stage" — a deal with no history is never flagged stale.
 */
export function isStale(daysInStage: number | null, benchmarkDays: number | null): boolean {
  if (daysInStage === null) return false;
  return daysInStage > staleThreshold(benchmarkDays);
}

export interface RiskDealSortInput {
  flags: string[];
  daysInStage: number | null;
}

/** Default sort: most urgent first — more risk flags, then longer in stage (unknown sorts last). */
export function compareRiskUrgency(a: RiskDealSortInput, b: RiskDealSortInput): number {
  if (a.flags.length !== b.flags.length) return b.flags.length - a.flags.length;
  if (a.daysInStage === null && b.daysInStage === null) return 0;
  if (a.daysInStage === null) return 1;
  if (b.daysInStage === null) return -1;
  return b.daysInStage - a.daysInStage;
}
