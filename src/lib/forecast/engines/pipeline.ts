import type { ForecastDeal, MonthlyOutput, ScenarioAssumptions } from "../types";
import { roundTo, monthRange, monthKeyUTC, addMonthsToKey, parseDateOnlyUTC } from "./utils";
import {
  classifyLineItem,
  getCategoryTreatment,
  splitNoLineItemAmount,
  type RevenueCategoriesConfigWithSplit,
} from "@/lib/bookings/revenue-category";
import { classifyDeal, type BookingsConfigForClassify } from "@/lib/bookings/classify";
import { DEFAULT_REVENUE_CATEGORIES_CONFIG, DEFAULT_BOOKINGS_CONFIG } from "@/lib/config/registry";
import { FORECAST_POLICY_DEFAULTS, DEFAULT_STAGE_MAPPINGS, resolveStageProbability, type ForecastPolicy, type StageMappingEntry } from "../policy";

/**
 * Compute pipeline revenue from open deals.
 * Revenue = deal amount × deal probability × market win rate.
 * Placed in expected close month.
 *
 * `revenueCategoriesConfig`/`bookingsConfig` are optional defaulted
 * parameters: with no config passed, they default to
 * `DEFAULT_REVENUE_CATEGORIES_CONFIG`/`DEFAULT_BOOKINGS_CONFIG`. The default
 * rules are a documented UNION of this engine's and contracted.ts's
 * pre-existing substring lists (this engine never checked "one-time"),
 * which is the intended drift elimination — see
 * revenue-category.test.ts. `noLineItemSplit.recurringShare` (default 0.8)
 * replaces the hardcoded 80/20 split below byte-for-byte.
 *
 * `policy`/`stageMappings` are optional defaulted parameters:
 * with none passed, `policy` defaults to
 * `FORECAST_POLICY_DEFAULTS` (whose `pipeline.defaultWinRate`/
 * `defaultTimeToCloseMonths` reproduce this engine's pre-existing 0.3/14
 * fallbacks bit-for-bit) and `stageMappings` defaults to `{}`, which never
 * intercepts the deal-probability fast-path — resolveStageProbability only
 * fills the gap already left when a deal carries no explicit probability of
 * its own, exactly like the segment win-rate fallback it sits alongside.
 */
