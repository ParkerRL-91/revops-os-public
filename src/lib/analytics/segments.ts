/**
 * Segment Engine
 *
 * Classifies deals (or, since, any object type) into
 * user-defined segments (e.g., SMB / Mid-Market / Enterprise) and computes
 * key metrics broken out by segment.
 *
 * Segment definitions come from the segment_definitions table.
 * Each legacy definition specifies:
 *   - field: HubSpot property name (e.g., "amount", "territory")
 *   - operator: "lt" | "gte" | "eq" | "between"
 *   - value: threshold string; for "between" use "min:max"
 *
 * A segment can also carry an optional `rules` FilterGroup (compound AND/OR
 * conditions over any property, reusing the shared rules module — see
 * src/lib/rules) and an optional `objectType` (defaults to "deals").
 * `getEffectiveSegmentRules` synthesizes a FilterGroup from the legacy
 * field/operator/value shape when `rules` is absent, so every pre-existing
 * segment classifies via the EXACT legacy fast path (`classifyDeal`'s
 * switch statement, unchanged) rather than a re-implementation on top of the
 * shared evaluator, which does not support the legacy "between" semantics
 * (`>= min && < max`) as a single operator.
 *
 * Usage:
 *   classifyDeal(deal, segmentDefs) -> segment name or null
 *   computeBySegment(orgId, segmentDefs, opts) -> metrics per segment
 */

import { client } from "@/lib/db";
import { evaluateInMemory, type FilterGroup } from "@/lib/rules";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

// ─── Types ──────────────────────────────────────────────────────

export interface SegmentDefinition {
  id: string;
  name: string;
  type: "segment" | "territory" | string;
  field: string;
  operator: "lt" | "gte" | "eq" | "between";
  value: string;
  displayOrder: number;
  color: string;
  /** NULL/absent = "deals" — every pre-existing definition's only object. */
  objectType?: string | null;
  /** NULL/absent = synthesize from field/operator/value (legacy fast path). */
  rules?: FilterGroup | null;
  description?: string | null;
  /** NULL/absent = "active". */
  status?: string | null;
}

/**
 * NULL/absent `rules` synthesizes a single-leaf FilterGroup from the legacy
 * field/operator/value shape, using the shared rules module's operator names
 * where they match 1:1 (eq -> eq, gte -> gte, lt -> lt). The legacy "between"
 * operator has no shared-module equivalent (it is `>= min && < max`, not a
 * single leaf condition), so it is left as a marker leaf with the combined
 * "min:max" value; classification for a "between" definition with no
 * explicit `rules` continues to run through `classifyDeal`'s legacy switch,
 * never through `evaluateInMemory` — see `classifyDealEffective` below. This
 * function exists so callers that only need "does this definition have an
 * explicit compound rule" (e.g. the field picker, the settings UI) have one
 * place to ask, matching the getEffectiveFieldMappings/getCategoryConfig
 * defaults-merge pattern used across the registry.
 */
export function getEffectiveSegmentRules(def: SegmentDefinition): FilterGroup {
  if (def.rules) return def.rules;
  if (def.operator === "between") {
    // No shared-module equivalent; synthesized for informational/preview
    // purposes only (e.g. describing the rule in a picker) — actual
    // classification for a between-operator legacy row never calls this.
    const [min, max] = def.value.split(":");
    return {
      match: "all",
      rules: [
        { field: def.field, operator: "gte", value: min },
        { field: def.field, operator: "lt", value: max },
      ],
    };
  }
  return {
    match: "all",
    rules: [{ field: def.field, operator: def.operator, value: def.value }],
  };
}

/** NULL/absent `objectType` resolves to "deals" — today's only object. */
export function getEffectiveObjectType(def: Pick<SegmentDefinition, "objectType">): string {
  return def.objectType ?? "deals";
}

