/**
 * Multi-touch attribution engine.
 *
 * Distributes deal ACV credit across source channels using four models:
 *   - first_touch: 100% credit to first interaction source
 *   - last_touch: 100% credit to last interaction source (hs_latest_source)
 *   - linear: equal credit across all unique sources per deal
 *   - w_shaped: 30% first-touch / 30% MQL / 30% deal-create / 10% spread across rest
 *
 * Input: arrays of DealRecord and ContactRecord (pre-fetched from DB).
 * Output: attribution credits per source channel with ACV and deal counts.
 *
 * This is pure business logic — no DB calls, fully testable.
 */

export type AttributionModel = "first_touch" | "last_touch" | "linear" | "w_shaped";

export interface DealRecord {
  id: string;
  amount: number;
  isClosedWon: boolean;
  /** Source from the deal's own hs_analytics_source */
  dealSource?: string;
  /** Associated contacts (ordered by association creation, earliest first) */
  contacts: ContactRecord[];
}

export interface ContactRecord {
  id: string;
  /** Original source (immutable, first session) */
  originalSource?: string;
  /** Latest source (most recent session) */
  latestSource?: string;
  /** Lifecycle stage at time of attribution window */
  lifecycleStage?: string;
}

export interface AttributionResult {
  source: string;
  dealCount: number;
  acvCredit: number;
  wonAcvCredit: number;
}

// ---------------------------------------------------------------------------
// Model Implementations
// ---------------------------------------------------------------------------

/**
 * First Touch: 100% credit to the earliest-associated contact's original source.
 * Falls back to deal's own hs_analytics_source if no contact has a source.
 */
export function firstTouchAttribution(deals: DealRecord[]): AttributionResult[] {
  return runAttribution(deals, (deal) => {
    const source = getFirstTouchSource(deal);
    return source ? [{ source, weight: 1.0 }] : [];
  });
}

/**
 * Last Touch: 100% credit to the latest source of the last-associated contact.
 * Falls back to deal's own hs_analytics_source.
 */
export function lastTouchAttribution(deals: DealRecord[]): AttributionResult[] {
  return runAttribution(deals, (deal) => {
    const source = getLastTouchSource(deal);
    return source ? [{ source, weight: 1.0 }] : [];
  });
}

/**
 * Linear: equal credit split across all unique source channels associated with a deal.
 */
export function linearAttribution(deals: DealRecord[]): AttributionResult[] {
  return runAttribution(deals, (deal) => {
    const sources = getAllSources(deal);
    if (sources.length === 0) return [];
    const weight = 1.0 / sources.length;
    return sources.map((source) => ({ source, weight }));
  });
}

/**
 * W-Shaped: 30% to first-touch, 30% to MQL-source (first contact that became MQL),
 * 30% to deal-create source (deal's own hs_analytics_source), 10% spread across rest.
 *
 * Degrades gracefully:
 * - If only 1 source available: 100% to it (first-touch == MQL == deal)
 * - If only 2 sources: 50/50
 * - Full 3-milestone split only when all 3 are distinct
 */
