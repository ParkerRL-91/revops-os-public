export type SnapshotOutputRow = { segmentKey: string; periodMonth: string } & Record<string, unknown>;
export type SnapshotAssumptionRow = { segmentKey: string } & Record<string, unknown>;

export type SnapshotRow = {
  id: string;
  scenarioId: string;
  label: string | null;
  createdAt: string;
  outputs: SnapshotOutputRow[];
  assumptions: SnapshotAssumptionRow[];
};

export type SnapshotComparisonEntry = {
  scenario: { name: string };
  outputs: SnapshotOutputRow[];
  assumptions: SnapshotAssumptionRow[];
};

export function buildSnapshotComparisonEntry(
  snapshot: SnapshotRow,
  scenarioName: string
): SnapshotComparisonEntry {
  const suffix = snapshot.label
    ? `snapshot: "${snapshot.label}"`
    : `snapshot: ${new Date(snapshot.createdAt).toLocaleDateString()}`;

  return {
    scenario: { name: `${scenarioName} (${suffix})` },
    outputs: snapshot.outputs ?? [],
    assumptions: snapshot.assumptions ?? [],
  };
}

// ─── Assumption diff vs. baseline ───────────
//
// A driver-by-driver, segment-by-segment diff of a scenario's assumptions
// against the org's baseline scenario — a Runway-style "what changed vs.
// baseline" overlay. Purely presentation: no storage change, no effect on
// any existing consumer, additive response key
// (`GET /api/forecast/scenarios/compare`'s `assumptionDiff`). Existing
// compare consumers that don't know this key simply never read it.

const DIFFABLE_DRIVER_FIELDS = [
  "winRate",
  "avgDealSize",
  "avgARR",
  "avgServiceRevenue",
  "timeToClose",
  "timeToCloseAdjusted",
  "nrr",
] as const;

export type DiffableDriverField = (typeof DIFFABLE_DRIVER_FIELDS)[number];

export interface AssumptionDriverDiff {
  driver: DiffableDriverField;
  baselineValue: number;
  scenarioValue: number;
  delta: number;
  /** Fractional change vs. baseline; null when baseline is exactly 0 (avoids a divide-by-zero). */
  percentChange: number | null;
}

export interface AssumptionSegmentDiff {
  segmentKey: string;
  drivers: AssumptionDriverDiff[];
}

export interface AssumptionDiffVsBaseline {
  baselineScenarioId: string;
  scenarioId: string;
  segments: AssumptionSegmentDiff[];
}

/**
 * Build a driver-by-driver, segment-by-segment diff of `scenarioAssumptions`
 * against `baselineAssumptions`. Segments present in only one side are
 * included with the other side's values defaulted to 0 (matching a scenario
 * simply not having configured that segment yet, rather than throwing).
 * A segment with every driver's delta at 0 still appears — "no differences"
 * is a valid, meaningful diff result, not an omission.
 */
export function buildAssumptionDiffVsBaseline(
  baselineScenarioId: string,
  scenarioId: string,
  baselineAssumptions: SnapshotAssumptionRow[],
  scenarioAssumptions: SnapshotAssumptionRow[]
): AssumptionDiffVsBaseline {
  const baselineBySegment = new Map(baselineAssumptions.map((a) => [a.segmentKey, a]));
  const scenarioBySegment = new Map(scenarioAssumptions.map((a) => [a.segmentKey, a]));
  const segmentKeys = Array.from(new Set([...baselineBySegment.keys(), ...scenarioBySegment.keys()])).sort();

  const segments: AssumptionSegmentDiff[] = segmentKeys.map((segmentKey) => {
    const baselineRow = baselineBySegment.get(segmentKey);
    const scenarioRow = scenarioBySegment.get(segmentKey);

    const drivers: AssumptionDriverDiff[] = DIFFABLE_DRIVER_FIELDS.map((driver) => {
      const baselineValue = toFiniteNumber(baselineRow?.[driver]);
      const scenarioValue = toFiniteNumber(scenarioRow?.[driver]);
      const delta = scenarioValue - baselineValue;
      const percentChange = baselineValue !== 0 ? delta / baselineValue : null;
      return { driver, baselineValue, scenarioValue, delta, percentChange };
    });

    return { segmentKey, drivers };
  });

  return { baselineScenarioId, scenarioId, segments };
}

function toFiniteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
