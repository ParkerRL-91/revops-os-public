/**
 * Renewal Proposal Engine
 *
 * Pure functions — no API calls, no DB queries.
 * Builds a RenewalProposal from an existing deal + its line items.
 *
 * Date conventions (must match mrr-engine.ts):
 *   Original end date    = last day of the month (effectiveStart + termMonths)
 *   Renewal start        = first day of the month after original end date
 *   Renewal closedate    = original end date (last day of end month)
 *   Renewal end date     = last day of (renewal start + termMonths)
 */

import {
  parseBillingPeriodToMonths,
  firstOfNextMonth,
  calculateSubscriptionDates,
} from "@/lib/subscriptions/mrr-engine";

import type {
  RenewalInputDeal,
  RenewalInputLineItem,
  RenewalProposal,
  RenewalDealProps,
  RenewalLineItemProps,
} from "./types";

// ─── Helpers ─────────────────────────────────────────────────────

/**
 * Return the last day of a given month (UTC).
 * e.g. lastDayOfMonth(new Date("2026-03-01")) → 2026-03-31
 */
export function lastDayOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
}

/**
 * Format a Date as YYYY-MM-DD (UTC).
 */
function toIsoDate(date: Date): string {
  return date.toISOString().split("T")[0];
}

// ─── Engine ──────────────────────────────────────────────────────

/**
 * Build a renewal proposal for a deal.
 *
 * @param deal              The original deal being renewed
 * @param lineItems         The original deal's line items
 * @param renewalNumber     Which renewal this is (1-based)
 * @param renewalDealTypeValue  HubSpot `dealtype` value stamped onto the
 *   generated renewal deal (`orgConfig.bookingsConfig.
 *   renewalDealTypeValue`). Defaults to today's hardcoded "existingbusiness"
 *   literal, so existing callers compute an identical proposal.
 */
export function buildRenewalProposal(
  deal: RenewalInputDeal,
  lineItems: RenewalInputLineItem[],
  renewalNumber: number,
  renewalDealTypeValue: string = "existingbusiness"
): RenewalProposal {
  const closeDate = new Date(deal.closeDate);

  // Resolve billing start and term using the same logic as the MRR engine
  const mrrLineItems = lineItems.map((li) => ({
    hubspotId: li.hubspotId,
    name: li.name,
    amount: li.amount,
    billingPeriod: li.billingPeriod ?? null,
    billingStartDate: li.billingStartDate ?? null,
    termMonths: li.termMonths ?? null,
    quantity: li.quantity,
    price: li.price,
  }));

  const { effectiveStart, endDate, termMonths } = calculateSubscriptionDates(
    closeDate,
    deal.billingStartDate ?? null,
    mrrLineItems
  );

  // Renewal billing starts the day after the original end (first of next month)
  const renewalBillingStart = firstOfNextMonth(endDate);
  const renewalEndDate = lastDayOfMonth(
    new Date(Date.UTC(
      renewalBillingStart.getUTCFullYear(),
      renewalBillingStart.getUTCMonth() + termMonths,
      1
    ))
  );

  // Renewal close date = last day of original deal's end month (= endDate)
  const renewalCloseDate = endDate;

  // Map line items — copy all fields, update billing start date
  const renewalLineItems: RenewalLineItemProps[] = lineItems.map((li) => {
    const item: RenewalLineItemProps = {
      name: li.name,
      quantity: String(li.quantity),
      price: String(li.price),
      amount: String(li.amount),
      hs_recurring_billing_start_date: toIsoDate(renewalBillingStart),
    };

    if (li.billingPeriod) item.hs_recurring_billing_period = li.billingPeriod;
    if (li.termMonths) item.hs_term_in_months = String(li.termMonths);
    if (li.productId) item.hs_product_id = li.productId;
    if (li.discount) item.discount = li.discount;
    if (li.discountPercentage) item.hs_discount_percentage = li.discountPercentage;
    if (li.sku) item.hs_sku = li.sku;
    if (li.description) item.description = li.description;

    return item;
  });

  // Build the renewal deal properties
  const renewalSuffix = renewalNumber === 1 ? "Renewal" : `Renewal ${renewalNumber}`;
  const renewalDeal: RenewalDealProps = {
    dealname: `${deal.dealName} — ${renewalSuffix}`,
    pipeline: deal.pipeline,
    dealstage: deal.dealStage,
    hubspot_owner_id: deal.ownerId,
    deal_currency_code: deal.currency,
    dealtype: renewalDealTypeValue,
    closedate: toIsoDate(renewalCloseDate),
    amount: String(deal.amount),
  };

  if (deal.description) renewalDeal.description = deal.description;

  return {
    originalDeal: {
      hubspotId: deal.hubspotId,
      dealName: deal.dealName,
      closeDate: deal.closeDate,
      endDate: toIsoDate(endDate),
      billingStartDate: toIsoDate(effectiveStart),
      termMonths,
      amount: deal.amount,
      pipeline: deal.pipeline,
      ownerId: deal.ownerId,
      currency: deal.currency,
      dealType: deal.dealType,
      description: deal.description,
    },
    renewalDeal,
    renewalLineItems,
    renewalNumber,
    renewalBillingStart: toIsoDate(renewalBillingStart),
    renewalEndDate: toIsoDate(renewalEndDate),
  };
}

// ─── Projection Mode ────────────────────────────────────────────

/**
 * Project renewal entries for pipeline deals (not-yet-closed).
 * Returns lightweight renewal projections without creating HubSpot proposals.
 *
 * Used by the Revenue Intelligence composition layer.
 */
export interface ProjectedRenewalInput {
  dealId: string;
  dealName: string;
  amount: number;
  closeDate: string; // ISO date
  probability: number; // 0-100
  termMonths: number;
  billingStartDate?: string | null;
  fxRate: number;
}

export interface ProjectedRenewal {
  dealId: string;
  dealName: string;
  renewalDate: string; // ISO date
  renewalAmount: number;
  weightedAmount: number;
  termMonths: number;
  isFromPipeline: boolean;
  probability: number;
}

export function projectRenewalsForDeals(
  deals: ProjectedRenewalInput[]
): ProjectedRenewal[] {
  const results: ProjectedRenewal[] = [];

  for (const deal of deals) {
    if (deal.termMonths <= 1) continue; // Only recurring deals have renewals
    if (deal.probability <= 0) continue;

    const closeDate = new Date(deal.closeDate);
    const billingStart = deal.billingStartDate
      ? new Date(deal.billingStartDate)
      : firstOfNextMonth(closeDate);

    // Use UTC arithmetic to avoid local-timezone off-by-one errors
    const renewalDate = new Date(Date.UTC(
      billingStart.getUTCFullYear(),
      billingStart.getUTCMonth() + deal.termMonths,
      billingStart.getUTCDate()
    ));
    const renewalAmount = deal.amount * deal.fxRate;

    results.push({
      dealId: deal.dealId,
      dealName: deal.dealName,
      renewalDate: renewalDate.toISOString().split("T")[0],
      renewalAmount: Math.round(renewalAmount * 100) / 100,
      weightedAmount: Math.round(renewalAmount * (deal.probability / 100) * 100) / 100,
      termMonths: deal.termMonths,
      isFromPipeline: deal.probability < 100,
      probability: deal.probability,
    });
  }

  // Sort by renewal date
  results.sort((a, b) => a.renewalDate.localeCompare(b.renewalDate));

  return results;
}
