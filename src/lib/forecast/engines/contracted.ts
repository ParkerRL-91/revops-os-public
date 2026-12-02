import type { ForecastDeal, MonthlyOutput } from "../types";
import { roundTo, monthRange, monthKeyUTC, addMonthsToKey, parseDateOnlyUTC } from "./utils";
import {
  classifyLineItem,
  getCategoryTreatment,
  type RevenueCategoriesConfigForClassify,
} from "@/lib/bookings/revenue-category";
import { classifyDeal, type BookingsConfigForClassify } from "@/lib/bookings/classify";
import { DEFAULT_REVENUE_CATEGORIES_CONFIG, DEFAULT_BOOKINGS_CONFIG } from "@/lib/config/registry";
import { FORECAST_POLICY_DEFAULTS, type ForecastPolicy } from "../policy";

/**
 * Parse a contract term string to months.
 * Supports ISO duration (P12M, P36M, P60M, P1Y) and plain numbers ("12", "36").
 */
function parseTermMonths(term: string, contractTerm: ForecastPolicy["contractTerm"]): number {
  if (!term) return contractTerm.defaultMonths;
  const upper = term.toUpperCase().trim();

  // ISO month: P12M, P36M, P60M, P84M, etc.
  const mMatch = upper.match(/^P(\d+)M$/);
  if (mMatch) return clampTermMonths(parseInt(mMatch[1], 10), contractTerm);

  // ISO year: P1Y, P2Y, P3Y, etc.
  const yMatch = upper.match(/^P(\d+)Y$/);
  if (yMatch) return clampTermMonths(parseInt(yMatch[1], 10) * 12, contractTerm);

  // Plain number: "12", "36"
  const n = parseInt(term, 10);
  if (!isNaN(n) && n > 0) return clampTermMonths(n, contractTerm);

  return contractTerm.defaultMonths;
}

/**
 * Clamp a parsed term length to [minMonths, maxMonths], matching the bound
 * already enforced on the no-line-item fallback path (see
 * durationMonthsOverride below). Defaults to [12, 84] via
 * FORECAST_POLICY_DEFAULTS.contractTerm.
 */
function clampTermMonths(months: number, contractTerm: ForecastPolicy["contractTerm"]): number {
  return Math.min(contractTerm.maxMonths, Math.max(contractTerm.minMonths, months));
}

/**
 * Return first day of the month following the given date (UTC).
 * Matches Excel: EOMONTH(CloseDate, 0) + 1
 */
function firstOfNextMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

/**
 * Resolve effective billing start date.
 * Priority: explicit billingStartDate on line item → first-of-next-month(closeDate)
 */
function resolveEffectiveStart(closeDate: Date, billingStartDate: string | null): Date {
  if (billingStartDate) {
    const d = new Date(billingStartDate);
    if (!isNaN(d.getTime())) {
      return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    }
  }
  return firstOfNextMonth(closeDate);
}

/**
 * Compute contracted revenue from closed-won deals.
 *
 * Methodology matches the Excel Contracted ARR model:
 *   effective_start = billing_start_date ?? first-of-next-month(close_date)
 *   MRR             = softwareARR / 12  (amount = ACV, always normalize to monthly)
 *   active months   = [effective_start, effective_start + termMonths)
 *   bookings        = TCV recognized in close month
 *
 * @param contractedNrr  Net Revenue Retention multiplier applied per renewal cycle.
 *   1.0 = flat (subscriptions continue at same amount), 1.05 = 5% growth per renewal.
 *   Subscriptions are always projected forward indefinitely within [startMonth, endMonth].
 *
 * `revenueCategoriesConfig`/`bookingsConfig` are optional defaulted parameters:
 * with no config passed, they default to
 * `DEFAULT_REVENUE_CATEGORIES_CONFIG`/`DEFAULT_BOOKINGS_CONFIG`, whose default
 * rules reproduce this engine's pre-existing substring classification
 * bit-for-bit — existing callers and tests compile and compute unchanged.
 *
 * `policy` is an optional defaulted parameter:
 * with no policy passed, it defaults to `FORECAST_POLICY_DEFAULTS`, whose
 * `contractTerm` bounds/default reproduce this engine's pre-existing
 * hardcoded 12/84-month clamp and 12-month fallback bit-for-bit.
 */
