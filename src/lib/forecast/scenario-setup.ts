/**
 * Scenario setup step model
 *
 * The single source of truth for "how far along is this scenario's setup?"
 * consumed by BOTH the guided setup wizard and the inline hint banner. Kept
 * pure (no drizzle/`db`, no `Date.now()`) so it is unit-testable per the project's
 * "transformers require tests" rule; the route (`/api/forecast/scenarios/:id/
 * setup`) does the org-scoped reads and hands the raw counts/rows here.
 *
 * Trust-gap this encodes: creating a scenario auto-seeds segments, roles, and
 * per-segment assumptions (with defaults) but NOT a staffing plan, and the
 * forecasted-revenue layer is `running headcount × deals-per-month`. So a
 * scenario's assumptions do nothing to the forecast until a role has headcount
 * behind it. The gate steps (create → staffing → compute) are exactly the ones
 * required for a meaningful, non-zero, computed forecast; `stale` catches the
 * follow-on trap of changing a number without re-running the model.
 */

export type ScenarioSetupStepKey =
  | "create"
  | "assumptions"
  | "staffing"
  | "compute"
  | "compare";

export interface ScenarioSetupStep {
  key: ScenarioSetupStepKey;
  /** Short imperative step label (wizard heading / hint title). */
  label: string;
  /** Full-sentence explanation of what this step does and why it matters. */
  hint: string;
  /** Deep link to where this step is done — always carries ?mode=scenarios. */
  href: string;
  /** True once this step's completion predicate is satisfied. */
  done: boolean;
  /** A hard gate: the scenario cannot produce a meaningful computed forecast until it is done. */
  gate: boolean;
}

export interface ScenarioSetupState {
  steps: ScenarioSetupStep[];
  /** First step (in order) that is not yet done, or null when every step is done. */
  currentStepKey: ScenarioSetupStepKey | null;
  /** 1-based position of currentStepKey among all steps; equals totalSteps when all done. */
  currentStepNumber: number;
  /** Total number of steps (gate and non-gate). */
  totalSteps: number;
  /** Count of steps (gate and non-gate) that are done. */
  doneCount: number;
  /** True when every GATE step is done — i.e. the scenario has a meaningful computed forecast. */
  complete: boolean;
  /**
   * True when the scenario has been computed but its inputs changed afterward,
   * so the stored outputs no longer reflect the current configuration.
   */
  stale: boolean;
}

export interface ScenarioSetupInputs {
  /** The active scenario, or null when none exists yet. */
  scenario: {
    id: string;
    lastComputedAt: string | null;
    /** Scenario row's own updatedAt, folded into staleness detection. */
    updatedAt?: string | null;
  } | null;
  /** Org-level market segment count. */
  segmentCount: number;
  /** Org-level sales role count. */
  roleCount: number;
  /** Per-scenario assumption row count. */
  assumptionCount: number;
  /** Per-scenario staffing plans — only headcountByMonth is read. */
  staffing: { headcountByMonth: Record<string, number> }[];
  /** True when at least one forecast_outputs row exists for the scenario. */
  hasOutputs: boolean;
  /** Non-archived scenario count for the org (a comparison needs ≥2). */
  activeScenarioCount: number;
  /**
   * Most recent updatedAt across the scenario's setup inputs (assumptions,
   * staffing, performance targets, and the scenario row). Null when unknown;
   * used only for staleness detection.
   */
  latestConfigChangeAt?: string | null;
}

const SCENARIO_MODE = "?mode=scenarios";

/** True when any role×segment plan has a positive headcount in any month. */
export function hasPositiveStaffing(
  staffing: { headcountByMonth: Record<string, number> }[]
): boolean {
  return staffing.some((plan) =>
    Object.values(plan.headcountByMonth ?? {}).some((v) => Number(v) > 0)
  );
}

/**
 * Static step metadata (label/hint/href/gate). `done` is filled per-scenario by
 * computeScenarioSetupState — this array is only the copy + ordering + gating.
 */
export const SCENARIO_SETUP_STEPS: ReadonlyArray<
  Omit<ScenarioSetupStep, "done">
> = [
  {
    key: "create",
    label: "Create a scenario",
    hint: "Name a scenario so you can model its revenue, ARR, and cash flow.",
    href: `/forecast${SCENARIO_MODE}`,
    gate: true,
  },
  {
    key: "assumptions",
    label: "Set your market assumptions",
    hint: "Set the win rate, average deal size, and net revenue retention for each market segment.",
    href: `/forecast/assumptions${SCENARIO_MODE}`,
    gate: false,
  },
  {
    key: "staffing",
    label: "Add a staffing plan",
    hint: "Your assumptions only move the forecast once a sales role has headcount behind it.",
    href: `/forecast/staffing${SCENARIO_MODE}`,
    gate: true,
  },
  {
    key: "compute",
    label: "Compute the forecast",
    hint: "Run the model to turn your assumptions and staffing plan into monthly projections.",
    href: `/forecast${SCENARIO_MODE}`,
    gate: true,
  },
  {
    key: "compare",
    label: "Compare against your baseline",
    hint: "See how this scenario's projections differ from your baseline plan.",
    href: `/forecast/compare${SCENARIO_MODE}`,
    gate: false,
  },
];

