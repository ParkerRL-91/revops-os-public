/**
 * Win Rate Engine
 *
 * Computes win rate = closed-won ÷ (closed-won + closed-lost).
 * Open deals are EXCLUDED from the denominator — this is the critical validation
 * a RevOps lead performs: checking that the number matches HubSpot by filtering to
 * the same date range and using only closed deals.
 *
 * Validation:
 *   HubSpot → Deals → Filter: Close Date range, Status: Closed Won + Closed Lost
 *   Count closed-won / total closed
 *   If this engine's number matches within 1-2 pct points, she trusts it.
 *
 * Closed-won: hs_is_closed_won = 'true'
 * Closed-lost: hs_is_closed = 'true' AND hs_is_closed_won != 'true'
 */

import { client } from "@/lib/db";
import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

export interface WinRateOverall {
  winRate: number; // 0–1
  wonCount: number;
  lostCount: number;
  totalClosed: number;
  /** Prior period win rate for trend comparison */
  priorWinRate: number | null;
  trend: "up" | "down" | "flat" | null;
  trendDelta: number | null; // pct point delta
}

export interface RepWinRate {
  ownerId: string;
  wonCount: number;
  lostCount: number;
  winRate: number;
  avgDaysToCloseLost: number | null;
  avgDealSizeWon: number;
}

export interface SourceWinRate {
  source: string;
  wonCount: number;
  lostCount: number;
  winRate: number;
}

export interface AcvBandWinRate {
  band: string;
  minAmount: number;
  maxAmount: number | null; // null = unlimited
  wonCount: number;
  lostCount: number;
  winRate: number;
}

export interface WinRateResult {
  overall: WinRateOverall;
  byRep: RepWinRate[];
  bySource: SourceWinRate[];
  byAcvBand: AcvBandWinRate[];
}

const DEFAULT_ACV_BANDS = [
  { band: "<$10K", min: 0, max: 10000 },
  { band: "$10K–$50K", min: 10000, max: 50000 },
  { band: "$50K–$100K", min: 50000, max: 100000 },
  { band: "$100K+", min: 100000, max: null },
];

export interface WinRateEngineInput {
  orgId: string;
  startDate: string; // ISO date
  endDate: string;   // ISO date
  pipeline?: string;
  owner?: string;
}

