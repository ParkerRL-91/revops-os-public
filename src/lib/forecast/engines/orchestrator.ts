import { db } from "@/lib/db";
import {
  forecastAssumptions,
  forecastPerformanceTargets,
  forecastStaffingPlans,
  forecastOutputs,
  forecastScenarios,
  forecastSegments,
} from "@/lib/db/forecast-schema";
import { appConfig } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { resolveBulkDeals } from "../resolver";
import { computeContractedRevenue } from "./contracted";
import { computePipelineRevenue } from "./pipeline";
import { computeForecastedRevenue } from "./forecasted";
import { applyNRRToOutputs, computeCumulativeCustomers } from "./arr";
import { computeCashFlow } from "./cash";
import { mergeOutputs, flattenOutputs, emptyOutput, monthRange, roundTo, addMonthsToKey } from "./utils";
import type { MonthlyOutput, ScenarioAssumptions, PerformanceTarget, StaffingPlan } from "../types";
import { getOrgConfigSection } from "@/lib/config/registry";
import { getForecastPolicy, getEffectiveContractedNrr } from "../policy";
import { resolveSeasonalityWeights } from "../drivers";
import { loadRoleOverrides } from "../role-overrides";

// The two additive `Record<string, number>` dimensions on MonthlyOutput,
// redistributed alongside NUMERIC_OUTPUT_FIELDS but
// excluded from NumericOutputKey (they're not `number`-valued).
type RecordDimensionKey = "bookingsByType" | "bookingsByRevenueCategory";

/** Numeric field keys of MonthlyOutput (excludes 'month'/'segment' strings and the two record dimensions). */
type NumericOutputKey = Exclude<keyof MonthlyOutput, "month" | "segment" | RecordDimensionKey>;

/**
 * All numeric fields of MonthlyOutput.
 * Used in the redistribution loop to avoid Object.entries() + typeof checks per iteration.
 */
const NUMERIC_OUTPUT_FIELDS: ReadonlyArray<NumericOutputKey> = [
  "revenueSoftware", "revenueServices", "revenueContracted", "revenuePipeline",
  "revenueForecasted", "revenueTotal",
  "arrContracted", "arrPipelineNew", "arrPipelineCumulative", "arrForecasted",
  "arrNrrChange", "arrTotal",
  "bookingsSoftware", "bookingsServices", "bookingsContracted", "bookingsPipeline",
  "bookingsForecasted", "bookingsTotal",
  "pipelineSoftware", "pipelineServices", "pipelineTotal",
  "cashContracted", "cashPipelineRenewal", "cashPipelineNewBusiness",
  "cashForecasted", "cashTotal",
  "totalCustomers", "newCustomers", "dealCount",
];

const RECORD_OUTPUT_FIELDS: readonly RecordDimensionKey[] = ["bookingsByType", "bookingsByRevenueCategory"];

/**
 * Add source numeric fields × factor into target (in-place).
 * Typed replacement for the (target as any)[key] pattern.
 */
function addNumericFields(
  target: MonthlyOutput,
  source: MonthlyOutput,
  factor: number
): void {
  for (const key of NUMERIC_OUTPUT_FIELDS) {
    target[key] = roundTo(target[key] + source[key] * factor, 2);
  }
  for (const key of RECORD_OUTPUT_FIELDS) {
    const merged = { ...(target[key] || {}) };
    for (const [k, v] of Object.entries(source[key] || {})) {
      merged[k] = roundTo((merged[k] || 0) + v * factor, 2);
    }
    target[key] = merged;
  }
}

export interface ComputeResult {
  outputs: MonthlyOutput[];
  summary: {
    totalRevenue: number;
    totalARR: number;
    totalBookings: number;
    totalCash: number;
    dealCount: number;
    monthsComputed: number;
  };
  computedAt: string;
}

/**
 * Full forecast computation orchestrator.
 * Runs all engines in sequence and persists outputs.
 */
