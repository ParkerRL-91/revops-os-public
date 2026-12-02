/**
 * Pure function to compute waterfall movement segments from two pipeline snapshots.
 *
 * Given a start snapshot and end snapshot (arrays of deal records), produces
 * 7 movement segments with deal-level detail:
 *   Created, Pulled In, Value Increased, Pushed Out, Value Decreased, Won, Lost
 *
 * A deal can appear in multiple segments (e.g., Pulled In AND Value Increased).
 * Mathematical integrity: Starting + positive segments - negative segments = Ending.
 *
 * When `closeDateRange` is provided, the waterfall is scoped to deals whose close
 * date falls within the range. "Pushed Out" then includes deals whose close date
 * moved BEYOND the range, and "Pulled In" includes deals that moved INTO the range.
 */

export interface SnapshotDeal {
  deal_id: string;
  name?: string;
  amount: number;
  stage: string | null;
  probability: number | null;
  owner_id: string | null;
  close_date: string | null;
  pipeline: string | null;
  forecast_category: string | null;
  is_closed: boolean;
  next_step?: string | null;
}

export interface WaterfallDeal {
  id: string;
  name: string;
  amount: number;
  closeDate: string | null;
  stage: string | null;
  nextStep: string | null;
  previousAmount?: number;
  previousCloseDate?: string | null;
  delta?: number;
}

export interface WaterfallSegmentResult {
  total: number;
  count: number;
  deals: WaterfallDeal[];
}

export interface WaterfallDiffResult {
  startingValue: number;
  endingValue: number;
  segments: {
    created: WaterfallSegmentResult;
    pulledIn: WaterfallSegmentResult;
    valueIncreased: WaterfallSegmentResult;
    pushedOut: WaterfallSegmentResult;
    valueDecreased: WaterfallSegmentResult;
    won: WaterfallSegmentResult;
    lost: WaterfallSegmentResult;
  };
}

