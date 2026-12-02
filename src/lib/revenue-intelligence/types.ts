/**
 * Revenue Intelligence Types
 *
 * Shared types for the cross-module revenue intelligence composition layer.
 * This module joins pipeline, rev-rec, renewals, and ARR data into a
 * unified view — the pipeline-to-cash journey.
 */

// ─── Filter Input ───────────────────────────────────────────────

export interface RevenueIntelligenceFilters {
  startDate?: string; // ISO date
  endDate?: string; // ISO date
  pipeline?: string; // pipeline ID filter
  stage?: string; // deal stage filter
  owner?: string; // HubSpot owner ID filter
  includeProjected?: boolean; // include weighted pipeline deals (default true)
}

// ─── Pipeline Summary ───────────────────────────────────────────

export interface PipelineDeal {
  hubspotId: string;
  dealName: string;
  amount: number;
  amountHomeCurrency: number;
  probability: number;
  weightedAmount: number; // amount × probability
  closeDate: string;
  stage: string;
  owner: string | null;
  pipeline: string | null;
  isClosedWon: boolean;
  billingPeriod: string | null;
  termMonths: number | null;
  billingStartDate: string | null;
  currencyCode: string;
  fxRate: number;
}

export interface PipelineSummary {
  totalDeals: number;
  closedWonDeals: number;
  openDeals: number;
  totalAmount: number; // all deals (unweighted)
  closedWonAmount: number;
  weightedPipelineAmount: number; // open deals × probability
  deals: PipelineDeal[];
}

// ─── Revenue Recognition Projection ─────────────────────────────

export interface RevRecMonthProjection {
  month: string; // "2026-01"
  closedRecognized: number; // from closed-won deals
  projectedRecognized: number; // from weighted pipeline deals
  totalRecognized: number;
  deferred: number;
  cumulative: number;
}

export interface RevRecProjection {
  monthlySchedule: RevRecMonthProjection[];
  totalClosedRevenue: number;
  totalProjectedRevenue: number;
  totalCombined: number;
}

// ─── Renewal Projection ─────────────────────────────────────────

export interface RenewalEntry {
  dealHubspotId: string;
  dealName: string;
  renewalDate: string; // ISO date — when the renewal is expected
  renewalAmount: number;
  termMonths: number;
  isFromPipeline: boolean; // true if the source deal is not yet closed-won
  probability: number; // 100 for closed-won, deal probability for open
}

export interface RenewalProjection {
  upcomingRenewals: RenewalEntry[];
  totalRenewalValue: number;
  weightedRenewalValue: number;
  renewalsByMonth: Record<string, { count: number; amount: number; weighted: number }>;
}

// ─── Cash Projection ────────────────────────────────────────────

export interface CashMonthProjection {
  month: string;
  recognized: number; // revenue recognized this month
  renewals: number; // renewal bookings this month
  netCash: number; // recognized + renewals
  cumulative: number;
}

export interface CashProjection {
  monthlyProjection: CashMonthProjection[];
  totalNetCash: number;
}

// ─── Unified Output ─────────────────────────────────────────────

export interface RevenueIntelligence {
  pipeline: PipelineSummary;
  revRec: RevRecProjection;
  renewals: RenewalProjection;
  cash: CashProjection;
  metadata: {
    generatedAt: string;
    filters: RevenueIntelligenceFilters;
    dealCount: number;
    orgId: string;
  };
}
