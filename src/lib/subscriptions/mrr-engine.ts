/**
 * MRR/ARR Calculation Engine
 *
 * Methodology matches the Excel forecast model (Contracted ARR tab):
 *   effective_start  = billing_start_date ?? first-of-next-month(close_date)
 *   term_months      = hs_term_in_months ?? parsed from hs_recurring_billing_period
 *   effective_end    = effective_start + term_months
 *   MRR              = amount / 12   (always /12 — ARR normalization)
 *   active           = effective_start ≤ today < effective_end
 *
 * Any billing period string on a line item → recurring (any period = subscription).
 * No billing period → one-time revenue.
 */

import { type ArrConfig, DEFAULT_ARR_CONFIG } from "./arr-config";

// ─── Types ───────────────────────────────────────────────────────

export interface LineItemData {
  hubspotId: string;
  name: string;
  amount: number;          // net price in home currency (amount = ACV)
  billingPeriod: string | null; // hs_recurring_billing_period: P12M, P36M, P60M etc. (contract term)
  billingStartDate: string | null; // hs_recurring_billing_start_date
  termMonths: number | null;   // hs_term_in_months (explicit term override)
  quantity: number;
  price: number;
}

export interface DealSubscription {
  dealId: string;
  dealName: string;
  companyName: string | null;
  companyId: string | null;
  closeDate: Date;
  effectiveStart: Date;  // billing_start_date ?? first-of-next-month(close_date)
  endDate: Date;         // effectiveStart + termMonths
  termMonths: number;
  totalMrr: number;
  totalArr: number;
  oneTimeRevenue: number;
  exchangeRate: number;
  currency: string;
  isActive: boolean;
  isRenewingSoon: boolean;
  status: "active" | "expired" | "renewing_soon";
  lineItems: LineItemMrr[];
}

export interface LineItemMrr {
  hubspotId: string;
  name: string;
  amount: number;
  billingPeriod: string | null;
  mrr: number;
  isRecurring: boolean;
}

export interface CompanySubscription {
  companyId: string | null;
  companyName: string;
  totalMrr: number;
  totalArr: number;
  totalOneTime: number;
  activeDeals: number;
  expiredDeals: number;
  deals: DealSubscription[];
}

export interface SubscriptionSummary {
  totalMrr: number;
  totalArr: number;
  totalOneTime: number;
  activeSubscriptions: number;
  expiredSubscriptions: number;
  renewingSoon: number;
  companies: CompanySubscription[];
  deals: DealSubscription[];
}

// ─── Helpers ─────────────────────────────────────────────────────

/**
 * Parse an ISO 8601 duration string (used as contract term) into months.
 * P12M → 12, P36M → 36, P60M → 60, P1Y → 12, P3Y → 36, etc.
 */
export function parseBillingPeriodToMonths(period: string | null): number | null {
  if (!period) return null;
  const upper = period.toUpperCase().trim();

  const monthMatch = upper.match(/^P(\d+)M$/);
  if (monthMatch) return parseInt(monthMatch[1], 10);

  const yearMatch = upper.match(/^P(\d+)Y$/);
  if (yearMatch) return parseInt(yearMatch[1], 10) * 12;

  return null;
}

/**
 * Return the first day of the month following closeDate.
 * This is the default billing start when no explicit date is set.
 * Matches Excel: "EOMONTH(CloseDate, 0) + 1"
 */
export function firstOfNextMonth(date: Date): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
  return d;
}

/**
 * Calculate effective start date for a subscription.
 * Priority: explicit billingStartDate → first-of-next-month(closeDate)
 *
 * Kept for backward compatibility — used by tests and calculateSubscriptionDates.
 */
export function calculateEffectiveStart(
  closeDate: Date,
  billingStartDate: string | null,
): Date {
  if (billingStartDate) {
    const d = new Date(billingStartDate);
    if (!isNaN(d.getTime())) return d;
  }
  return firstOfNextMonth(closeDate);
}

/**
 * Resolve the effective start date based on the configured effectiveStartBasis.
 *
 * - "first_of_next_month": always first-of-next-month, ignores billingStartDate
 * - "close_date": return closeDate directly (no shift)
 * - "billing_start_date": use billingStartDate if present, else first-of-next-month
 */