export function computePipelineRevenue(
  deals: ForecastDeal[],
  assumptions: ScenarioAssumptions[],
  startMonth: string,
  endMonth: string,
  revenueCategoriesConfig: RevenueCategoriesConfigWithSplit = DEFAULT_REVENUE_CATEGORIES_CONFIG,
  bookingsConfig: BookingsConfigForClassify = DEFAULT_BOOKINGS_CONFIG,
  policy: ForecastPolicy = FORECAST_POLICY_DEFAULTS,
  stageMappings: Record<string, StageMappingEntry> = DEFAULT_STAGE_MAPPINGS
): Map<string, Map<string, Partial<MonthlyOutput>>> {
  const result = new Map<string, Map<string, Partial<MonthlyOutput>>>();
  const assumptionMap = new Map(assumptions.map((a) => [a.segmentKey, a]));

  const openDeals = deals.filter((d) => !d.isClosedWon && !d.isClosed);

  for (const deal of openDeals) {
    const segment = deal.marketSegment || "default";
    const segAssumptions = assumptionMap.get(segment);
    const winRate = segAssumptions?.winRate ?? policy.pipeline.defaultWinRate;

    // Determine close month
    let closeMonth: string;
    if (deal.closeDate) {
      closeMonth = monthKeyUTC(parseDateOnlyUTC(deal.closeDate));
    } else {
      // Use adjusted time-to-close from assumptions
      const ttc = segAssumptions?.timeToCloseAdjusted ?? policy.pipeline.defaultTimeToCloseMonths;
      closeMonth = addMonthsToKey(monthKeyUTC(new Date()), ttc);
    }

    if (closeMonth < startMonth || closeMonth > endMonth) continue;

    // Use deal probability when set, otherwise a configured stage mapping,
    // otherwise fall back to segment win rate. Don't double-apply: use
    // whichever is most specific.
    const stageProbability = resolveStageProbability(deal.dealStage, stageMappings);
    const weight = deal.dealProbability > 0
      ? Math.min(deal.dealProbability / 100, 1) // deal-level probability (clamped 0-1)
      : stageProbability ?? winRate; // stage mapping, else segment assumption

    // Split into software/service via the shared classifier
    // replacing the substring check that used to be hand-rolled
    // here.
    let softwareValue = deal.dealARR || 0;
    let serviceValue = 0;
    const categoryValue: Record<string, number> = {};

    if (deal.lineItems.length > 0) {
      softwareValue = 0;
      serviceValue = 0;
      for (const li of deal.lineItems) {
        const categoryKey = classifyLineItem(
          { product_type: li.productType },
          revenueCategoriesConfig
        );
        const treatment = getCategoryTreatment(categoryKey, revenueCategoriesConfig.categories);
        const isService = treatment === "one_time";
        const value = li.annualContractValue || li.price * li.quantity;
        if (isService) {
          serviceValue += value;
        } else {
          softwareValue += value;
        }
        categoryValue[categoryKey] = (categoryValue[categoryKey] || 0) + value;
      }
    } else if (softwareValue === 0 && deal.dealAmount > 0) {
      const split = splitNoLineItemAmount(deal.dealAmount, revenueCategoriesConfig.noLineItemSplit);
      softwareValue = split.recurring;
      serviceValue = split.oneTime;
      categoryValue.software = split.recurring;
      categoryValue.services = split.oneTime;
    } else {
      // dealARR used as-is (no line items, and dealARR was already nonzero
      // above) — matches legacy behavior of treating the whole ARR value as
      // software/recurring.
      categoryValue.software = softwareValue;
    }

    const weightedSoftware = roundTo(softwareValue * weight, 2);
    const weightedService = roundTo(serviceValue * weight, 2);
    const weightedARR = roundTo(softwareValue * weight, 2);

    if (!result.has(segment)) result.set(segment, new Map());
    const segMap = result.get(segment)!;
    if (!segMap.has(closeMonth)) segMap.set(closeMonth, {});
    const out = segMap.get(closeMonth)!;

    // Pipeline values (unweighted)
    out.pipelineSoftware = roundTo((out.pipelineSoftware || 0) + softwareValue, 2);
    out.pipelineServices = roundTo((out.pipelineServices || 0) + serviceValue, 2);
    out.pipelineTotal = roundTo((out.pipelineTotal || 0) + softwareValue + serviceValue, 2);

    // Revenue (weighted)
    out.revenuePipeline = roundTo(
      (out.revenuePipeline || 0) + weightedSoftware / 12 + weightedService,
      2
    );
    out.revenueTotal = roundTo(
      (out.revenueTotal || 0) + weightedSoftware / 12 + weightedService,
      2
    );

    // ARR (weighted new ARR in close month)
    out.arrPipelineNew = roundTo((out.arrPipelineNew || 0) + weightedARR, 2);

    // Bookings (weighted)
    out.bookingsSoftware = roundTo((out.bookingsSoftware || 0) + weightedSoftware, 2);
    out.bookingsServices = roundTo((out.bookingsServices || 0) + weightedService, 2);
    out.bookingsPipeline = roundTo(
      (out.bookingsPipeline || 0) + weightedSoftware + weightedService,
      2
    );
    out.bookingsTotal = roundTo(
      (out.bookingsTotal || 0) + weightedSoftware + weightedService,
      2
    );

    // ── Bookings by type / revenue category ──
    // Weighted per-category value applied directly (categoryValue is already
    // in the same native/unweighted basis as softwareValue/serviceValue), so
    // the category split reconciles to weightedSoftware + weightedService
    // exactly like bookingsSoftware/bookingsServices already do.
    const bookingType = classifyDeal({ dealtype: deal.dealType }, bookingsConfig);
    out.bookingsByType = { ...out.bookingsByType };
    const weightedTotal = weightedSoftware + weightedService;
    out.bookingsByType[bookingType] = roundTo((out.bookingsByType[bookingType] || 0) + weightedTotal, 2);

    out.bookingsByRevenueCategory = { ...out.bookingsByRevenueCategory };
    for (const [categoryKey, value] of Object.entries(categoryValue)) {
      const weightedValue = roundTo(value * weight, 2);
      out.bookingsByRevenueCategory[categoryKey] = roundTo(
        (out.bookingsByRevenueCategory[categoryKey] || 0) + weightedValue,
        2
      );
    }

    out.dealCount = (out.dealCount || 0) + 1;
  }

  // Compute cumulative pipeline ARR
  const months = monthRange(startMonth, endMonth);
  for (const [segment, segMap] of result) {
    let cumulativeARR = 0;
    for (const month of months) {
      const out = segMap.get(month);
      if (out) {
        cumulativeARR += out.arrPipelineNew || 0;
        out.arrPipelineCumulative = roundTo(cumulativeARR, 2);
      }
    }
  }

  return result;
}
