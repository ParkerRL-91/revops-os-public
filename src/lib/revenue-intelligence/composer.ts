/**
 * Revenue Intelligence Composer
 *
 * Orchestrates cross-module queries and composes a unified revenue intelligence
 * data structure. This is the composition layer — it calls existing engines and
 * joins their outputs. No new database tables needed.
 *
 * Data flow:
 *   crm_objects (deals) → pipeline summary
 *                        → rev-rec engine → recognition schedule
 *                        → renewal engine → renewal calendar
 *                        → cash projection (composition of above)
 */

import { client, db } from "@/lib/db";
import { organizations } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import {
  computeStraightLineSchedule,
  parseBillingPeriodMonths,
} from "@/lib/rev-rec/engine";
import { normalizeProbability } from "@/lib/forecast/resolver";
import { roundTo } from "@/lib/forecast/engines/utils";
import { DEFAULT_ORG_SETTINGS } from "@/lib/fiscal";
import { format, addMonths, startOfMonth } from "date-fns";
import type {
  RevenueIntelligenceFilters,
  PipelineDeal,
  PipelineSummary,
  RevRecMonthProjection,
  RevRecProjection,
  RenewalEntry,
  RenewalProjection,
  CashMonthProjection,
  CashProjection,
  RevenueIntelligence,
} from "./types";

// ─── Main Composer ──────────────────────────────────────────────

export async function composeRevenueIntelligence(
  orgId: string,
  filters: RevenueIntelligenceFilters = {}
): Promise<RevenueIntelligence> {
  const { includeProjected = true } = filters;

  // Fallback currency for deals with no HubSpot currency_code, sourced from
  // Settings → General → Default Currency rather than a hardcoded assumption.
  const org = await db.query.organizations.findFirst({
    where: eq(organizations.id, orgId),
  });
  const orgConfig = (org?.orgConfig as Record<string, unknown>) ?? {};
  const savedOrgSettings = (orgConfig.orgSettings as { defaultCurrency?: string }) ?? {};
  const defaultCurrency: string =
    savedOrgSettings.defaultCurrency ?? DEFAULT_ORG_SETTINGS.defaultCurrency;

  // Step 1: Fetch deals from crm_objects
  const deals = await fetchDeals(orgId, filters, defaultCurrency);

  // Step 2: Build pipeline summary
  const pipeline = buildPipelineSummary(deals);

  // Step 3: Fetch line items for rev-rec projection
  const dealIds = deals.map((d) => d.hubspotId);
  const dealLineItems = await fetchLineItemsForDeals(orgId, dealIds);

  // Step 4: Project rev-rec schedules
  const revRec = projectRevRec(deals, dealLineItems, includeProjected);

  // Step 5: Project renewals
  const renewals = projectRenewals(deals, dealLineItems, includeProjected);

  // Step 6: Compose cash projection from rev-rec + renewals
  const cash = composeCashProjection(revRec, renewals);

  return {
    pipeline,
    revRec,
    renewals,
    cash,
    metadata: {
      generatedAt: new Date().toISOString(),
      filters,
      dealCount: deals.length,
      orgId,
    },
  };
}

// ─── Data Fetching ──────────────────────────────────────────────

