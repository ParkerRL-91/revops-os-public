/**
 * Multi-touch attribution engine.
 *
 * Computes revenue attribution across source channels using four models:
 *   - first-touch: 100% credit to hs_analytics_source (first known source)
 *   - last-touch: 100% credit to hs_analytics_source_data_2 or latest source
 *   - linear: equal split across all known touches
 *   - time-decay: exponential weighting toward close date (configurable half-life)
 *
 * Operates on closed-won deals from crm_objects, grouping by
 * properties->>'hs_analytics_source'.
 *
 * Pure business logic — no DB calls, fully testable.
 */

export type MultiTouchModel =
  | "first-touch"
  | "last-touch"
  | "linear"
  | "time-decay";

export interface MultiTouchDeal {
  id: string;
  amount: number;
  closeDate: string; // ISO date string
  pipeline: string | null;
  /** First touch source from hs_analytics_source */
  firstSource: string | null;
  /** Last touch source from hs_analytics_source_data_2 or latest_source */
  lastSource: string | null;
  /** All known touch sources (deduped, ordered by time if possible) */
  allSources: string[];
  /** Timestamps of each touch (parallel to allSources) for time-decay. ISO strings. */
  touchTimestamps: (string | null)[];
}

export interface ChannelAttribution {
  channel: string;
  pipeline: number; // total ACV credit (pipeline value)
  revenue: number; // closed-won ACV credit
  dealCount: number;
  avgDealSize: number;
}

export interface MultiTouchResult {
  channels: ChannelAttribution[];
  model: MultiTouchModel;
  totalDeals: number;
  totalRevenue: number;
}

export interface MultiTouchOptions {
  /** Half-life in days for time-decay model. Default: 14 */
  halfLifeDays?: number;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function computeMultiTouchAttribution(
  deals: MultiTouchDeal[],
  model: MultiTouchModel,
  options?: MultiTouchOptions
): MultiTouchResult {
  const halfLife = options?.halfLifeDays ?? 14;
  const accumulator: Record<
    string,
    { pipeline: number; revenue: number; dealCount: number }
  > = {};

  for (const deal of deals) {
    const credits = computeCreditsForDeal(deal, model, halfLife);
    for (const { channel, weight } of credits) {
      if (!accumulator[channel]) {
        accumulator[channel] = { pipeline: 0, revenue: 0, dealCount: 0 };
      }
      accumulator[channel].pipeline += deal.amount * weight;
      accumulator[channel].revenue += deal.amount * weight;
      accumulator[channel].dealCount += weight;
    }
  }

  const totalRevenue = deals.reduce((s, d) => s + d.amount, 0);

  const channels: ChannelAttribution[] = Object.entries(accumulator)
    .map(([channel, agg]) => ({
      channel,
      pipeline: Math.round(agg.pipeline * 100) / 100,
      revenue: Math.round(agg.revenue * 100) / 100,
      dealCount: Math.round(agg.dealCount * 10) / 10,
      avgDealSize:
        agg.dealCount > 0
          ? Math.round((agg.revenue / agg.dealCount) * 100) / 100
          : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  return {
    channels,
    model,
    totalDeals: deals.length,
    totalRevenue: Math.round(totalRevenue * 100) / 100,
  };
}

// ---------------------------------------------------------------------------
// Per-deal credit computation
// ---------------------------------------------------------------------------

interface Credit {
  channel: string;
  weight: number;
}

function computeCreditsForDeal(
  deal: MultiTouchDeal,
  model: MultiTouchModel,
  halfLifeDays: number
): Credit[] {
  switch (model) {
    case "first-touch":
      return firstTouchCredits(deal);
    case "last-touch":
      return lastTouchCredits(deal);
    case "linear":
      return linearCredits(deal);
    case "time-decay":
      return timeDecayCredits(deal, halfLifeDays);
  }
}

/**
 * First Touch: 100% credit to the first known source.
 */
function firstTouchCredits(deal: MultiTouchDeal): Credit[] {
  const channel = deal.firstSource ?? deal.allSources[0] ?? null;
  if (!channel) return [];
  return [{ channel, weight: 1.0 }];
}

/**
 * Last Touch: 100% credit to the last known source.
 * Prefers hs_analytics_source_data_2 (lastSource), then last allSources entry,
 * then falls back to firstSource.
 */
function lastTouchCredits(deal: MultiTouchDeal): Credit[] {
  const channel =
    deal.lastSource ??
    deal.allSources[deal.allSources.length - 1] ??
    deal.firstSource ??
    null;
  if (!channel) return [];
  return [{ channel, weight: 1.0 }];
}

/**
 * Linear: equal credit split across all known unique touch sources.
 */
function linearCredits(deal: MultiTouchDeal): Credit[] {
  const sources = getUniqueSources(deal);
  if (sources.length === 0) return [];
  const weight = 1.0 / sources.length;
  return sources.map((channel) => ({ channel, weight }));
}

/**
 * Time Decay: exponential weighting toward close date.
 * weight(t) = 2^(-(closeDate - touchDate) / halfLife)
 *
 * Touches closer to the close date get higher weight.
 * When timestamps are missing, we fall back to positional ordering:
 * earlier sources get lower indices (further from close).
 */
function timeDecayCredits(
  deal: MultiTouchDeal,
  halfLifeDays: number
): Credit[] {
  const sources = getUniqueSources(deal);
  if (sources.length === 0) return [];
  if (sources.length === 1) return [{ channel: sources[0], weight: 1.0 }];

  const closeDateMs = new Date(deal.closeDate).getTime();
  const halfLifeMs = halfLifeDays * 24 * 60 * 60 * 1000;

  // Build a map of source -> timestamp
  const sourceTimestampMap = new Map<string, number>();
  for (let i = 0; i < deal.allSources.length; i++) {
    const src = deal.allSources[i];
    const ts = deal.touchTimestamps[i];
    if (src && !sourceTimestampMap.has(src)) {
      if (ts) {
        sourceTimestampMap.set(src, new Date(ts).getTime());
      }
    }
  }

  // Compute raw weights
  const rawWeights: { channel: string; weight: number }[] = [];
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    let touchMs = sourceTimestampMap.get(src);

    if (!touchMs) {
      // Fallback: distribute evenly across the time range before close
      // Position 0 = furthest from close, position N-1 = closest
      const daysBeforeClose = (sources.length - 1 - i) * 30; // assume 30 days apart
      touchMs = closeDateMs - daysBeforeClose * 24 * 60 * 60 * 1000;
    }

    const daysBefore = Math.max(0, (closeDateMs - touchMs) / (24 * 60 * 60 * 1000));
    const weight = Math.pow(2, -daysBefore / halfLifeDays);
    rawWeights.push({ channel: src, weight });
  }

  // Normalize so weights sum to 1
  const totalWeight = rawWeights.reduce((s, w) => s + w.weight, 0);
  if (totalWeight === 0) {
    // Fallback to linear if all weights are zero
    const w = 1.0 / sources.length;
    return sources.map((channel) => ({ channel, weight: w }));
  }

  return rawWeights.map((rw) => ({
    channel: rw.channel,
    weight: rw.weight / totalWeight,
  }));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Get all unique sources for a deal, merging first/last/all sources.
 */
function getUniqueSources(deal: MultiTouchDeal): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const candidates = [
    deal.firstSource,
    ...deal.allSources,
    deal.lastSource,
  ];

  for (const src of candidates) {
    if (src && !seen.has(src)) {
      seen.add(src);
      result.push(src);
    }
  }

  return result;
}
