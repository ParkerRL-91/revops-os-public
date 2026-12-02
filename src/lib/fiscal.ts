/**
 * Fiscal year utilities.
 *
 * The org's fiscal-year start month (1-12) is stored in
 * organizations.orgConfig.orgSettings.fiscalYearStartMonth.
 */

export type QuotaCadence = "yearly" | "quarterly" | "monthly";

export interface OrgSettings {
  fiscalYearStartMonth: number; // 1 = January … 12 = December
  defaultCurrency: string;
  orgName: string;
  defaultPipeline: string;
  quotaCadence: QuotaCadence;
}

export const DEFAULT_ORG_SETTINGS: OrgSettings = {
  fiscalYearStartMonth: 1,
  defaultCurrency: "USD",
  orgName: "",
  defaultPipeline: "",
  quotaCadence: "quarterly",
};

/**
 * Given a date and a fiscal-year start month, return the fiscal year boundaries.
 *
 * Example: fiscalYearStartMonth = 4 (April), date = 2026-06-15
 *   → { from: 2026-04-01, to: 2027-03-31 }
 *
 * Example: fiscalYearStartMonth = 4, date = 2026-02-10
 *   → { from: 2025-04-01, to: 2026-03-31 }
 */
export function getFiscalYear(
  date: Date,
  fiscalYearStartMonth: number
): { from: Date; to: Date } {
  const month = date.getMonth() + 1; // 1-12
  const year = date.getFullYear();
  const fyStartYear = month >= fiscalYearStartMonth ? year : year - 1;
  const from = new Date(fyStartYear, fiscalYearStartMonth - 1, 1);
  const to = new Date(fyStartYear + 1, fiscalYearStartMonth - 1, 0); // last day of month before next FY
  return { from, to };
}

/**
 * Given a date and fiscal year start month, return the fiscal quarter boundaries.
 * Fiscal quarters are 3-month blocks starting from fiscalYearStartMonth.
 */
export function getFiscalQuarter(
  date: Date,
  fiscalYearStartMonth: number
): { from: Date; to: Date; quarter: number } {
  const fy = getFiscalYear(date, fiscalYearStartMonth);
  const fyStartMonth = fy.from.getMonth(); // 0-indexed
  const monthsIntoFY =
    (date.getMonth() - fyStartMonth + 12) % 12;
  const quarter = Math.floor(monthsIntoFY / 3) + 1; // 1-4
  const qStartMonthOffset = (quarter - 1) * 3;
  const qStartMonth = (fyStartMonth + qStartMonthOffset) % 12;
  const qStartYear =
    fy.from.getFullYear() + Math.floor((fyStartMonth + qStartMonthOffset) / 12);
  const from = new Date(qStartYear, qStartMonth, 1);
  const toMonth = qStartMonth + 3;
  const toYear = qStartYear + Math.floor(toMonth / 12);
  const to = new Date(toYear, toMonth % 12, 0); // last day of quarter
  return { from, to, quarter };
}

// ─── Unified Period Service ───────────────────

const MONTH_ABBR = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

export interface ResolvedPeriod {
  /** ISO date string ("YYYY-MM-DD"), inclusive. */
  start: string;
  /** ISO date string ("YYYY-MM-DD"), inclusive. */
  end: string;
}

function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Fiscal-aware unified period parser — replaces the
 * three divergent period parsers previously hand-rolled in
 * `team/attainment.ts` (`quarterToDateRange`), `pipeline/coverage.ts`
 * (`periodBounds`), and the Slack digest's reuse of `quarterToDateRange`.
 * All three only ever understood `Q{N}-{YYYY}`, so a quota entered under
 * `quotaCadence: "monthly"` (period like "Jun-2026") or `"yearly"` (period
 * like "2026") was invisible to attainment/coverage — this module fixes that
 * cadence mismatch.
 *
 * Accepts three period shapes, matching what quota-management-tab.tsx
 * generates for each `QuotaCadence`:
 *   - "Q{N}-{YYYY}"   quarterly, e.g. "Q2-2026"
 *   - "{Mon}-{YYYY}"  monthly, e.g. "Jun-2026" (3-letter month abbreviation)
 *   - "{YYYY}"        yearly, e.g. "2026"
 *
 * `fiscalYearStartMonth` shifts quarter boundaries per `getFiscalQuarter`
 * (a fiscal quarter is always 3 calendar months, so "Q{N}-{YYYY}" still
 * names one unambiguous quarter — only where that quarter starts moves).
 * "{YYYY}" and "{Mon}-{YYYY}" are calendar-anchored (a year or a specific
 * named month is unambiguous regardless of fiscal start), so
 * `fiscalYearStartMonth` does not change their resolved range — this
 * matches the guarantee that `fiscalYearStartMonth=1` makes fiscal parsing
 * identical to calendar parsing for every period shape.
 *
 * With `fiscalYearStartMonth=1` (the default), "Q{N}-{YYYY}" resolves to
 * exactly the calendar-quarter range `quarterToDateRange`/`periodBounds`
 * always produced — see the parity guard test in fiscal.test.ts.
 *
 * Returns `null` for a genuinely unparseable string so callers can fall
 * back to a current-period default (coverage.ts's existing behavior)
 * instead of throwing.
 */
export function resolvePeriod(
  period: string,
  orgSettings: Pick<OrgSettings, "fiscalYearStartMonth"> = DEFAULT_ORG_SETTINGS
): ResolvedPeriod | null {
  const fiscalYearStartMonth = orgSettings.fiscalYearStartMonth ?? DEFAULT_ORG_SETTINGS.fiscalYearStartMonth;

  const quarterMatch = period.match(/^Q([1-4])-(\d{4})$/);
  if (quarterMatch) {
    const quarter = Number(quarterMatch[1]);
    const year = Number(quarterMatch[2]);
    // Anchor a reference date inside the requested fiscal quarter: fiscal
    // quarter N starts (N-1)*3 months after fiscalYearStartMonth, within
    // the fiscal year beginning in `year`.
    const fyStart = new Date(year, fiscalYearStartMonth - 1, 1);
    const refDate = new Date(fyStart.getFullYear(), fyStart.getMonth() + (quarter - 1) * 3, 15);
    const { from, to } = getFiscalQuarter(refDate, fiscalYearStartMonth);
    return { start: toIsoDate(from), end: toIsoDate(to) };
  }

  const yearMatch = period.match(/^(\d{4})$/);
  if (yearMatch) {
    const year = Number(yearMatch[1]);
    return { start: `${year}-01-01`, end: `${year}-12-31` };
  }

  const monthMatch = period.match(/^([A-Za-z]{3})-(\d{4})$/);
  if (monthMatch) {
    const monthIndex = MONTH_ABBR.findIndex(
      (m) => m.toLowerCase() === monthMatch[1].toLowerCase()
    );
    if (monthIndex === -1) return null;
    const year = Number(monthMatch[2]);
    const from = new Date(year, monthIndex, 1);
    const to = new Date(year, monthIndex + 1, 0);
    return { start: toIsoDate(from), end: toIsoDate(to) };
  }

  return null;
}