async function fetchDeals(
  orgId: string,
  filters: RevenueIntelligenceFilters,
  defaultCurrency: string
): Promise<PipelineDeal[]> {
  const params: (string | number)[] = [orgId];
  const extraWhere: string[] = [];
  let paramIdx = 2;

  // Only include deals with a positive amount
  extraWhere.push(`NULLIF(d.properties->>'amount', '')::numeric > 0`);

  // Exclude closed-lost deals — only keep open deals and closed-won deals
  extraWhere.push(
    `(d.properties->>'hs_is_closed' IS DISTINCT FROM 'true' OR d.properties->>'hs_is_closed_won' = 'true')`
  );

  if (filters.pipeline) {
    extraWhere.push(`d.properties->>'pipeline' = $${paramIdx}`);
    params.push(filters.pipeline);
    paramIdx++;
  }

  if (filters.stage) {
    extraWhere.push(`d.properties->>'dealstage' = $${paramIdx}`);
    params.push(filters.stage);
    paramIdx++;
  }

  if (filters.owner) {
    extraWhere.push(`d.properties->>'hubspot_owner_id' = $${paramIdx}`);
    params.push(filters.owner);
    paramIdx++;
  }

  if (filters.startDate) {
    extraWhere.push(`d.properties->>'closedate' >= $${paramIdx}`);
    params.push(filters.startDate);
    paramIdx++;
  }

  if (filters.endDate) {
    extraWhere.push(`d.properties->>'closedate' <= $${paramIdx}`);
    params.push(filters.endDate);
    paramIdx++;
  }

  const whereClause =
    extraWhere.length > 0 ? " AND " + extraWhere.join(" AND ") : "";

  const rows = await client.unsafe(
    `SELECT d.hubspot_id,
            d.properties->>'dealname'                          AS dealname,
            d.properties->>'amount'                           AS deal_amount,
            d.properties->>'hs_closed_amount_in_home_currency' AS deal_amount_home_currency,
            d.properties->>'closedate'                         AS closedate,
            d.properties->>'dealstage'                         AS dealstage,
            d.properties->>'hubspot_owner_id'                  AS owner_id,
            d.properties->>'hs_is_closed_won'                  AS is_closed_won,
            d.properties->>'hs_deal_stage_probability'         AS probability,
            d.properties->>'pipeline'                          AS pipeline,
            d.properties->>'deal_currency_code'                AS currency_code,
            d.properties->>'hs_recurring_billing_period'       AS billing_period,
            d.properties->>'hs_term_in_months'                 AS term_months,
            d.properties->>'hs_recurring_billing_start_date'   AS billing_start_date
     FROM crm_objects d
     WHERE d.org_id = $1
       AND d.object_type = 'deals'${whereClause}
     ORDER BY d.properties->>'closedate' DESC`,
    params
  );

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return rows.map((row: any) => {
    const dealAmount = Number(row.deal_amount) || 0;
    const dealAmountHomeCurrency = Number(row.deal_amount_home_currency) || 0;
    const isClosedWon = String(row.is_closed_won) === "true";
    const rawProbability = isClosedWon
      ? 100
      : normalizeProbability(Number(row.probability) || 0);
    const fxRate =
      dealAmount > 0 && dealAmountHomeCurrency > 0 ? dealAmountHomeCurrency / dealAmount : 1;

    return {
      hubspotId: String(row.hubspot_id),
      dealName: String(row.dealname || `Deal ${row.hubspot_id}`),
      amount: dealAmount,
      amountHomeCurrency: dealAmountHomeCurrency,
      probability: rawProbability,
      weightedAmount: dealAmount * fxRate * (rawProbability / 100),
      closeDate: row.closedate ? String(row.closedate) : new Date().toISOString(),
      stage: String(row.dealstage || ""),
      owner: row.owner_id ? String(row.owner_id) : null,
      pipeline: row.pipeline ? String(row.pipeline) : null,
      isClosedWon,
      billingPeriod: row.billing_period ? String(row.billing_period) : null,
      termMonths: row.term_months ? Number(row.term_months) : null,
      billingStartDate: row.billing_start_date
        ? String(row.billing_start_date)
        : null,
      currencyCode: row.currency_code ? String(row.currency_code) : defaultCurrency,
      fxRate,
    };
  });
}

interface LineItemInfo {
  hubspotId: string;
  name: string;
  amount: number;
  billingPeriod: string | null;
  billingStartDate: string | null;
  termMonths: number | null;
}