function isStepDone(
  key: ScenarioSetupStepKey,
  inputs: ScenarioSetupInputs
): boolean {
  switch (key) {
    case "create":
      return inputs.scenario !== null;
    case "assumptions":
      return (
        inputs.scenario !== null &&
        inputs.segmentCount > 0 &&
        inputs.roleCount > 0 &&
        inputs.assumptionCount > 0
      );
    case "staffing":
      return inputs.scenario !== null && hasPositiveStaffing(inputs.staffing);
    case "compute":
      return (
        inputs.scenario !== null &&
        inputs.hasOutputs &&
        inputs.scenario.lastComputedAt !== null
      );
    case "compare":
      return inputs.activeScenarioCount >= 2;
  }
}

function isStale(inputs: ScenarioSetupInputs): boolean {
  const computedAt = inputs.scenario?.lastComputedAt;
  if (!computedAt || !inputs.hasOutputs) return false;
  const changedAt = inputs.latestConfigChangeAt;
  if (!changedAt) return false;
  const computedMs = new Date(computedAt).getTime();
  const changedMs = new Date(changedAt).getTime();
  if (Number.isNaN(computedMs) || Number.isNaN(changedMs)) return false;
  return changedMs > computedMs;
}

/**
 * Compose the scenario setup state from raw, already-org-scoped reads. Pure.
 */
export function computeScenarioSetupState(
  inputs: ScenarioSetupInputs
): ScenarioSetupState {
  const steps: ScenarioSetupStep[] = SCENARIO_SETUP_STEPS.map((meta) => ({
    ...meta,
    done: isStepDone(meta.key, inputs),
  }));

  const totalSteps = steps.length;
  const doneCount = steps.filter((s) => s.done).length;
  const firstIncomplete = steps.find((s) => !s.done) ?? null;
  const currentStepKey = firstIncomplete?.key ?? null;
  const currentStepNumber = firstIncomplete
    ? steps.indexOf(firstIncomplete) + 1
    : totalSteps;

  const complete = steps.filter((s) => s.gate).every((s) => s.done);

  return {
    steps,
    currentStepKey,
    currentStepNumber,
    totalSteps,
    doneCount,
    complete,
    stale: isStale(inputs),
  };
}

// ─── Markets and roles added or renamed in the guide ─────

/** The key the segments and roles routes would store, so a collision is checked against what is saved. */
export function storedKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
}

/** A key for a new market or role that no existing or pending key uses; keys never change after creation. */
export function uniqueKey(name: string, taken: Iterable<string>, fallback: string): string {
  const used = new Set(taken);
  const base = storedKey(name) || fallback;
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}_${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** Why a list of market or role names cannot be saved: blank names and names used twice, ignoring case. */
export function nameProblems(names: string[], what: "market" | "role"): string[] {
  const problems: string[] = [];
  const seen = new Map<string, number>();
  names.forEach((raw, i) => {
    const name = raw.trim();
    if (!name) {
      problems.push(`The ${what} in row ${i + 1} needs a name.`);
      return;
    }
    const lower = name.toLowerCase();
    seen.set(lower, (seen.get(lower) ?? 0) + 1);
    if (seen.get(lower) === 2) problems.push(`Two ${what}s are named "${name}"; give each a different name.`);
  });
  return problems;
}

export interface PerformanceTarget {
  roleKey: string;
  segmentKey: string;
  dealsPerMonth: number;
}

/**
 * Targets for a market added in the guide: each role closes in it what it closes in the first existing
 * market, so the new market forecasts at once instead of contributing nothing until targets are set.
 */
export function targetsForNewMarket(
  targets: PerformanceTarget[],
  roleKeys: string[],
  newMarketKey: string,
  sourceMarketKey: string | null,
): PerformanceTarget[] {
  return roleKeys.map((roleKey) => ({
    roleKey,
    segmentKey: newMarketKey,
    dealsPerMonth: targets.find((t) => t.roleKey === roleKey && t.segmentKey === sourceMarketKey)?.dealsPerMonth ?? 0,
  }));
}

/** Targets for a role added in the guide: the deals per month the user entered, in every market. */
export function targetsForNewRole(marketKeys: string[], roleKey: string, dealsPerMonth: number): PerformanceTarget[] {
  return marketKeys.map((segmentKey) => ({ roleKey, segmentKey, dealsPerMonth }));
}

/** Adds targets, replacing any existing target for the same role and market. */
export function mergeTargets(existing: PerformanceTarget[], added: PerformanceTarget[]): PerformanceTarget[] {
  const keyOf = (t: PerformanceTarget) => `${t.roleKey}\u0000${t.segmentKey}`;
  const addedKeys = new Set(added.map(keyOf));
  return [...existing.filter((t) => !addedKeys.has(keyOf(t))), ...added];
}
