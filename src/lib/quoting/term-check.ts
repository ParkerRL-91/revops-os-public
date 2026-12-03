/**
 * Post-push reconciliation with HubSpot's own term figures. Pure and client-safe, so the
 * line step can word the warning the push recorded.
 */
import type { DealContext } from "./context";
import { quoteTermTotals, termInputOf } from "./render-doc";
import { lineTerm } from "./term";

export interface TermCheckLine {
  hubspotId: string;
  name: string;
  quoteTcv: number;
  hubspotTcv: number | null;
  quoteAcv: number;
  hubspotAcv: number | null;
}

export interface TermCheck {
  checkedAt: string;
  /** "unavailable": HubSpot returned no hs_tcv on the deal or any line, so nothing could be compared. */
  status: "match" | "mismatch" | "unavailable";
  quote: { tcv: number; acv: number };
  /**
   * HubSpot's figures: the deal's hs_tcv / hs_acv where HubSpot fills them, else the sums of the lines'
   * (a portal can leave the deal amount empty). `dealAmount` is the deal amount, for information only.
   */
  hubspot: { tcv: number | null; acv: number | null; source: "deal" | "lines" | null; dealAmount: number | null };
  /** Lines whose hs_tcv or hs_acv differ from the quote's by more than a cent. */
  lines: TermCheckLine[];
}

const num = (value: string | null | undefined): number | null => {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const centsOf = (n: number) => Math.round(n * 100);

/**
 * Pure: compares the quote's TCV and ACV (term.ts over the read-back lines) with HubSpot's own
 * hs_tcv / hs_acv, per line and in total. A difference over one cent is a mismatch. Never changes a value.
 */
export function reconcileTermFigures(ctx: Pick<DealContext, "deal" | "lineItems" | "rawLineItems">, now: Date = new Date()): TermCheck {
  const lines: TermCheckLine[] = [];
  let lineTcvSum = 0;
  let lineAcvSum = 0;
  let linesWithTcv = 0;
  let linesWithAcv = 0;
  for (const [i, item] of ctx.lineItems.entries()) {
    if (!item.id) continue;
    const raw = ctx.rawLineItems?.[i] ?? {};
    const t = lineTerm(termInputOf(item));
    const hubspotTcv = num(raw.hs_tcv);
    const hubspotAcv = num(raw.hs_acv);
    if (hubspotTcv !== null) {
      linesWithTcv++;
      lineTcvSum += centsOf(hubspotTcv);
    }
    if (hubspotAcv !== null) {
      linesWithAcv++;
      lineAcvSum += centsOf(hubspotAcv);
    }
    const off = (hubspotTcv !== null && Math.abs(centsOf(hubspotTcv) - t.termCents) > 1) || (hubspotAcv !== null && Math.abs(centsOf(hubspotAcv) - t.annualCents) > 1);
    if (off) lines.push({ hubspotId: item.id, name: item.name, quoteTcv: t.termCents / 100, hubspotTcv, quoteAcv: t.annualCents / 100, hubspotAcv });
  }
  const totals = quoteTermTotals(ctx.lineItems);
  const dealTcv = num(ctx.deal.hs_tcv);
  const dealAcv = num(ctx.deal.hs_acv);
  const source = dealTcv !== null ? "deal" : linesWithTcv > 0 ? "lines" : null;
  const hubspotTcv = dealTcv ?? (linesWithTcv > 0 ? lineTcvSum / 100 : null);
  const hubspotAcv = dealAcv ?? (linesWithAcv > 0 ? lineAcvSum / 100 : null);
  const totalOff =
    (hubspotTcv !== null && Math.abs(centsOf(hubspotTcv) - centsOf(totals.tcv)) > 1) || (hubspotAcv !== null && Math.abs(centsOf(hubspotAcv) - centsOf(totals.acv)) > 1);
  return {
    checkedAt: now.toISOString(),
    status: source === null ? "unavailable" : totalOff || lines.length > 0 ? "mismatch" : "match",
    quote: { tcv: totals.tcv, acv: totals.acv },
    hubspot: { tcv: hubspotTcv, acv: hubspotAcv, source, dealAmount: num(ctx.deal.amount) },
    lines,
  };
}

/** "HubSpot calculates total contract value X; this quote shows Y." The warning the line step and builder show. */
export function termCheckMessage(check: Pick<TermCheck, "status" | "quote" | "hubspot">, format: (n: number) => string): string | null {
  if (check.status !== "mismatch") return null;
  if (check.hubspot.tcv !== null && centsOf(check.hubspot.tcv) !== centsOf(check.quote.tcv)) {
    return `HubSpot calculates total contract value ${format(check.hubspot.tcv)}; this quote shows ${format(check.quote.tcv)}.`;
  }
  if (check.hubspot.acv !== null && centsOf(check.hubspot.acv) !== centsOf(check.quote.acv)) {
    return `HubSpot calculates annual contract value ${format(check.hubspot.acv)}; this quote shows ${format(check.quote.acv)}.`;
  }
  return "HubSpot calculates a different contract value on some lines than this quote shows.";
}