async function fetchLineItemsForDeals(
  orgId: string,
  dealIds: string[]
): Promise<Map<string, LineItemInfo[]>> {
  const result = new Map<string, LineItemInfo[]>();
  if (dealIds.length === 0) return result;

  // Get associations
  const assocRows = await client.unsafe(
    `SELECT from_object_id AS deal_id, to_object_id AS li_id
     FROM crm_associations
     WHERE org_id = $1
       AND from_object_type = 'deals'
       AND to_object_type = 'line_items'`,
    [orgId]
  );

  const dealToLiIds = new Map<string, string[]>();
  const allLiIds = new Set<string>();

  for (const row of assocRows) {
    const dealId = String(row.deal_id);
    const liId = String(row.li_id);
    if (!dealToLiIds.has(dealId)) dealToLiIds.set(dealId, []);
    dealToLiIds.get(dealId)!.push(liId);
    allLiIds.add(liId);
  }

  if (allLiIds.size === 0) return result;

  // Fetch line items in chunks
  const lineItemMap = new Map<string, LineItemInfo>();
  const liIdArray = Array.from(allLiIds);

  for (let i = 0; i < liIdArray.length; i += 500) {
    const chunk = liIdArray.slice(i, i + 500);
    const placeholders = chunk.map((_, idx) => `$${idx + 2}`).join(",");
    const rows = await client.unsafe(
      `SELECT hubspot_id, properties
       FROM crm_objects
       WHERE org_id = $1
         AND object_type = 'line_items'
         AND hubspot_id IN (${placeholders})`,
      [orgId, ...chunk]
    );

    for (const row of rows) {
      const props = row.properties as Record<string, string | null>;
      lineItemMap.set(String(row.hubspot_id), {
        hubspotId: String(row.hubspot_id),
        name: props.name || "Line Item",
        amount: Number(props.amount) || 0,
        billingPeriod: props.hs_recurring_billing_period || null,
        billingStartDate: props.hs_recurring_billing_start_date || null,
        termMonths: props.hs_term_in_months
          ? Number(props.hs_term_in_months)
          : null,
      });
    }
  }

  // Map deal → line items
  for (const [dealId, liIds] of dealToLiIds) {
    const items: LineItemInfo[] = [];
    for (const liId of liIds) {
      const li = lineItemMap.get(liId);
      if (li) items.push(li);
    }
    if (items.length > 0) result.set(dealId, items);
  }

  return result;
}

// ─── Pipeline Summary ───────────────────────────────────────────

function buildPipelineSummary(deals: PipelineDeal[]): PipelineSummary {
  let closedWonAmount = 0;
  let weightedPipelineAmount = 0;
  let closedWonDeals = 0;
  let openDeals = 0;

  for (const deal of deals) {
    if (deal.isClosedWon) {
      closedWonDeals++;
      closedWonAmount += deal.amount * deal.fxRate;
    } else {
      if (deal.probability > 0) {
        openDeals++;
        weightedPipelineAmount += deal.amount * deal.fxRate * (deal.probability / 100);
      }
    }
  }

  // totalAmount = open pipeline only (excludes closed-won; closed-lost already excluded at query level)
  const totalAmount = roundTo(
    deals.filter((d) => !d.isClosedWon).reduce((sum, d) => sum + d.amount * d.fxRate, 0),
    2
  );

  return {
    totalDeals: deals.length,
    closedWonDeals,
    openDeals,
    totalAmount,
    closedWonAmount: roundTo(closedWonAmount, 2),
    weightedPipelineAmount: roundTo(weightedPipelineAmount, 2),
    deals,
  };
}

// ─── Rev-Rec Projection ─────────────────────────────────────────