export function computeContractedRevenue(
  deals: ForecastDeal[],
  startMonth: string,
  endMonth: string,
  contractedNrr: number = 1.0,
  revenueCategoriesConfig: RevenueCategoriesConfigForClassify = DEFAULT_REVENUE_CATEGORIES_CONFIG,
  bookingsConfig: BookingsConfigForClassify = DEFAULT_BOOKINGS_CONFIG,
  policy: ForecastPolicy = FORECAST_POLICY_DEFAULTS
): Map<string, Map<string, Partial<MonthlyOutput>>> {
  const result = new Map<string, Map<string, Partial<MonthlyOutput>>>();
  const months = monthRange(startMonth, endMonth);

  const closedWonDeals = deals.filter((d) => d.isClosedWon);

  for (const deal of closedWonDeals) {
    if (!deal.closeDate) continue;

    const closeDate = parseDateOnlyUTC(deal.closeDate);
    const closeMonth = monthKeyUTC(closeDate);
    const segment = deal.marketSegment || "default";

    // ── Revenue classification ──────────────────────────────────
    let softwareARR = 0;  // always in home currency after this block
    let serviceRevenue = 0;
    let billingStartDate: string | null = null;
    let termStr = "";
    let durationMonthsOverride: number | null = null;
    // Native-currency ACV per revenue-category key, for bookingsByRevenueCategory.
    const categoryAcvNative: Record<string, number> = {};

    if (deal.lineItems.length > 0) {
      // Line items available — use the shared classifier
      // against each line item's product_type, replacing the substring check
      // that used to be hand-rolled here.
      for (const li of deal.lineItems) {
        const categoryKey = classifyLineItem(
          { product_type: li.productType },
          revenueCategoriesConfig
        );
        const treatment = getCategoryTreatment(categoryKey, revenueCategoriesConfig.categories);
        const isService = treatment === "one_time";

        const acv = li.annualContractValue || li.price * li.quantity;

        if (isService) {
          serviceRevenue += acv;
        } else {
          softwareARR += acv;
        }
        categoryAcvNative[categoryKey] = (categoryAcvNative[categoryKey] || 0) + acv;

        if (!billingStartDate && li.billingStartDate) {
          billingStartDate = li.billingStartDate;
        }
        if (!termStr && li.billingTerms) {
          termStr = li.billingTerms;
        }
      }
      // Line-item amounts are ACV in native currency — convert to home currency
      softwareARR = roundTo(softwareARR * (deal.exchangeRate || 1), 2);
      serviceRevenue = roundTo(serviceRevenue * (deal.exchangeRate || 1), 2);
      for (const key of Object.keys(categoryAcvNative)) {
        categoryAcvNative[key] = roundTo(categoryAcvNative[key] * (deal.exchangeRate || 1), 2);
      }
    } else {
      // No line items — hybrid methodology matching subscriptions engine:
      //   multi-year: annualize from net TCV (amount_cad / termMonths * 12)
      //   annual:     use hs_arr × fx_rate
      const fxRate = deal.exchangeRate || 1;
      const homeCurrencyAmount = deal.dealAmountHomeCurrency || roundTo(deal.dealAmount * fxRate, 2);

      // Infer contract term from TCV/ACV ratio (currency-agnostic)
      if (deal.dealARR > 0 && deal.dealAmount > 0) {
        const impliedYears = deal.dealAmount / deal.dealARR;
        if (impliedYears >= 1.1) {
          durationMonthsOverride = clampTermMonths(Math.round(impliedYears * 12), policy.contractTerm);
        }
      }

      const inferredTerm = durationMonthsOverride ?? policy.contractTerm.defaultMonths;

      if (homeCurrencyAmount > 0) {
        if (inferredTerm > 12) {
          // Multi-year: annualize from net TCV spread over full term
          softwareARR = roundTo((homeCurrencyAmount / inferredTerm) * 12, 2);
        } else if (deal.dealARR > 0) {
          // Annual: hs_arr is reliable for 12-month terms
          softwareARR = roundTo(deal.dealARR * fxRate, 2);
        } else {
          // No hs_arr, no multi-year — treat as one-time
          serviceRevenue = roundTo(homeCurrencyAmount, 2);
        }
      }
      // No line items to classify individually — attribute the whole
      // deal to a single category matching which bucket it landed in above.
      const noLineItemCategoryKey = serviceRevenue > 0 ? "services" : "software";
      categoryAcvNative[noLineItemCategoryKey] = (softwareARR || 0) + (serviceRevenue || 0);
    }

    // ── Contract timing ─────────────────────────────────────────
    const durationMonths = durationMonthsOverride ?? parseTermMonths(termStr, policy.contractTerm);
    const effectiveStart = resolveEffectiveStart(closeDate, billingStartDate);
    const effectiveStartMonth = monthKeyUTC(effectiveStart);

    // MRR = ACV / 12 (matches Excel)
    const monthlyRevenue = softwareARR > 0 ? roundTo(softwareARR / 12, 2) : 0;

    // ── Spread software revenue across contract months ──────────
    for (let i = 0; i < durationMonths; i++) {
      const month = addMonthsToKey(effectiveStartMonth, i);
      if (month < startMonth || month > endMonth) continue;

      if (!result.has(segment)) result.set(segment, new Map());
      const segMap = result.get(segment)!;
      if (!segMap.has(month)) segMap.set(month, {});
      const out = segMap.get(month)!;

      out.revenueSoftware = roundTo((out.revenueSoftware || 0) + monthlyRevenue, 2);
      out.revenueContracted = roundTo((out.revenueContracted || 0) + monthlyRevenue, 2);
      out.revenueTotal = roundTo((out.revenueTotal || 0) + monthlyRevenue, 2);
    }

    // ── Service revenue: lump sum in effective start month ──────
    if (serviceRevenue > 0 && effectiveStartMonth >= startMonth && effectiveStartMonth <= endMonth) {
      if (!result.has(segment)) result.set(segment, new Map());
      const segMap = result.get(segment)!;
      if (!segMap.has(effectiveStartMonth)) segMap.set(effectiveStartMonth, {});
      const out = segMap.get(effectiveStartMonth)!;

      out.revenueServices = roundTo((out.revenueServices || 0) + serviceRevenue, 2);
      out.revenueContracted = roundTo((out.revenueContracted || 0) + serviceRevenue, 2);
      out.revenueTotal = roundTo((out.revenueTotal || 0) + serviceRevenue, 2);
      out.bookingsServices = roundTo((out.bookingsServices || 0) + serviceRevenue, 2);
    }

    // ── Bookings: TCV recognized in close month (in home currency) ────────
    const tcvHomeCurrency = deal.dealAmountHomeCurrency || (softwareARR + serviceRevenue);
    const tcv = tcvHomeCurrency;
    if (closeMonth >= startMonth && closeMonth <= endMonth) {
      if (!result.has(segment)) result.set(segment, new Map());
      const segMap = result.get(segment)!;
      if (!segMap.has(closeMonth)) segMap.set(closeMonth, {});
      const out = segMap.get(closeMonth)!;

      out.bookingsSoftware = roundTo((out.bookingsSoftware || 0) + softwareARR, 2);
      out.bookingsContracted = roundTo((out.bookingsContracted || 0) + tcv, 2);
      out.bookingsTotal = roundTo((out.bookingsTotal || 0) + tcv, 2);
      out.newCustomers = (out.newCustomers || 0) + 1;
      out.dealCount = (out.dealCount || 0) + 1;

      // ── Bookings by type / revenue category ──
      // bookingsByType/bookingsByRevenueCategory must reconcile to
      // bookingsTotal (== tcv here), so revenue-category shares are applied
      // as proportions of tcv rather than summed as raw ACV — ACV and TCV
      // diverge for multi-year contracts, which would otherwise break the
      // sum-to-bookingsTotal guarantee.
      const bookingType = classifyDeal({ dealtype: deal.dealType }, bookingsConfig);
      out.bookingsByType = { ...out.bookingsByType };
      out.bookingsByType[bookingType] = roundTo((out.bookingsByType[bookingType] || 0) + tcv, 2);

      out.bookingsByRevenueCategory = { ...out.bookingsByRevenueCategory };
      const categoryAcvTotal = Object.values(categoryAcvNative).reduce((s, v) => s + v, 0);
      if (categoryAcvTotal > 0) {
        for (const [categoryKey, amount] of Object.entries(categoryAcvNative)) {
          const share = amount / categoryAcvTotal;
          out.bookingsByRevenueCategory[categoryKey] = roundTo(
            (out.bookingsByRevenueCategory[categoryKey] || 0) + tcv * share,
            2
          );
        }
      } else {
        out.bookingsByRevenueCategory[revenueCategoriesConfig.fallbackCategoryKey] = roundTo(
          (out.bookingsByRevenueCategory[revenueCategoriesConfig.fallbackCategoryKey] || 0) + tcv,
          2
        );
      }
    }

    // ── Contracted ARR: running balance over active months ──────
    if (softwareARR > 0) {
      const contractEndMonth = addMonthsToKey(effectiveStartMonth, durationMonths);
      for (const month of months) {
        if (month < effectiveStartMonth) continue;
        if (month >= contractEndMonth) continue;
        if (!result.has(segment)) result.set(segment, new Map());
        const segMap = result.get(segment)!;
        if (!segMap.has(month)) segMap.set(month, {});
        const out = segMap.get(month)!;
        out.arrContracted = roundTo((out.arrContracted || 0) + softwareARR, 2);
      }
    }

    // ── Renewal projections: extend subscriptions indefinitely with NRR ────
    // Even at 100% NRR subscriptions continue; NRR just adjusts the renewal amount.
    if (softwareARR > 0 && monthlyRevenue > 0) {
      for (let renewalN = 1; ; renewalN++) {
        const renewalStartOffset = renewalN * durationMonths;
        const renewalStartMonth = addMonthsToKey(effectiveStartMonth, renewalStartOffset);

        // Stop if this renewal starts beyond our forecast window
        if (renewalStartMonth > endMonth) break;

        // NRR compounds per renewal cycle (a "cycle" = one full term)
        const nrrMultiplier = Math.pow(contractedNrr, renewalN);
        const renewalMRR = roundTo(monthlyRevenue * nrrMultiplier, 2);
        const renewalARR = roundTo(softwareARR * nrrMultiplier, 2);

        // Spread renewal MRR across its term
        for (let i = 0; i < durationMonths; i++) {
          const month = addMonthsToKey(renewalStartMonth, i);
          if (month < startMonth) continue;
          if (month > endMonth) break;

          if (!result.has(segment)) result.set(segment, new Map());
          const segMap = result.get(segment)!;
          if (!segMap.has(month)) segMap.set(month, {});
          const out = segMap.get(month)!;

          out.revenueSoftware = roundTo((out.revenueSoftware || 0) + renewalMRR, 2);
          out.revenueContracted = roundTo((out.revenueContracted || 0) + renewalMRR, 2);
          out.revenueTotal = roundTo((out.revenueTotal || 0) + renewalMRR, 2);
        }

        // Renewal ARR balance
        const renewalEndMonth = addMonthsToKey(renewalStartMonth, durationMonths);
        for (const month of months) {
          if (month < renewalStartMonth) continue;
          if (month >= renewalEndMonth) continue;
          if (!result.has(segment)) result.set(segment, new Map());
          const segMap = result.get(segment)!;
          if (!segMap.has(month)) segMap.set(month, {});
          const out = segMap.get(month)!;
          out.arrContracted = roundTo((out.arrContracted || 0) + renewalARR, 2);
        }
      }
    }
  }

  return result;
}