export function wShapedAttribution(deals: DealRecord[]): AttributionResult[] {
  return runAttribution(deals, (deal) => {
    const firstTouchSrc = getFirstTouchSource(deal);
    const mqlSrc = getMqlSource(deal);
    const dealCreateSrc = deal.dealSource ?? getFirstTouchSource(deal);

    // Collect the milestone sources, deduplicating
    const milestones: string[] = [];
    const seen = new Set<string>();
    for (const src of [firstTouchSrc, mqlSrc, dealCreateSrc]) {
      if (src && !seen.has(src)) {
        seen.add(src);
        milestones.push(src);
      }
    }

    // All other unique sources from contacts (middle touches)
    const allSources = getAllSources(deal);
    const middleSources = allSources.filter((s) => !seen.has(s));

    if (milestones.length === 0) return [];

    if (milestones.length === 1 && middleSources.length === 0) {
      // Only one source — give it everything
      return [{ source: milestones[0], weight: 1.0 }];
    }

    const credits: { source: string; weight: number }[] = [];

    if (milestones.length >= 3) {
      // Full W-shaped: 30/30/30/10
      credits.push({ source: milestones[0], weight: 0.3 }); // first touch
      credits.push({ source: milestones[1], weight: 0.3 }); // MQL
      credits.push({ source: milestones[2], weight: 0.3 }); // deal create
      const remainingWeight = 0.1;
      if (middleSources.length > 0) {
        const middleWeight = remainingWeight / middleSources.length;
        for (const s of middleSources) {
          credits.push({ source: s, weight: middleWeight });
        }
      } else {
        // No middle touches — give the remaining 10% to the deal-create (closing) touch
        credits[2].weight += remainingWeight;
      }
    } else if (milestones.length === 2) {
      // U-shaped degradation: 50/50
      credits.push({ source: milestones[0], weight: 0.5 });
      credits.push({ source: milestones[1], weight: 0.5 });
    } else {
      // Single milestone
      credits.push({ source: milestones[0], weight: 1.0 });
    }

    return credits;
  });
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function getFirstTouchSource(deal: DealRecord): string | undefined {
  return (
    deal.contacts[0]?.originalSource ??
    deal.dealSource
  );
}

function getLastTouchSource(deal: DealRecord): string | undefined {
  const last = deal.contacts[deal.contacts.length - 1];
  return last?.latestSource ?? last?.originalSource ?? deal.dealSource;
}

function getMqlSource(deal: DealRecord): string | undefined {
  const mqlContact = deal.contacts.find(
    (c) => c.lifecycleStage === "marketingqualifiedlead" || c.lifecycleStage === "salesqualifiedlead"
  );
  return mqlContact?.originalSource ?? mqlContact?.latestSource;
}

function getAllSources(deal: DealRecord): string[] {
  const seen = new Set<string>();
  const sources: string[] = [];

  const candidates = [
    ...deal.contacts.flatMap((c) => [c.originalSource, c.latestSource]),
    deal.dealSource,
  ];

  for (const src of candidates) {
    if (src && !seen.has(src)) {
      seen.add(src);
      sources.push(src);
    }
  }

  return sources;
}

/**
 * Core runner: applies a weight function per deal, accumulates credits.
 */
function runAttribution(
  deals: DealRecord[],
  weightFn: (deal: DealRecord) => { source: string; weight: number }[]
): AttributionResult[] {
  const accumulator: Record<string, AttributionResult> = {};

  for (const deal of deals) {
    const credits = weightFn(deal);
    if (credits.length === 0) continue;

    for (const { source, weight } of credits) {
      if (!accumulator[source]) {
        accumulator[source] = {
          source,
          dealCount: 0,
          acvCredit: 0,
          wonAcvCredit: 0,
        };
      }
      // Count the deal once per source that gets any credit (pro-rated)
      accumulator[source].dealCount += weight;
      accumulator[source].acvCredit += deal.amount * weight;
      if (deal.isClosedWon) {
        accumulator[source].wonAcvCredit += deal.amount * weight;
      }
    }
  }

  return Object.values(accumulator)
    .map((r) => ({
      ...r,
      dealCount: Math.round(r.dealCount * 10) / 10,
      acvCredit: Math.round(r.acvCredit * 100) / 100,
      wonAcvCredit: Math.round(r.wonAcvCredit * 100) / 100,
    }))
    .sort((a, b) => b.acvCredit - a.acvCredit);
}

/**
 * Run any attribution model by name.
 */
export function runAttributionModel(
  model: AttributionModel,
  deals: DealRecord[]
): AttributionResult[] {
  switch (model) {
    case "first_touch":
      return firstTouchAttribution(deals);
    case "last_touch":
      return lastTouchAttribution(deals);
    case "linear":
      return linearAttribution(deals);
    case "w_shaped":
      return wShapedAttribution(deals);
  }
}