export function resolveEffectiveStartWithBasis(
  closeDate: Date,
  billingStartDate: string | null,
  basis: ArrConfig["effectiveStartBasis"],
): Date {
  if (basis === "close_date") {
    return closeDate;
  }
  if (basis === "billing_start_date") {
    return calculateEffectiveStart(closeDate, billingStartDate);
  }
  // "first_of_next_month" — always use first of next month, ignore billingStartDate
  return firstOfNextMonth(closeDate);
}

/**
 * Calculate MRR for a single line item.
 *
 * Excel rule: MRR = amount / 12 for all recurring items.
 * "amount" in this org is ACV (Annual Contract Value), so dividing by 12 gives monthly.
 * Any billing period string → recurring. No billing period → one-time.
 */
export function calculateLineItemMrr(
  amount: number,
  billingPeriod: string | null,
): { mrr: number; isRecurring: boolean } {
  const periodMonths = parseBillingPeriodToMonths(billingPeriod);

  // No billing period = one-time item
  if (periodMonths === null || periodMonths === 0) {
    return { mrr: 0, isRecurring: false };
  }

  // Recurring: MRR = ACV / 12 (always normalize to monthly)
  const mrr = amount / 12;
  return { mrr, isRecurring: true };
}

/**
 * Determine the subscription term and end date.
 * Uses billingStartDate-aware effective_start as the base.
 */
export function calculateSubscriptionDates(
  closeDate: Date,
  billingStartDate: string | null,
  lineItems: LineItemData[],
): { effectiveStart: Date; endDate: Date; termMonths: number } {
  const effectiveStart = calculateEffectiveStart(closeDate, billingStartDate);

  let maxTerm = 0;

  // 1. Explicit hs_term_in_months on any line item
  for (const li of lineItems) {
    if (li.termMonths && li.termMonths > maxTerm) maxTerm = li.termMonths;
  }

  // 2. Parse term from billingPeriod (hs_recurring_billing_period = total contract duration)
  if (maxTerm === 0) {
    for (const li of lineItems) {
      const months = parseBillingPeriodToMonths(li.billingPeriod);
      if (months && months > maxTerm) maxTerm = months;
    }
  }

  // 3. Default 12 months
  if (maxTerm === 0) maxTerm = 12;

  // End date = last day of the month that effectiveStart + termMonths falls in
  // e.g. effectiveStart Apr 1 + 36mo → in April 2026 → end = Mar 31 (last day of month before)
  // e.g. effectiveStart Mar 25 + 36mo → in March 2026 → end = Mar 31
  // Rule: contracts always end at month-end
  const shifted = new Date(effectiveStart);
  shifted.setUTCMonth(shifted.getUTCMonth() + maxTerm);
  // Last day of the month the shifted date falls in
  const endDate = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0));

  return { effectiveStart, endDate, termMonths: maxTerm };
}

// ─── Summary Builder ─────────────────────────────────────────────