function projectRevRec(
  deals: PipelineDeal[],
  dealLineItems: Map<string, LineItemInfo[]>,
  includeProjected: boolean
): RevRecProjection {
  // Monthly buckets: month → { closed, projected }
  const monthBuckets = new Map<
    string,
    { closed: number; projected: number; deferred: number }
  >();

  let totalClosedRevenue = 0;
  let totalProjectedRevenue = 0;

  for (const deal of deals) {
    // Skip open deals if not including projected
    if (!deal.isClosedWon && !includeProjected) continue;
    // Skip open deals with no probability
    if (!deal.isClosedWon && deal.probability <= 0) continue;

    const isClosed = deal.isClosedWon;
    const weightMultiplier = deal.probability / 100;
    const closeDate = new Date(deal.closeDate);
    const lineItems = dealLineItems.get(deal.hubspotId);

    if (lineItems && lineItems.length > 0) {
      // Process each line item
      for (const li of lineItems) {
        if (li.amount === 0) continue;

        const termStr = li.termMonths;
        const durationMonths =
          termStr ?? parseBillingPeriodMonths(li.billingPeriod) ?? 1;

        const isRecurring = durationMonths > 1;
        const tcvCad = isRecurring
          ? li.amount * deal.fxRate * (durationMonths / 12)
          : li.amount * deal.fxRate;
        const amount = tcvCad * weightMultiplier;

        // Start date
        let startDate: Date;
        if (li.billingStartDate) {
          const parsed = new Date(li.billingStartDate);
          startDate = isNaN(parsed.getTime()) ? closeDate : parsed;
        } else {
          startDate = new Date(
            Date.UTC(closeDate.getUTCFullYear(), closeDate.getUTCMonth() + 1, 1)
          );
        }

        const schedule = computeStraightLineSchedule({
          totalAmount: Math.abs(amount),
          startDate,
          durationMonths,
        });

        const sign = amount < 0 ? -1 : 1;

        for (const alloc of schedule.allocations) {
          const bucket = monthBuckets.get(alloc.month) ?? {
            closed: 0,
            projected: 0,
            deferred: 0,
          };

          if (isClosed) {
            bucket.closed += alloc.amount * sign;
            if (!alloc.recognized) bucket.deferred += alloc.amount * sign;
          } else {
            bucket.projected += alloc.amount * sign;
            if (!alloc.recognized) bucket.deferred += alloc.amount * sign;
          }

          monthBuckets.set(alloc.month, bucket);
        }

        if (isClosed) totalClosedRevenue += amount;
        else totalProjectedRevenue += amount;
      }
    } else {
      // No line items — immediate recognition
      const amount = deal.amount * deal.fxRate * weightMultiplier;
      const month = format(startOfMonth(closeDate), "yyyy-MM");

      const bucket = monthBuckets.get(month) ?? {
        closed: 0,
        projected: 0,
        deferred: 0,
      };

      if (isClosed) {
        bucket.closed += amount;
        totalClosedRevenue += amount;
      } else {
        bucket.projected += amount;
        totalProjectedRevenue += amount;
      }

      monthBuckets.set(month, bucket);
    }
  }

  // Sort by month and compute cumulative
  const sorted = Array.from(monthBuckets.entries()).sort(([a], [b]) =>
    a.localeCompare(b)
  );

  let cumulative = 0;
  const monthlySchedule: RevRecMonthProjection[] = sorted.map(
    ([month, data]) => {
      const totalRecognized = data.closed + data.projected;
      cumulative += totalRecognized;
      return {
        month,
        closedRecognized: roundTo(data.closed, 2),
        projectedRecognized: roundTo(data.projected, 2),
        totalRecognized: roundTo(totalRecognized, 2),
        deferred: roundTo(data.deferred, 2),
        cumulative: roundTo(cumulative, 2),
      };
    }
  );

  return {
    monthlySchedule,
    totalClosedRevenue: roundTo(totalClosedRevenue, 2),
    totalProjectedRevenue: roundTo(totalProjectedRevenue, 2),
    totalCombined: roundTo(totalClosedRevenue + totalProjectedRevenue, 2),
  };
}

// ─── Renewal Projection ─────────────────────────────────────────

