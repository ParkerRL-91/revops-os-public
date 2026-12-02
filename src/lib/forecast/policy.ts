/**
 * Forecast policy
 *
 * `FORECAST_POLICY_DEFAULTS` (re-exported from src/lib/config/registry.ts,
 * where the section's Zod schema lives) captures every hardcoded literal the
 * forecast engines use today (pipeline win-rate/time-to-close fallbacks,
 * contract term clamp bounds, the staffing planning horizon, the new-hire
 * ramp schedules used by the forecasted-revenue engine and the headcount
 * model, the quarterly NRR application cadence, and headcount role costs).
 * `getForecastPolicy(orgId)` resolves `orgConfig.forecast.policy` deep-merged
 * over these defaults via the existing `getOrgConfigSection` foundation, so
 * an org with no stored policy computes byte-identical numbers to before
 * this module existed (the backward-compatibility guarantee).
 *
 * Every engine takes the resolved policy as an optional parameter defaulted
 * to `FORECAST_POLICY_DEFAULTS`, so existing callers/tests compile and
 * compute unchanged.
 *
 * The schema lives in registry.ts, not here, to avoid a circular import:
 * this module's accessors need `getOrgConfigSection` from the registry, so
 * the registry cannot in turn import from this module at load time — the
 * same split the registry already uses for `stageClassification` (schema in
 * registry.ts, consumer logic in forecast/types.ts).
 */

import { db } from "@/lib/db";
import { appConfig } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import {
  getOrgConfigSection,
  FORECAST_POLICY_DEFAULTS,
  DEFAULT_FORECAST_STAGE_MAPPINGS as DEFAULT_STAGE_MAPPINGS,
  type ForecastPolicy,
  type StageMappingEntry,
} from "@/lib/config/registry";

export { FORECAST_POLICY_DEFAULTS, DEFAULT_STAGE_MAPPINGS };
export type { ForecastPolicy, StageMappingEntry };

// ─── Accessor ────────────────────────────────────────────────────

/**
 * Resolve `orgConfig.forecast.policy`, deep-merged over
 * `FORECAST_POLICY_DEFAULTS` via the shared config-registry accessor. Never
 * throws — a malformed/legacy stored shape falls back to the full defaults.
 */
export async function getForecastPolicy(orgId: string): Promise<ForecastPolicy> {
  const section = await getOrgConfigSection(orgId, "forecast");
  return section.policy;
}

/**
 * Resolve `orgConfig.forecast.stageMappings` for the given org. `{}` (the
 * default) means no consumer's behavior changes from today.
 */
export async function getStageMappings(orgId: string): Promise<Record<string, StageMappingEntry>> {
  const section = await getOrgConfigSection(orgId, "forecast");
  return section.stageMappings;
}

/**
 * Look up a stage's configured probability (0-1 fraction), if any.
 * Pure — used by the pipeline/cash engines as a fallback layer between a
 * deal's own probability and the policy's `defaultWinRate`.
 */
export function resolveStageProbability(
  stage: string,
  stageMappings: Record<string, StageMappingEntry> = DEFAULT_STAGE_MAPPINGS
): number | undefined {
  return stageMappings[stage]?.probability;
}

/**
 * Look up a stage's configured forecast category, if any.
 */
export function resolveStageCategory(
  stage: string,
  stageMappings: Record<string, StageMappingEntry> = DEFAULT_STAGE_MAPPINGS
): string | undefined {
  return stageMappings[stage]?.category;
}

/**
 * Resolve the effective contracted-NRR multiplier for a scenario, fixing
 * the pre-existing multi-tenant leak of a single GLOBAL `app_config.
 * contracted_nrr` row shared by every org.
 *
 * Fallback chain: per-scenario override (`forecast_scenarios.contractedNrr`)
 * -> org default (`orgConfig.forecast.contractedNrr`) -> legacy global
 * `app_config.contracted_nrr` row -> 1.0. A value a single-tenant install
 * set via the legacy route before this change still resolves to the same
 * number (no org default set, no scenario override set), while a
 * multi-tenant install can now set a distinct org default (or per-scenario
 * override) that no longer leaks to other orgs.
 */
export async function getEffectiveContractedNrr(
  orgId: string,
  scenarioContractedNrr: number | null | undefined
): Promise<number> {
  if (scenarioContractedNrr != null) return scenarioContractedNrr;

  const section = await getOrgConfigSection(orgId, "forecast");
  if (section.contractedNrr != null) return section.contractedNrr;

  const legacyRow = await db.query.appConfig.findFirst({
    where: eq(appConfig.key, "contracted_nrr"),
  });
  if (legacyRow?.value) {
    const parsed = parseFloat(legacyRow.value);
    if (!Number.isNaN(parsed)) return parsed;
  }

  return 1.0;
}