export interface SegmentMetrics {
  name: string;
  color: string;
  dealCount: number;
  winRate: number;
  avgCycleDays: number;
  avgAcv: number;
  pipelineCoverage: number; // weighted pipeline / quota approximation
  totalPipeline: number;
  wonCount: number;
  lostCount: number;
  openCount: number;
}

export interface BySegmentResult {
  segments: SegmentMetrics[];
}

// ─── Classification ─────────────────────────────────────────────

/**
 * Classify a single deal into a segment.
 * Returns the first matching segment name, or null if no match.
 * Definitions should be sorted by displayOrder so priority is deterministic.
 */
export function classifyDeal(
  dealProperties: Record<string, unknown>,
  segmentDefs: SegmentDefinition[]
): string | null {
  for (const def of segmentDefs) {
    const raw = dealProperties[def.field];
    if (raw === undefined || raw === null || raw === "") continue;

    const dealValue = typeof raw === "number" ? raw : parseFloat(String(raw));
    const isNumeric = !isNaN(dealValue);

    switch (def.operator) {
      case "lt":
        if (isNumeric && dealValue < parseFloat(def.value)) return def.name;
        break;
      case "gte":
        if (isNumeric && dealValue >= parseFloat(def.value)) return def.name;
        break;
      case "eq":
        // String equality (case-insensitive) for field-value matching (e.g., territory)
        if (String(raw).toLowerCase() === def.value.toLowerCase()) return def.name;
        break;
      case "between": {
        const parts = def.value.split(":");
        if (parts.length === 2 && isNumeric) {
          const min = parseFloat(parts[0]);
          const max = parseFloat(parts[1]);
          if (dealValue >= min && dealValue < max) return def.name;
        }
        break;
      }
    }
  }
  return null;
}

/**
 * Classify a record into a segment, honoring an explicit compound `rules`
 * FilterGroup when a definition has one, and falling back to the legacy
 * `classifyDeal` fast path (unchanged) for every definition with `rules`
 * absent/NULL — the backward-compatibility guarantee for this
 * task. Definitions should be sorted by displayOrder so priority is
 * deterministic, exactly as `classifyDeal` requires.
 */
export function classifyDealEffective(
  properties: Record<string, unknown>,
  segmentDefs: SegmentDefinition[]
): string | null {
  const hasCompoundRules = segmentDefs.some((def) => def.rules);
  if (!hasCompoundRules) return classifyDeal(properties, segmentDefs);

  for (const def of segmentDefs) {
    if (def.rules) {
      if (evaluateInMemory(properties, def.rules)) return def.name;
      continue;
    }
    const single = classifyDeal(properties, [def]);
    if (single) return single;
  }
  return null;
}

// ─── Compute Metrics by Segment ─────────────────────────────────

export interface ComputeBySegmentInput {
  orgId: string;
  segmentDefs: SegmentDefinition[];
  /** Date range for closed deals (win rate / cycle). Defaults to last 12 months */
  startDate?: string;
  endDate?: string;
  pipeline?: string;
  owner?: string;
}