export async function computeForecast(
  orgId: string,
  scenarioId: string
): Promise<ComputeResult> {
  const startTime = Date.now();

  // 1. Load scenario data + defined segments
  const [assumptionsRows, perfTargetsRows, staffingRows, segmentRows, scenarioRow] = await Promise.all([
    db
      .select()
      .from(forecastAssumptions)
      .where(eq(forecastAssumptions.scenarioId, scenarioId)),
    db
      .select()
      .from(forecastPerformanceTargets)
      .where(eq(forecastPerformanceTargets.scenarioId, scenarioId)),
    db
      .select()
      .from(forecastStaffingPlans)
      .where(eq(forecastStaffingPlans.scenarioId, scenarioId)),
    db
      .select({ key: forecastSegments.key })
      .from(forecastSegments)
      .where(eq(forecastSegments.orgId, orgId)),
    db
      .select({ contractedNrr: forecastScenarios.contractedNrr, seasonalityCurve: forecastScenarios.seasonalityCurve })
      .from(forecastScenarios)
      .where(eq(forecastScenarios.id, scenarioId)),
  ]);

  const definedSegmentKeys = segmentRows.map((s) => s.key);

  const assumptions: ScenarioAssumptions[] = assumptionsRows.map((a) => ({
    segmentKey: a.segmentKey,
    winRate: a.winRate,
    avgDealSize: a.avgDealSize,
    avgARR: a.avgARR,
    avgServiceRevenue: a.avgServiceRevenue,
    timeToClose: a.timeToClose,
    timeToCloseAdjusted: a.timeToCloseAdjusted,
    nrr: a.nrr,
  }));

  const perfTargets: PerformanceTarget[] = perfTargetsRows.map((t) => ({
    roleKey: t.roleKey,
    segmentKey: t.segmentKey,
    dealsPerMonth: t.dealsPerMonth,
    customersManaged: t.customersManaged,
  }));

  const staffingPlans: StaffingPlan[] = staffingRows.map((s) => ({
    roleKey: s.roleKey,
    segmentKey: s.segmentKey,
    headcountByMonth: (s.headcountByMonth || {}) as Record<string, number>,
  }));

  // 2. Resolve effective contracted NRR: per-scenario
  // override -> orgConfig.forecast.contractedNrr -> legacy global
  // app_config.contracted_nrr row -> 1.0. Fixes the pre-existing
  // multi-tenant leak of one GLOBAL app_config row shared by every org.
  const contractedNrr = await getEffectiveContractedNrr(orgId, scenarioRow[0]?.contractedNrr);

  // 2b. Resolve forecast engine policy. Defaults to
  // FORECAST_POLICY_DEFAULTS when unset — every engine below is then
  // bit-identical to its pre-existing hardcoded literals.
  const policy = await getForecastPolicy(orgId);

  // 2c. Resolve stage->probability/category mappings.
  // Defaults to {} when unset — never intercepts the resolver's field-mapping
  // fast-path (a deal's own probability), only fills the gap already left
  // by pipeline.ts/cash.ts's segment-win-rate fallback.
  const forecastConfig = await getOrgConfigSection(orgId, "forecast");
  const stageMappings = forecastConfig.stageMappings;

  // 2d. Resolve the scenario's named seasonality curve,
  // if any. Defaults to FLAT_SEASONALITY_WEIGHTS when the scenario has no
  // curve selected or the selected curve no longer exists in org config
  // Phase 1 of computeForecastedRevenue is then bit-identical to today's
  // unphased arithmetic.
  const seasonalityWeights = resolveSeasonalityWeights(
    scenarioRow[0]?.seasonalityCurve,
    forecastConfig.seasonalityCurves
  );

  // 2e. Resolve per-role ramp/cost overrides. Empty map
  // when no role has an override — computeForecastedRevenue then ramps every
  // role using policy.staffing.hireRampFactors exactly as before this change
  // existed.
  const roleOverrides = await loadRoleOverrides(orgId);

  // 3. Resolve CRM deals
  const deals = await resolveBulkDeals(orgId);

  // 3a. Resolve bookings taxonomy config. Defaults to
  // DEFAULT_BOOKINGS_CONFIG when unset — computeCashFlow's classification
  // is then bit-identical to the pre-existing hardcoded substring check.
  const bookingsConfig = await getOrgConfigSection(orgId, "bookingsConfig");

  // 3a-2. Resolve revenue-category config. Defaults to
  // DEFAULT_REVENUE_CATEGORIES_CONFIG when unset — contracted/pipeline's
  // classification is then bit-identical to their pre-existing hardcoded
  // substring checks (unified into one superset — see revenue-category.ts).
  const revenueCategoriesConfig = await getOrgConfigSection(orgId, "revenueCategoriesConfig");

  // 3b. Determine date range (5-year horizon from start of current LOCAL
  // year — `now.getFullYear()` is intentionally local, anchoring the window
  // to the server operator's own wall-clock year). Month-key arithmetic from
  // that anchor is UTC-safe pure integer math so it can't drift under a
  // different host TZ.
  const now = new Date();
  const startMonth = `${now.getFullYear() - 1}-01`;
  const endMonth = addMonthsToKey(`${now.getFullYear() + 4}-01`, 11);

  // 5. Run computation engines
  const contractedLayer = computeContractedRevenue(
    deals,
    startMonth,
    endMonth,
    contractedNrr,
    revenueCategoriesConfig,
    bookingsConfig,
    policy
  );
  const pipelineLayer = computePipelineRevenue(
    deals,
    assumptions,
    startMonth,
    endMonth,
    revenueCategoriesConfig,
    bookingsConfig,
    policy,
    stageMappings
  );
  const forecastedLayer = computeForecastedRevenue(
    assumptions,
    perfTargets,
    staffingPlans,
    startMonth,
    endMonth,
    now,
    policy,
    seasonalityWeights,
    roleOverrides
  );
  const cashLayer = computeCashFlow(deals, assumptions, startMonth, endMonth, bookingsConfig, policy, stageMappings);

  // 5. Merge all layers
  const combined = new Map<string, Map<string, MonthlyOutput>>();

  // Initialize all segment × month combinations
  const allSegments = new Set<string>();
  for (const map of [contractedLayer, pipelineLayer, forecastedLayer, cashLayer]) {
    for (const seg of map.keys()) allSegments.add(seg);
  }
  for (const segment of allSegments) {
    combined.set(segment, new Map());
    for (const month of monthRange(startMonth, endMonth)) {
      combined.get(segment)!.set(month, emptyOutput(month, segment));
    }
  }

  mergeOutputs(combined, contractedLayer);
  mergeOutputs(combined, pipelineLayer);
  mergeOutputs(combined, forecastedLayer);
  mergeOutputs(combined, cashLayer);

  // 5b. Redistribute "default" segment data to defined segments.
  // When deals lack a market_segment field mapping, contracted/pipeline/cash
  // engines bucket them under "default" while forecasted uses defined segment keys.
  // This causes per-segment views to miss contracted/pipeline/cash data.
  if (definedSegmentKeys.length > 0 && combined.has("default")) {
    const defaultData = combined.get("default")!;
    const hasNonZero = Array.from(defaultData.values()).some((o) =>
      Object.entries(o).some(([k, v]) => typeof v === "number" && k !== "month" && k !== "segment" && v !== 0)
    );

    if (hasNonZero) {
      const share = 1 / definedSegmentKeys.length;

      // Pre-ensure all defined segments have month entries (one pass per segment)
      for (const segKey of definedSegmentKeys) {
        if (!combined.has(segKey)) {
          combined.set(segKey, new Map());
          for (const month of monthRange(startMonth, endMonth)) {
            combined.get(segKey)!.set(month, emptyOutput(month, segKey));
          }
        }
      }

      // Inverted loop: iterate months once, distribute to all segments per month.
      // Uses pre-compiled NUMERIC_OUTPUT_FIELDS to avoid Object.entries() + typeof
      // checks per iteration, and addNumericFields() for typed in-place accumulation.
      for (const [month, defOut] of defaultData) {
        for (const segKey of definedSegmentKeys) {
          const segMap = combined.get(segKey)!;
          if (!segMap.has(month)) segMap.set(month, emptyOutput(month, segKey));
          addNumericFields(segMap.get(month)!, defOut, share);
        }
      }

      // Remove the "default" segment — its data has been distributed
      combined.delete("default");
    }
  }

  // 6. Apply NRR and cumulative calculations
  applyNRRToOutputs(combined, assumptions, startMonth, endMonth, policy);
  computeCumulativeCustomers(combined, startMonth, endMonth);

  // 7. Flatten to array
  const outputs = flattenOutputs(combined, startMonth, endMonth);

  // 8. Persist outputs
  await db
    .delete(forecastOutputs)
    .where(eq(forecastOutputs.scenarioId, scenarioId));

  // Insert in batches of 100
  const batchSize = 100;
  for (let i = 0; i < outputs.length; i += batchSize) {
    const batch = outputs.slice(i, i + batchSize);
    await db.insert(forecastOutputs).values(
      batch.map((o) => ({
        scenarioId,
        periodMonth: o.month,
        segmentKey: o.segment,
        revenueSoftware: o.revenueSoftware,
        revenueServices: o.revenueServices,
        revenueContracted: o.revenueContracted,
        revenuePipeline: o.revenuePipeline,
        revenueForecasted: o.revenueForecasted,
        revenueTotal: o.revenueTotal,
        arrContracted: o.arrContracted,
        arrPipelineNew: o.arrPipelineNew,
        arrPipelineCumulative: o.arrPipelineCumulative,
        arrForecasted: o.arrForecasted,
        arrNrrChange: o.arrNrrChange,
        arrTotal: o.arrTotal,
        bookingsSoftware: o.bookingsSoftware,
        bookingsServices: o.bookingsServices,
        bookingsTotal: o.bookingsTotal,
        pipelineSoftware: o.pipelineSoftware,
        pipelineServices: o.pipelineServices,
        pipelineTotal: o.pipelineTotal,
        cashContracted: o.cashContracted,
        cashPipelineRenewal: o.cashPipelineRenewal,
        cashPipelineNewBusiness: o.cashPipelineNewBusiness,
        cashForecasted: o.cashForecasted,
        cashTotal: o.cashTotal,
        totalCustomers: Math.round(o.totalCustomers),
        newCustomers: Math.round(o.newCustomers),
        dealCount: Math.round(o.dealCount),
      }))
    );
  }

  // 8b. Persist the per-layer bookings split. forecast_outputs is a columnar
  // table with no bookings_contracted/pipeline/forecasted columns and the
  // migration journal is frozen, so the split lives as JSON in app_config
  // (already the forecast module's config store — see contracted_nrr above).
  // The scenario GET route merges it back onto each output row.
  const bookingsLayerRows: Record<string, Record<string, [number, number, number]>> = {};
  for (const o of outputs) {
    if (!o.bookingsContracted && !o.bookingsPipeline && !o.bookingsForecasted) continue;
    (bookingsLayerRows[o.segment] ??= {})[o.month] = [
      o.bookingsContracted,
      o.bookingsPipeline,
      o.bookingsForecasted,
    ];
  }
  const bookingsLayerValue = JSON.stringify({ v: 1, rows: bookingsLayerRows });
  await db
    .insert(appConfig)
    .values({
      key: `forecast_bookings_layers_${scenarioId}`,
      value: bookingsLayerValue,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: appConfig.key,
      set: { value: bookingsLayerValue, updatedAt: new Date() },
    });

  // 9. Update scenario lastComputedAt
  await db
    .update(forecastScenarios)
    .set({ lastComputedAt: new Date(), updatedAt: new Date() })
    .where(eq(forecastScenarios.id, scenarioId));

  // 10. Compute summary
  const totalOutputs = outputs.filter((o) => o.segment === "_total");
  const summary = {
    totalRevenue: totalOutputs.reduce((s, o) => s + o.revenueTotal, 0),
    totalARR: totalOutputs[totalOutputs.length - 1]?.arrTotal || 0,
    totalBookings: totalOutputs.reduce((s, o) => s + o.bookingsTotal, 0),
    totalCash: totalOutputs.reduce((s, o) => s + o.cashTotal, 0),
    dealCount: deals.length,
    monthsComputed: monthRange(startMonth, endMonth).length,
  };

  const durationMs = Date.now() - startTime;
  console.log(
    `Forecast computed: ${deals.length} deals, ${summary.monthsComputed} months in ${durationMs}ms`
  );

  return {
    outputs,
    summary,
    computedAt: new Date().toISOString(),
  };
}