export function buildSubscriptionSummary(
  deals: Array<{
    hubspotId: string;
    dealName: string;
    closeDate: string | null;
    billingStartDate?: string | null;
    exchangeRate: number;
    currency: string;
    companyName: string | null;
    companyId: string | null;
    dealAmount: number;
    dealAmountHomeCurrency?: number;  // hs_closed_amount_in_home_currency (TCV in the HubSpot portal's home currency)
    dealARR?: number;        // hs_arr (ACV in native currency)
    pipeline?: string;       // HubSpot pipeline ID
    dealType?: string;       // HubSpot deal type value
  }>,
  dealLineItems: Map<string, LineItemData[]>,
  now: Date = new Date(),
  config: ArrConfig = DEFAULT_ARR_CONFIG,
): SubscriptionSummary {
  const renewingSoonThreshold = new Date(now);
  renewingSoonThreshold.setDate(
    renewingSoonThreshold.getDate() + config.renewingSoonDays
  );

  const dealSubscriptions: DealSubscription[] = [];

  for (const deal of deals) {
    // Layer 1 — Deal filters
    if (
      config.includedPipelines.length > 0 &&
      deal.pipeline &&
      !config.includedPipelines.includes(deal.pipeline)
    ) {
      continue;
    }
    if (
      config.includedDealTypes.length > 0 &&
      deal.dealType &&
      !config.includedDealTypes.includes(deal.dealType)
    ) {
      continue;
    }

    const closeDate = deal.closeDate ? new Date(deal.closeDate) : now;
    const lineItems = dealLineItems.get(deal.hubspotId) || [];
    const rate = deal.exchangeRate || 1;

    // Resolve billing start date:
    // 1. Check deal-level billing start, then line-item-level
    // 2. Only use if it's a valid date AND on or after the close date
    // 3. Otherwise fall back to null (engine will use first-of-next-month(closeDate))
    const rawBillingStart =
      deal.billingStartDate ||
      lineItems.find((li) => li.billingStartDate)?.billingStartDate ||
      null;
    let billingStartDate: string | null = null;
    if (rawBillingStart) {
      const parsed = new Date(rawBillingStart);
      if (!isNaN(parsed.getTime()) && parsed >= closeDate) {
        billingStartDate = rawBillingStart;
      }
      // else: invalid date or before close date → ignore, use closeDate
    }

    // Layer 3 — Term inference
    // When no line items, optionally infer term from TCV/ACV ratio (hs_arr)
    let dealLevelTermMonths: number | null = null;
    if (
      config.inferMultiYearTerms &&
      lineItems.length === 0 &&
      deal.dealARR &&
      deal.dealARR > 0 &&
      deal.dealAmount > 0
    ) {
      const impliedYears = deal.dealAmount / deal.dealARR;
      if (impliedYears >= config.termInferenceThreshold) {
        dealLevelTermMonths = Math.min(
          config.termCapMonths,
          Math.max(config.defaultTermMonths, Math.round(impliedYears * 12))
        );
      }
    }

    const { effectiveStart, endDate, termMonths } = dealLevelTermMonths
      ? // Use inferred term — bypass line-item term resolution
        (() => {
          const es = resolveEffectiveStartWithBasis(
            closeDate,
            billingStartDate ?? null,
            config.effectiveStartBasis
          );
          const shifted = new Date(es);
          shifted.setUTCMonth(shifted.getUTCMonth() + dealLevelTermMonths!);
          const ed = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0));
          return { effectiveStart: es, endDate: ed, termMonths: dealLevelTermMonths! };
        })()
      : (() => {
          // Use line-item term resolution but apply effectiveStartBasis
          const dates = calculateSubscriptionDates(
            closeDate,
            billingStartDate ?? null,
            lineItems
          );
          // Override effectiveStart based on config basis
          const es = resolveEffectiveStartWithBasis(
            closeDate,
            billingStartDate ?? null,
            config.effectiveStartBasis
          );
          // Recompute endDate: last day of the month that es + term falls in
          const shifted = new Date(es);
          shifted.setUTCMonth(shifted.getUTCMonth() + dates.termMonths);
          const ed = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0));
          return { effectiveStart: es, endDate: ed, termMonths: dates.termMonths };
        })();

    let dealMrr = 0;
    let dealOneTime = 0;
    const lineItemMrrs: LineItemMrr[] = [];

    if (lineItems.length === 0) {
      // Layer 2 — Methodology
      const homeCurrencyAmount = deal.dealAmountHomeCurrency ?? deal.dealAmount * rate;
      if (homeCurrencyAmount > 0) {
        const useNetAmount =
          config.methodology === "net_amount" ||
          (config.methodology === "hybrid" && termMonths > 12);

        if (useNetAmount && termMonths > 0) {
          dealMrr = homeCurrencyAmount / termMonths;
        } else if (deal.dealARR && deal.dealARR > 0) {
          dealMrr = (deal.dealARR * rate) / 12;
        } else {
          dealOneTime = homeCurrencyAmount;
        }
      }
    } else {
      // Per-item windowing: each line item has its own effective window.
      // MRR = amount / 12 (amount = ACV). Only count items whose individual
      // window is active at `now`. This matches the Excel "Contracted ARR" tab.
      for (const li of lineItems) {
        const convertedAmount = li.amount * rate;

        if (li.amount === 0) {
          lineItemMrrs.push({
            hubspotId: li.hubspotId,
            name: li.name,
            amount: 0,
            billingPeriod: li.billingPeriod,
            mrr: 0,
            isRecurring: false,
          });
          continue;
        }

        const { mrr, isRecurring } = calculateLineItemMrr(convertedAmount, li.billingPeriod);

        // Per-item effective window:
        // - Start: line item billing_start_date ?? deal effective start
        // - Term: line item billing_period ?? deal term
        const liStart = li.billingStartDate
          ? new Date(li.billingStartDate)
          : effectiveStart;
        const liTermMonths =
          li.termMonths ??
          parseBillingPeriodToMonths(li.billingPeriod) ??
          termMonths;
        // End = last day of the month that liStart + term falls in
        const liShifted = new Date(liStart);
        liShifted.setUTCMonth(liShifted.getUTCMonth() + liTermMonths);
        const liEnd = new Date(Date.UTC(liShifted.getUTCFullYear(), liShifted.getUTCMonth() + 1, 0));

        // Only count this item's MRR if its individual window is active
        const liActive = liStart <= now && liEnd >= now;

        lineItemMrrs.push({
          hubspotId: li.hubspotId,
          name: li.name,
          amount: convertedAmount,
          billingPeriod: li.billingPeriod,
          mrr: liActive ? Math.round(mrr * 100) / 100 : 0,
          isRecurring,
        });

        if (isRecurring && liActive) {
          dealMrr += mrr;
        } else if (!isRecurring) {
          dealOneTime += convertedAmount;
        }
      }
    }

    // Active = deal has MRR from active line items, OR deal window is active (no-line-items path)
    // endDate is inclusive (last day of contract, e.g. Mar 31)
    // so active means endDate >= today (deal is still active on its last day)
    const dealWindowActive = effectiveStart <= now && endDate >= now;
    const isActive = lineItems.length > 0 ? dealMrr > 0 : dealWindowActive;
    const isRenewingSoon = isActive && endDate <= renewingSoonThreshold;

    dealSubscriptions.push({
      dealId: deal.hubspotId,
      dealName: deal.dealName,
      companyName: deal.companyName,
      companyId: deal.companyId,
      closeDate,
      effectiveStart,
      endDate,
      termMonths,
      totalMrr: Math.round(dealMrr * 100) / 100,
      totalArr: Math.round(dealMrr * 12 * 100) / 100,
      oneTimeRevenue: Math.round(dealOneTime * 100) / 100,
      exchangeRate: rate,
      currency: deal.currency || "USD",
      isActive,
      isRenewingSoon,
      status: isRenewingSoon ? "renewing_soon" : isActive ? "active" : "expired",
      lineItems: lineItemMrrs,
    });
  }

  // Group by company
  const companyMap = new Map<string, CompanySubscription>();

  for (const deal of dealSubscriptions) {
    const key = deal.companyId || deal.companyName || `no-company-${deal.dealId}`;
    const existing = companyMap.get(key);

    if (existing) {
      existing.deals.push(deal);
      if (deal.isActive) {
        existing.totalMrr += deal.totalMrr;
        existing.totalArr += deal.totalArr;
        existing.totalOneTime += deal.oneTimeRevenue;
        existing.activeDeals++;
      } else {
        existing.expiredDeals++;
      }
    } else {
      companyMap.set(key, {
        companyId: deal.companyId,
        companyName: deal.companyName || deal.dealName,
        totalMrr: deal.isActive ? deal.totalMrr : 0,
        totalArr: deal.isActive ? deal.totalArr : 0,
        totalOneTime: deal.isActive ? deal.oneTimeRevenue : 0,
        activeDeals: deal.isActive ? 1 : 0,
        expiredDeals: deal.isActive ? 0 : 1,
        deals: [deal],
      });
    }
  }

  for (const company of companyMap.values()) {
    company.totalMrr = Math.round(company.totalMrr * 100) / 100;
    company.totalArr = Math.round(company.totalArr * 100) / 100;
    company.totalOneTime = Math.round(company.totalOneTime * 100) / 100;
  }

  const activeDeals = dealSubscriptions.filter((d) => d.isActive);
  const totalMrr = activeDeals.reduce((sum, d) => sum + d.totalMrr, 0);

  return {
    totalMrr: Math.round(totalMrr * 100) / 100,
    totalArr: Math.round(totalMrr * 12 * 100) / 100,
    totalOneTime: Math.round(
      activeDeals.reduce((sum, d) => sum + d.oneTimeRevenue, 0) * 100,
    ) / 100,
    activeSubscriptions: activeDeals.length,
    expiredSubscriptions: dealSubscriptions.length - activeDeals.length,
    renewingSoon: dealSubscriptions.filter((d) => d.isRenewingSoon).length,
    companies: Array.from(companyMap.values()).sort((a, b) => b.totalMrr - a.totalMrr),
    deals: dealSubscriptions,
  };
}