export async function computeBySegment(
  input: ComputeBySegmentInput
): Promise<BySegmentResult> {
  const { orgId, segmentDefs } = input;
  if (segmentDefs.length === 0) return { segments: [] };

  // Every pre-existing definition has objectType NULL -> "deals", so an org
  // with no non-deal dimensions queries the exact same object_type = 'deals'
  // as before this change. A mixed set of definitions (some deals, some not)
  // still resolves consistently because segment definitions of a given
  // `type` (segment/territory/custom) are always defined over one object.
  const objectType = getEffectiveObjectType(segmentDefs[0]);

  const defaultEnd = new Date();
  const defaultStart = new Date(defaultEnd.getTime() - 365 * 24 * 60 * 60 * 1000);
  const startDate = input.startDate ?? defaultStart.toISOString().slice(0, 10);
  const endDate = input.endDate ?? defaultEnd.toISOString().slice(0, 10);

  // Build optional extra filters
  const params: (string | null)[] = [orgId, objectType];
  let extraWhere = "";
  let paramIdx = 3;
  if (input.pipeline) {
    extraWhere += ` AND properties->>'pipeline' = $${paramIdx}`;
    params.push(input.pipeline);
    paramIdx++;
  }
  if (input.owner) {
    extraWhere += ` AND properties->>'hubspot_owner_id' = $${paramIdx}`;
    params.push(input.owner);
    paramIdx++;
  }

  // Fetch all deals (both open and closed within date range for complete picture)
  const rows = await client.unsafe<
    Array<{
      properties: Record<string, unknown>;
      is_closed: string | null;
      is_closed_won: string | null;
      amount: string | null;
      close_date: string | null;
      create_date: string | null;
    }>
  >(
    `SELECT
      properties,
      properties->>'hs_is_closed' AS is_closed,
      properties->>'hs_is_closed_won' AS is_closed_won,
      (${dealAmountHomeCurrencySql()})::text AS amount,
      properties->>'closedate' AS close_date,
      properties->>'createdate' AS create_date
    FROM crm_objects
    WHERE org_id = $1
      AND object_type = $2
      ${extraWhere}`,
    params
  );

  // Aggregate per segment
  const segMap: Record<
    string,
    {
      color: string;
      deals: number;
      won: number;
      lost: number;
      open: number;
      totalAmountWon: number;
      totalAmountOpen: number;
      totalCycleDays: number;
      cycleDealCount: number;
    }
  > = {};

  // Initialize buckets for each segment
  for (const def of segmentDefs) {
    segMap[def.name] = {
      color: def.color,
      deals: 0,
      won: 0,
      lost: 0,
      open: 0,
      totalAmountWon: 0,
      totalAmountOpen: 0,
      totalCycleDays: 0,
      cycleDealCount: 0,
    };
  }

  for (const row of rows) {
    const segName = classifyDealEffective(row.properties, segmentDefs);
    if (!segName || !segMap[segName]) continue;

    const bucket = segMap[segName];
    bucket.deals++;

    const isClosed = row.is_closed === "true";
    const isWon = row.is_closed_won === "true";
    const amount = parseFloat(row.amount ?? "0") || 0;

    // Filter closed deals to the date range for win rate accuracy
    const closeDate = row.close_date ? new Date(row.close_date) : null;
    const inDateRange =
      closeDate &&
      closeDate >= new Date(startDate) &&
      closeDate <= new Date(endDate);

    if (isClosed && inDateRange) {
      if (isWon) {
        bucket.won++;
        bucket.totalAmountWon += amount;
        // Cycle time
        if (row.create_date) {
          const created = new Date(row.create_date);
          const days = (closeDate!.getTime() - created.getTime()) / (1000 * 60 * 60 * 24);
          if (days >= 0) {
            bucket.totalCycleDays += days;
            bucket.cycleDealCount++;
          }
        }
      } else {
        bucket.lost++;
      }
    } else if (!isClosed) {
      bucket.open++;
      bucket.totalAmountOpen += amount;
    }
  }

  const segments: SegmentMetrics[] = segmentDefs
    .filter((def) => segMap[def.name])
    .map((def) => {
      const b = segMap[def.name];
      const totalClosed = b.won + b.lost;
      return {
        name: def.name,
        color: b.color,
        dealCount: b.deals,
        winRate: totalClosed > 0 ? b.won / totalClosed : 0,
        avgCycleDays:
          b.cycleDealCount > 0 ? Math.round(b.totalCycleDays / b.cycleDealCount) : 0,
        avgAcv: b.won > 0 ? Math.round(b.totalAmountWon / b.won) : 0,
        pipelineCoverage: 0, // caller can compute from quota data if needed
        totalPipeline: Math.round(b.totalAmountOpen),
        wonCount: b.won,
        lostCount: b.lost,
        openCount: b.open,
      };
    });

  return { segments };
}