function projectRenewals(
  deals: PipelineDeal[],
  dealLineItems: Map<string, LineItemInfo[]>,
  includeProjected: boolean
): RenewalProjection {
  const entries: RenewalEntry[] = [];
  const renewalsByMonth: Record<
    string,
    { count: number; amount: number; weighted: number }
  > = {};

  let totalRenewalValue = 0;
  let weightedRenewalValue = 0;

  for (const deal of deals) {
    if (!deal.isClosedWon && !includeProjected) continue;
    if (!deal.isClosedWon && deal.probability <= 0) continue;

    const closeDate = new Date(deal.closeDate);
    const lineItems = dealLineItems.get(deal.hubspotId);

    // Determine term months — from line items or deal-level
    let termMonths = deal.termMonths ?? 12;

    if (lineItems && lineItems.length > 0) {
      // Use max term from line items
      const maxTerm = Math.max(
        ...lineItems.map(
          (li) =>
            li.termMonths ?? parseBillingPeriodMonths(li.billingPeriod) ?? 1
        )
      );
      if (maxTerm > 1) termMonths = maxTerm;
    }

    // Only project renewals for recurring deals (term > 1 month)
    if (termMonths <= 1) continue;

    // Calculate renewal date: close date + term months
    const billingStart = deal.billingStartDate
      ? new Date(deal.billingStartDate)
      : new Date(
          Date.UTC(closeDate.getUTCFullYear(), closeDate.getUTCMonth() + 1, 1)
        );

    const renewalDate = addMonths(billingStart, termMonths);
    const renewalDateStr = format(renewalDate, "yyyy-MM-dd");
    const renewalMonth = format(renewalDate, "yyyy-MM");

    const renewalAmount = deal.amount * deal.fxRate;
    const weighted = renewalAmount * (deal.probability / 100);

    entries.push({
      dealHubspotId: deal.hubspotId,
      dealName: deal.dealName,
      renewalDate: renewalDateStr,
      renewalAmount: roundTo(renewalAmount, 2),
      termMonths,
      isFromPipeline: !deal.isClosedWon,
      probability: deal.probability,
    });

    totalRenewalValue += renewalAmount;
    weightedRenewalValue += weighted;

    if (!renewalsByMonth[renewalMonth]) {
      renewalsByMonth[renewalMonth] = { count: 0, amount: 0, weighted: 0 };
    }
    renewalsByMonth[renewalMonth].count++;
    renewalsByMonth[renewalMonth].amount += renewalAmount;
    renewalsByMonth[renewalMonth].weighted += weighted;
  }

  // Round the monthly values
  for (const month of Object.keys(renewalsByMonth)) {
    renewalsByMonth[month].amount = roundTo(renewalsByMonth[month].amount, 2);
    renewalsByMonth[month].weighted = roundTo(
      renewalsByMonth[month].weighted,
      2
    );
  }

  // Sort entries by renewal date
  entries.sort((a, b) => a.renewalDate.localeCompare(b.renewalDate));

  return {
    upcomingRenewals: entries,
    totalRenewalValue: roundTo(totalRenewalValue, 2),
    weightedRenewalValue: roundTo(weightedRenewalValue, 2),
    renewalsByMonth,
  };
}

// ─── Cash Projection ────────────────────────────────────────────

function composeCashProjection(
  revRec: RevRecProjection,
  renewals: RenewalProjection
): CashProjection {
  // Merge rev-rec recognized amounts with renewal bookings by month
  const allMonths = new Set<string>();

  for (const m of revRec.monthlySchedule) {
    allMonths.add(m.month);
  }
  for (const month of Object.keys(renewals.renewalsByMonth)) {
    // Convert "2026-04-15" format renewal dates to "2026-04" month format
    allMonths.add(month.substring(0, 7));
  }

  const sorted = Array.from(allMonths).sort();
  let cumulative = 0;

  const monthlyProjection: CashMonthProjection[] = sorted.map((month) => {
    const revRecMonth = revRec.monthlySchedule.find((m) => m.month === month);
    const recognized = revRecMonth?.totalRecognized ?? 0;

    const renewalMonth = renewals.renewalsByMonth[month];
    const renewalAmount = renewalMonth?.weighted ?? 0;

    const netCash = recognized + renewalAmount;
    cumulative += netCash;

    return {
      month,
      recognized: roundTo(recognized, 2),
      renewals: roundTo(renewalAmount, 2),
      netCash: roundTo(netCash, 2),
      cumulative: roundTo(cumulative, 2),
    };
  });

  return {
    monthlyProjection,
    totalNetCash: roundTo(cumulative, 2),
  };
}
