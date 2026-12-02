import type { ForecastDeal, MonthlyOutput, ScenarioAssumptions } from "../types";
import { roundTo, monthKeyUTC, addMonthsToKey, parseDateOnlyUTC } from "./utils";
import { classifyDeal, type BookingsConfigForClassify } from "@/lib/bookings/classify";
import { DEFAULT_BOOKINGS_CONFIG } from "@/lib/config/registry";
import { FORECAST_POLICY_DEFAULTS, DEFAULT_STAGE_MAPPINGS, resolveStageProbability, type ForecastPolicy, type StageMappingEntry } from "../policy";

/**
 * Compute cash flow projections based on billing terms.
 * Contracted: from closed-won deals using billing schedule.
 * Pipeline: probability-weighted, split by new business vs renewal.
 *
 * `bookingsConfig` is an optional defaulted parameter:
 * with no config passed, it defaults to `DEFAULT_BOOKINGS_CONFIG`, whose one
 * rule reproduces the legacy `dealType.toLowerCase().includes("renewal")`
 * substring check bit-for-bit — existing callers and tests compile and
 * compute unchanged.
 *
 * `policy`/`stageMappings` are optional defaulted parameters
 * — see pipeline.ts's computePipelineRevenue for the identical
 * fallback semantics (deal probability -> stage mapping -> segment win
 * rate -> policy default).
 */
export function computeCashFlow(
  deals: ForecastDeal[],
  assumptions: ScenarioAssumptions[],
  startMonth: string,
  endMonth: string,
  bookingsConfig: BookingsConfigForClassify = DEFAULT_BOOKINGS_CONFIG,
  policy: ForecastPolicy = FORECAST_POLICY_DEFAULTS,
  stageMappings: Record<string, StageMappingEntry> = DEFAULT_STAGE_MAPPINGS
): Map<string, Map<string, Partial<MonthlyOutput>>> {
  const result = new Map<string, Map<string, Partial<MonthlyOutput>>>();
  const assumptionMap = new Map(assumptions.map((a) => [a.segmentKey, a]));

  for (const deal of deals) {
    if (!deal.closeDate) continue;

    const segment = deal.marketSegment || "default";
    const isWon = deal.isClosedWon;
    const isOpen = !deal.isClosedWon && !deal.isClosed;
    if (!isWon && !isOpen) continue;

    const segAssumptions = assumptionMap.get(segment);
    const winRate = segAssumptions?.winRate ?? policy.pipeline.defaultWinRate;
    // Use deal probability when set, otherwise a configured stage mapping,
    // otherwise fall back to segment win rate. Don't double-apply: use
    // whichever is most specific.
    const stageProbability = resolveStageProbability(deal.dealStage, stageMappings);
    const probability = isWon
      ? 1
      : deal.dealProbability > 0
        ? Math.min(deal.dealProbability / 100, 1)
        : stageProbability ?? winRate;

    const fxRate = deal.exchangeRate || 1;
    const dealAmountHomeCurrency = deal.dealAmountHomeCurrency || roundTo(deal.dealAmount * fxRate, 2);
    const tcv = dealAmountHomeCurrency || roundTo(deal.dealARR * fxRate, 2) || 0;
    if (tcv <= 0) continue;

    const closeDate = parseDateOnlyUTC(deal.closeDate);
    const dealCash = roundTo(tcv * probability, 2);

    // Determine billing schedule per line item, weighted by its share of TCV,
    // mirroring contracted.ts's approach of iterating the full line item array.
    const lineItemSchedules: { amount: number; paymentsCount: number; paymentInterval: number; billingStart: Date }[] = [];

    if (deal.lineItems.length > 0) {
      const totalLineItemValue = deal.lineItems.reduce(
        (sum, li) => sum + (li.totalContractValue || li.price * li.quantity),
        0
      );

      for (const li of deal.lineItems) {
        const liValue = li.totalContractValue || li.price * li.quantity;
        const share = totalLineItemValue > 0 ? liValue / totalLineItemValue : 1 / deal.lineItems.length;
        const billingTerms = li.billingTerms || "";

        let paymentsCount = 1;
        let paymentInterval = 12; // months between payments

        if (billingTerms.includes("P1M") || billingTerms.toLowerCase().includes("monthly")) {
          paymentsCount = 12;
          paymentInterval = 1;
        } else if (billingTerms.includes("P3M") || billingTerms.toLowerCase().includes("quarterly")) {
          paymentsCount = 4;
          paymentInterval = 3;
        } else {
          // Default: annual (one payment)
          paymentsCount = 1;
          paymentInterval = 12;
        }

        const billingStart = li.billingStartDate ? parseDateOnlyUTC(li.billingStartDate) : closeDate;

        lineItemSchedules.push({
          amount: roundTo(dealCash * share, 2),
          paymentsCount,
          paymentInterval,
          billingStart,
        });
      }
    } else {
      lineItemSchedules.push({
        amount: dealCash,
        paymentsCount: 1,
        paymentInterval: 12,
        billingStart: closeDate,
      });
    }

    // Generate combined payment schedule across all line items
    for (const schedule of lineItemSchedules) {
      const paymentAmount = roundTo(schedule.amount / schedule.paymentsCount, 2);
      const billingStartMonth = monthKeyUTC(schedule.billingStart);

      for (let i = 0; i < schedule.paymentsCount; i++) {
        const month = addMonthsToKey(billingStartMonth, i * schedule.paymentInterval);
        if (month < startMonth || month > endMonth) continue;

        if (!result.has(segment)) result.set(segment, new Map());
        const segMap = result.get(segment)!;
        if (!segMap.has(month)) segMap.set(month, {});
        const out = segMap.get(month)!;

        if (isWon) {
          out.cashContracted = roundTo((out.cashContracted || 0) + paymentAmount, 2);
        } else {
          const bookingType = classifyDeal({ dealtype: deal.dealType }, bookingsConfig);
          const isRenewal = bookingType === "renewal";
          if (isRenewal) {
            out.cashPipelineRenewal = roundTo((out.cashPipelineRenewal || 0) + paymentAmount, 2);
          } else {
            out.cashPipelineNewBusiness = roundTo((out.cashPipelineNewBusiness || 0) + paymentAmount, 2);
          }
        }

        out.cashTotal = roundTo(
          (out.cashContracted || 0) +
          (out.cashPipelineRenewal || 0) +
          (out.cashPipelineNewBusiness || 0) +
          (out.cashForecasted || 0),
          2
        );
      }
    }
  }

  return result;
}