export interface WaterfallOptions {
  /** When set, waterfall is scoped to deals closing within this range */
  closeDateRange?: { from: string; to: string };
  /**
   * When true, each deal's value is amount × (probability / 100).
   * Produces a risk-adjusted / expected-value waterfall.
   * Probability is expected in 0–100 scale (as stored in pipeline_snapshots).
   */
  weighted?: boolean;
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Return a deal's effective amount.
 * In weighted mode: amount × (probability / 100).
 * probability is stored 0–100 in pipeline_snapshots.
 */
function getAmount(deal: SnapshotDeal, weighted?: boolean): number {
  const raw = deal.amount || 0;
  if (!weighted) return raw;
  const prob = deal.probability != null
    ? Math.max(0, Math.min(deal.probability, 100))
    : 0;
  return raw * (prob / 100);
}

function makeDeal(
  snap: SnapshotDeal,
  prev?: SnapshotDeal,
  delta?: number
): WaterfallDeal {
  return {
    id: snap.deal_id,
    name: snap.name || "Unnamed Deal",
    amount: round(snap.amount || 0),
    closeDate: snap.close_date,
    stage: snap.stage,
    nextStep: snap.next_step || null,
    previousAmount: prev ? round(prev.amount || 0) : undefined,
    previousCloseDate: prev ? prev.close_date : undefined,
    delta: delta != null ? round(delta) : undefined,
  };
}

function emptySegment(): WaterfallSegmentResult {
  return { total: 0, count: 0, deals: [] };
}

function addDeal(
  segment: WaterfallSegmentResult,
  deal: WaterfallDeal,
  value: number
): void {
  segment.deals.push(deal);
  segment.total = round(segment.total + value);
  segment.count++;
}

/**
 * Check if a deal's close date falls within the given range (inclusive).
 * Compares YYYY-MM-DD strings lexicographically.
 */
function isInScope(
  deal: SnapshotDeal,
  range: { from: string; to: string } | undefined
): boolean {
  if (!range) return true; // no filter = all deals in scope
  if (!deal.close_date) return false; // no close date = out of scope
  // Compare date portion only (first 10 chars of ISO string)
  const cd = deal.close_date.slice(0, 10);
  return cd >= range.from && cd <= range.to;
}

export function computeWaterfallSegments(
  startSnapshot: SnapshotDeal[],
  endSnapshot: SnapshotDeal[],
  options?: WaterfallOptions
): WaterfallDiffResult {
  const cdRange = options?.closeDateRange;
  const weighted = options?.weighted ?? false;

  const startMap = new Map<string, SnapshotDeal>();
  const endMap = new Map<string, SnapshotDeal>();

  for (const deal of startSnapshot) startMap.set(deal.deal_id, deal);
  for (const deal of endSnapshot) endMap.set(deal.deal_id, deal);

  // Starting value: sum of open, in-scope deals in start snapshot.
  // Closed deals (won or lost) are always excluded regardless of the weighted flag.
  const startingValue = round(
    startSnapshot
      .filter((d) => !d.is_closed && isInScope(d, cdRange))
      .reduce((sum, d) => sum + getAmount(d, weighted), 0)
  );

  // Ending value: sum of open, in-scope deals in end snapshot.
  // Closed deals (won or lost) are always excluded.
  const endingValue = round(
    endSnapshot
      .filter((d) => !d.is_closed && isInScope(d, cdRange))
      .reduce((sum, d) => sum + getAmount(d, weighted), 0)
  );

  const created = emptySegment();
  const pulledIn = emptySegment();
  const valueIncreased = emptySegment();
  const pushedOut = emptySegment();
  const valueDecreased = emptySegment();
  const won = emptySegment();
  const lost = emptySegment();

  // All unique deal IDs across both snapshots
  const allDealIds = new Set([...startMap.keys(), ...endMap.keys()]);

  for (const dealId of allDealIds) {
    const startDeal = startMap.get(dealId);
    const endDeal = endMap.get(dealId);

    const startInScope = startDeal ? !startDeal.is_closed && isInScope(startDeal, cdRange) : false;
    const endInScope = endDeal ? !endDeal.is_closed && isInScope(endDeal, cdRange) : false;

    // ── Deal only in end snapshot ────────────────────────────
    if (!startDeal && endDeal) {
      if (endInScope) {
        addDeal(created, makeDeal(endDeal), getAmount(endDeal, weighted));
      }
      continue;
    }

    // ── Deal only in start snapshot ──────────────────────────
    if (startDeal && !endDeal) {
      if (startInScope) {
        addDeal(lost, makeDeal(startDeal), getAmount(startDeal, weighted));
      }
      continue;
    }

    // ── Deal in both snapshots ───────────────────────────────
    if (startDeal && endDeal) {
      const wasOpen = !startDeal.is_closed;
      const isNowClosed = endDeal.is_closed;

      // --- Scope transitions (only when close date filter is active) ---
      if (cdRange) {
        // Deal was in-scope at start but moved OUT of scope at end (still open)
        // → Pushed Out of the close date range
        if (startInScope && !endInScope && wasOpen && !isNowClosed) {
          addDeal(pushedOut, makeDeal(endDeal, startDeal), getAmount(startDeal, weighted));
          continue;
        }

        // Deal was NOT in-scope at start but moved INTO scope at end
        // → Pulled In to the close date range
        if (!startInScope && endInScope && wasOpen) {
          addDeal(pulledIn, makeDeal(endDeal, startDeal), getAmount(endDeal, weighted));
          continue;
        }

        // Deal was out of scope at both → ignore
        if (!startInScope && !endInScope) {
          continue;
        }
      }

      // --- Standard segment logic (deal in scope at both, or no filter) ---

      // WON: was open and in-scope, now closed-won
      if (startInScope && wasOpen && isNowClosed && endDeal.probability === 100) {
        // In weighted mode the won bar reflects the expected value at start (startDeal's weighted amount).
        addDeal(won, makeDeal(endDeal, startDeal), getAmount(startDeal, weighted));
        continue;
      }

      // LOST: was open and in-scope, now closed (not won)
      if (startInScope && wasOpen && isNowClosed) {
        // In weighted mode the lost bar reflects the expected value at start.
        addDeal(lost, makeDeal(endDeal, startDeal), getAmount(startDeal, weighted));
        continue;
      }

      // For deals that remain open in both snapshots and in scope
      if (wasOpen && !isNowClosed && startInScope && endInScope) {
        const startAmt = getAmount(startDeal, weighted);
        const endAmt = getAmount(endDeal, weighted);

        // CLOSE DATE MOVEMENT (within the scope — standard date comparison)
        const startClose = startDeal.close_date;
        const endClose = endDeal.close_date;
        if (startClose && endClose && startClose !== endClose) {
          if (endClose < startClose) {
            addDeal(pulledIn, makeDeal(endDeal, startDeal), endAmt);
          } else {
            addDeal(pushedOut, makeDeal(endDeal, startDeal), endAmt);
          }
        }

        // VALUE CHANGES (or probability changes in weighted mode)
        const amountDelta = endAmt - startAmt;
        if (amountDelta > 0.01) {
          addDeal(
            valueIncreased,
            makeDeal(endDeal, startDeal, amountDelta),
            amountDelta
          );
        } else if (amountDelta < -0.01) {
          addDeal(
            valueDecreased,
            makeDeal(endDeal, startDeal, amountDelta),
            Math.abs(amountDelta)
          );
        }
      }
    }
  }

  // Sort all segments by amount descending
  for (const seg of [created, pulledIn, valueIncreased, pushedOut, valueDecreased, won, lost]) {
    seg.deals.sort((a, b) => b.amount - a.amount);
  }

  return {
    startingValue,
    endingValue,
    segments: {
      created,
      pulledIn,
      valueIncreased,
      pushedOut,
      valueDecreased,
      won,
      lost,
    },
  };
}