export async function computeWinRate(input: WinRateEngineInput): Promise<WinRateResult> {
  const { orgId, startDate, endDate } = input;

  // Build filter clauses
  const params: (string | null)[] = [orgId, startDate, endDate];
  let extraWhere = "";
  let paramIdx = 4;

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

  // ─── Overall win rate ───────────────────────────────────────
  const overallRows = await client.unsafe<Array<{
    won_count: string;
    lost_count: string;
  }>>(
    `SELECT
      COUNT(*) FILTER (WHERE properties->>'hs_is_closed_won' = 'true') AS won_count,
      COUNT(*) FILTER (
        WHERE properties->>'hs_is_closed' = 'true'
          AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')
      ) AS lost_count
    FROM crm_objects
    WHERE org_id = $1
      AND object_type = 'deals'
      AND (properties->>'hs_is_closed' = 'true' OR properties->>'hs_is_closed_won' = 'true')
      AND (properties->>'closedate')::date >= $2::date
      AND (properties->>'closedate')::date <= $3::date
      ${extraWhere}`,
    params
  );

  const wonCount = Number(overallRows[0]?.won_count) || 0;
  const lostCount = Number(overallRows[0]?.lost_count) || 0;
  const totalClosed = wonCount + lostCount;
  const winRate = totalClosed > 0 ? wonCount / totalClosed : 0;

  // Prior period — equal-length window immediately before startDate
  const start = new Date(startDate);
  const end = new Date(endDate);
  const daysDiff = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
  const priorEnd = new Date(start.getTime() - 24 * 60 * 60 * 1000);
  const priorStart = new Date(priorEnd.getTime() - daysDiff * 24 * 60 * 60 * 1000);

  const priorParams: (string | null)[] = [orgId, priorStart.toISOString().slice(0, 10), priorEnd.toISOString().slice(0, 10)];
  let priorExtra = "";
  let priorIdx = 4;
  if (input.pipeline) { priorExtra += ` AND properties->>'pipeline' = $${priorIdx}`; priorParams.push(input.pipeline); priorIdx++; }
  if (input.owner) { priorExtra += ` AND properties->>'hubspot_owner_id' = $${priorIdx}`; priorParams.push(input.owner); }

  const priorRows = await client.unsafe<Array<{ won_count: string; lost_count: string }>>(
    `SELECT
      COUNT(*) FILTER (WHERE properties->>'hs_is_closed_won' = 'true') AS won_count,
      COUNT(*) FILTER (
        WHERE properties->>'hs_is_closed' = 'true'
          AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')
      ) AS lost_count
    FROM crm_objects
    WHERE org_id = $1
      AND object_type = 'deals'
      AND (properties->>'hs_is_closed' = 'true' OR properties->>'hs_is_closed_won' = 'true')
      AND (properties->>'closedate')::date >= $2::date
      AND (properties->>'closedate')::date <= $3::date
      ${priorExtra}`,
    priorParams
  );

  const priorWon = Number(priorRows[0]?.won_count) || 0;
  const priorLost = Number(priorRows[0]?.lost_count) || 0;
  const priorTotal = priorWon + priorLost;
  const priorWinRate = priorTotal > 0 ? priorWon / priorTotal : null;
  const trendDelta = priorWinRate !== null ? winRate - priorWinRate : null;
  const trend = trendDelta === null ? null : trendDelta > 0.005 ? "up" : trendDelta < -0.005 ? "down" : "flat";

  // ─── By Rep ──────────────────────────────────────────────────
  const repRows = await client.unsafe<Array<{
    owner_id: string | null;
    won_count: string;
    lost_count: string;
    avg_days_lost: string | null;
    avg_deal_size_won: string;
  }>>(
    `SELECT
      properties->>'hubspot_owner_id' AS owner_id,
      COUNT(*) FILTER (WHERE properties->>'hs_is_closed_won' = 'true') AS won_count,
      COUNT(*) FILTER (
        WHERE properties->>'hs_is_closed' = 'true'
          AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')
      ) AS lost_count,
      AVG(
        EXTRACT(EPOCH FROM (
          (properties->>'closedate')::timestamp - (properties->>'createdate')::timestamp
        )) / 86400.0
      ) FILTER (
        WHERE properties->>'hs_is_closed' = 'true'
          AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')
          AND properties->>'createdate' IS NOT NULL
      ) AS avg_days_lost,
      COALESCE(AVG(${dealAmountHomeCurrencySql()}) FILTER (
        WHERE properties->>'hs_is_closed_won' = 'true'
          AND properties->>'amount' IS NOT NULL
      ), 0) AS avg_deal_size_won
    FROM crm_objects
    WHERE org_id = $1
      AND object_type = 'deals'
      AND (properties->>'hs_is_closed' = 'true' OR properties->>'hs_is_closed_won' = 'true')
      AND (properties->>'closedate')::date >= $2::date
      AND (properties->>'closedate')::date <= $3::date
      ${extraWhere}
    GROUP BY owner_id
    ORDER BY won_count DESC`,
    params
  );

  const byRep: RepWinRate[] = repRows.map((r) => {
    const w = Number(r.won_count) || 0;
    const l = Number(r.lost_count) || 0;
    const t = w + l;
    return {
      ownerId: r.owner_id ?? "unknown",
      wonCount: w,
      lostCount: l,
      winRate: t > 0 ? w / t : 0,
      avgDaysToCloseLost: r.avg_days_lost !== null ? Math.round(Number(r.avg_days_lost)) : null,
      avgDealSizeWon: Math.round(Number(r.avg_deal_size_won) || 0),
    };
  });

  // ─── By Source ───────────────────────────────────────────────
  const sourceRows = await client.unsafe<Array<{
    source: string | null;
    won_count: string;
    lost_count: string;
  }>>(
    `SELECT
      COALESCE(NULLIF(properties->>'hs_analytics_source', ''), 'Unknown') AS source,
      COUNT(*) FILTER (WHERE properties->>'hs_is_closed_won' = 'true') AS won_count,
      COUNT(*) FILTER (
        WHERE properties->>'hs_is_closed' = 'true'
          AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')
      ) AS lost_count
    FROM crm_objects
    WHERE org_id = $1
      AND object_type = 'deals'
      AND (properties->>'hs_is_closed' = 'true' OR properties->>'hs_is_closed_won' = 'true')
      AND (properties->>'closedate')::date >= $2::date
      AND (properties->>'closedate')::date <= $3::date
      ${extraWhere}
    GROUP BY source
    ORDER BY won_count DESC`,
    params
  );

  const bySource: SourceWinRate[] = sourceRows.map((r) => {
    const w = Number(r.won_count) || 0;
    const l = Number(r.lost_count) || 0;
    const t = w + l;
    return {
      source: r.source ?? "Unknown",
      wonCount: w,
      lostCount: l,
      winRate: t > 0 ? w / t : 0,
    };
  });

  // ─── By ACV Band ─────────────────────────────────────────────
  const acvBands: AcvBandWinRate[] = [];
  for (const band of DEFAULT_ACV_BANDS) {
    const bandParams: (string | number | null)[] = [orgId, startDate, endDate, band.min];
    let bandWhere = `AND ${dealAmountHomeCurrencySql()} >= $4`;
    if (band.max !== null) {
      bandWhere += ` AND ${dealAmountHomeCurrencySql()} < $5`;
      bandParams.push(band.max);
    }
    // Add pipeline/owner filters
    let bandExtra = "";
    let bandIdx = bandParams.length + 1;
    if (input.pipeline) { bandExtra += ` AND properties->>'pipeline' = $${bandIdx}`; bandParams.push(input.pipeline); bandIdx++; }
    if (input.owner) { bandExtra += ` AND properties->>'hubspot_owner_id' = $${bandIdx}`; bandParams.push(input.owner); }

    const bandRows = await client.unsafe<Array<{ won_count: string; lost_count: string }>>(
      `SELECT
        COUNT(*) FILTER (WHERE properties->>'hs_is_closed_won' = 'true') AS won_count,
        COUNT(*) FILTER (
          WHERE properties->>'hs_is_closed' = 'true'
            AND (properties->>'hs_is_closed_won' IS NULL OR properties->>'hs_is_closed_won' != 'true')
        ) AS lost_count
      FROM crm_objects
      WHERE org_id = $1
        AND object_type = 'deals'
        AND (properties->>'hs_is_closed' = 'true' OR properties->>'hs_is_closed_won' = 'true')
        AND (properties->>'closedate')::date >= $2::date
        AND (properties->>'closedate')::date <= $3::date
        AND properties->>'amount' IS NOT NULL
        AND properties->>'amount' != ''
        ${bandWhere}
        ${bandExtra}`,
      bandParams
    );

    const w = Number(bandRows[0]?.won_count) || 0;
    const l = Number(bandRows[0]?.lost_count) || 0;
    const t = w + l;
    if (t > 0) {
      acvBands.push({
        band: band.band,
        minAmount: band.min,
        maxAmount: band.max,
        wonCount: w,
        lostCount: l,
        winRate: t > 0 ? w / t : 0,
      });
    }
  }

  return {
    overall: {
      winRate,
      wonCount,
      lostCount,
      totalClosed,
      priorWinRate,
      trend,
      trendDelta,
    },
    byRep,
    bySource,
    byAcvBand: acvBands,
  };
}
