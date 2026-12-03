/**
 * Contract term math for quotes. Pure and client-safe, so the builder, the
 * document, the PDF, the approval amount, the tokens and the push all compute the same figures.
 *
 * HubSpot semantics (HubSpot's documented line-item calculations):
 * - A line's `amount` is its per-period amount: price x quantity less discounts. It can be negative.
 * - A recurring line runs for its term (`hs_recurring_billing_period`, e.g. P36M), billed at its
 *   frequency (`recurringbillingfrequency`). Periods in term = term months x periods per year / 12.
 * - Term value (TCV contribution) = amount x periods.
 * - Annual value (ACV contribution) = amount x periods per year when the term is 12 months or more,
 *   and the term value when the term is shorter than a year.
 * - ARR contribution = amount x periods per year, recurring lines only.
 * - A one-time line (no frequency) counts once in TCV and ACV, never in ARR.
 * Every line figure is rounded half away from zero to the cent once; totals sum integer cents.
 */

// Periods per year as a fraction [numerator, denominator], so multi-year frequencies stay exact.
const FREQUENCIES: Record<string, { ppy: [number, number]; label: string; adverb: string; per: string }> = {
  weekly: { ppy: [52, 1], label: "Weekly", adverb: "weekly", per: "week" },
  biweekly: { ppy: [26, 1], label: "Every two weeks", adverb: "every two weeks", per: "2 weeks" },
  monthly: { ppy: [12, 1], label: "Monthly", adverb: "monthly", per: "month" },
  quarterly: { ppy: [4, 1], label: "Quarterly", adverb: "quarterly", per: "quarter" },
  per_six_months: { ppy: [2, 1], label: "Every six months", adverb: "semi-annually", per: "6 months" },
  annually: { ppy: [1, 1], label: "Annually", adverb: "annually", per: "year" },
  per_two_years: { ppy: [1, 2], label: "Every two years", adverb: "every two years", per: "2 years" },
  per_three_years: { ppy: [1, 3], label: "Every three years", adverb: "every three years", per: "3 years" },
  per_four_years: { ppy: [1, 4], label: "Every four years", adverb: "every four years", per: "4 years" },
  per_five_years: { ppy: [1, 5], label: "Every five years", adverb: "every five years", per: "5 years" },
};

const ALIASES: Record<string, string> = {
  yearly: "annually",
  annual: "annually",
  semiannually: "per_six_months",
  semi_annually: "per_six_months",
  semiannual: "per_six_months",
  biennial: "per_two_years",
  biennially: "per_two_years",
  triennial: "per_three_years",
  triennially: "per_three_years",
};

export const DEFAULT_TERM_MONTHS = 12;
export const MAX_TERM_MONTHS = 120;

/** HubSpot's frequency key for a raw `recurringbillingfrequency`, or null for a one-time line. */
export function normalizeFrequency(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const key = String(raw).trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!key) return null;
  const canonical = ALIASES[key] ?? key;
  return canonical in FREQUENCIES ? canonical : null;
}

/** Periods per year for a frequency (a fraction for multi-year frequencies), or null for one-time. */
export function periodsPerYear(frequency: string | null | undefined): number | null {
  const f = normalizeFrequency(frequency);
  return f ? FREQUENCIES[f].ppy[0] / FREQUENCIES[f].ppy[1] : null;
}

/** "Annually", "Monthly", ... or "One-time" for a line with no frequency. Unknown values pass through. */
export function frequencyLabel(raw: string | null | undefined): string {
  const f = normalizeFrequency(raw);
  if (f) return FREQUENCIES[f].label;
  return raw && String(raw).trim() ? String(raw) : "One-time";
}

/** "annually", "monthly", ... for running text such as the payment section. */
export function frequencyAdverb(raw: string | null | undefined): string | null {
  const f = normalizeFrequency(raw);
  return f ? FREQUENCIES[f].adverb : null;
}

/** "year", "month", "quarter", ... the unit a per-period amount is quoted per. */
export function frequencyPer(raw: string | null | undefined): string | null {
  const f = normalizeFrequency(raw);
  return f ? FREQUENCIES[f].per : null;
}

/** Months in a HubSpot ISO-8601 period (P36M, P3Y, P1Y6M), or null when absent or malformed. */
export function parsePeriodMonths(period: string | null | undefined): number | null {
  if (period === null || period === undefined) return null;
  const match = /^P(?:(\d+)Y)?(?:(\d+)M)?$/i.exec(String(period).trim());
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  const months = Number(match[1] ?? 0) * 12 + Number(match[2] ?? 0);
  return months > 0 && months <= MAX_TERM_MONTHS * 10 ? months : null;
}

/** The HubSpot period value for a term: 36 -> "P36M". */
export function periodOf(termMonths: number): string {
  return `P${termMonths}M`;
}

/** The smallest sensible default term for a frequency: a year, or one whole period when that is longer. */
export function defaultTermMonths(frequency: string | null | undefined): number {
  const f = normalizeFrequency(frequency);
  if (!f) return DEFAULT_TERM_MONTHS;
  const [num, den] = FREQUENCIES[f].ppy;
  return Math.max(DEFAULT_TERM_MONTHS, Math.round((12 * den) / num));
}

/**
 * A recurring line's term in months: `hs_recurring_billing_period`, else `hs_term_in_months`, else
 * the default for its frequency. Null for a one-time line.
 */
export function resolveTermMonths(args: { frequency: string | null | undefined; billingPeriod?: string | null; termInMonths?: string | number | null }): number | null {
  if (!normalizeFrequency(args.frequency)) return null;
  const fromPeriod = parsePeriodMonths(args.billingPeriod);
  if (fromPeriod) return fromPeriod;
  const n = Number(args.termInMonths);
  if (args.termInMonths !== null && args.termInMonths !== undefined && String(args.termInMonths).trim() !== "" && Number.isFinite(n) && n > 0) {
    return Math.round(n);
  }
  return defaultTermMonths(args.frequency);
}

const toCents = (amount: number): number => (Number.isFinite(amount) ? Math.round(amount * 100) : 0);
// Half away from zero, with a tolerance for float noise in the product (399955 x 36 / 12 is exact, x/3 may not be).
const roundAway = (x: number): number => (x < 0 ? -Math.round(-x + 1e-9) : Math.round(x + 1e-9)) || 0;

export interface TermLineInput {
  /** The per-period amount HubSpot holds: price x quantity less discounts. */
  amount: number;
  /** `recurringbillingfrequency`; null or unknown means a one-time line. */
  frequency: string | null | undefined;
  /** The line's term in months; ignored for a one-time line; defaults by frequency when absent. */
  termMonths?: number | null;
  startDate?: string | null;
}

export interface LineTermValues {
  recurring: boolean;
  termMonths: number | null;
  /** Billing periods in the term (fractional when the term is not a whole number of periods). */
  periods: number;
  amountCents: number;
  termCents: number;
  annualCents: number;
  arrCents: number;
}

/** One line's term value, annual value and ARR in cents (rules in the module comment). */
export function lineTerm(line: TermLineInput): LineTermValues {
  const amountCents = toCents(Number(line.amount));
  const f = normalizeFrequency(line.frequency);
  if (!f) return { recurring: false, termMonths: null, periods: 1, amountCents, termCents: amountCents, annualCents: amountCents, arrCents: 0 };
  const termMonths = line.termMonths && line.termMonths > 0 ? Math.round(line.termMonths) : defaultTermMonths(f);
  const [num, den] = FREQUENCIES[f].ppy;
  const periods = (termMonths * num) / (12 * den);
  const termCents = roundAway((amountCents * termMonths * num) / (12 * den));
  const arrCents = roundAway((amountCents * num) / den);
  return { recurring: true, termMonths, periods, amountCents, termCents, annualCents: termMonths >= 12 ? arrCents : termCents, arrCents };
}

export interface TermTotals {
  /** Total contract value: every line's term value. */
  tcv: number;
  /** Annual contract value: recurring annual values plus one-time fees (HubSpot's hs_acv). */
  acv: number;
  /** Annual recurring revenue: recurring lines only (HubSpot's hs_arr). */
  arr: number;
  /** One-time fees, counted once. */
  oneTime: number;
  /** Recurring lines' annual values (ACV less one-time fees). */
  recurringAnnual: number;
  /** True when some line's term value differs from its amount, i.e. the quote spans more than one billing period. */
  multiPeriod: boolean;
}

export function termTotals(lines: TermLineInput[]): TermTotals {
  let tcv = 0;
  let acv = 0;
  let arr = 0;
  let oneTime = 0;
  let recurringAnnual = 0;
  let multiPeriod = false;
  for (const line of lines) {
    const t = lineTerm(line);
    tcv += t.termCents;
    acv += t.annualCents;
    arr += t.arrCents;
    if (t.recurring) recurringAnnual += t.annualCents;
    else oneTime += t.amountCents;
    if (t.termCents !== t.amountCents) multiPeriod = true;
  }
  return { tcv: tcv / 100, acv: acv / 100, arr: arr / 100, oneTime: oneTime / 100, recurringAnnual: recurringAnnual / 100, multiPeriod };
}

// ── Dates ────────────────────────────────────────────────────────────────────

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** YYYY-MM-DD for a HubSpot date value (ISO date, ISO date-time or epoch millis), or null. */
export function toDay(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const value = String(raw).trim();
  if (!value) return null;
  if (/^\d{9,}$/.test(value)) {
    const date = new Date(Number(value));
    return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
  }
  const day = value.slice(0, 10);
  if (!DAY.test(day)) return null;
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day ? day : null;
}

/** `day` plus `months` calendar months, clamped to the month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12 + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Whole months from `from` to `to` (the day of month must be reached to count the last month). */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  let months = (ty - fy) * 12 + (tm - fm);
  if (td < fd && addMonths(from, months) > to) months -= 1;
  return months;
}

/** The last day a line starting on `start` runs for `termMonths`: 1 Apr 2027 + 36 months -> 31 Mar 2030. */
export function termEnd(start: string, termMonths: number): string {
  return addDays(addMonths(start, termMonths), -1);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "1 Apr 2027". */
export function formatDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "Apr 2027". */
export function formatMonthYear(day: string): string {
  const [y, m] = day.split("-").map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

export function formatTermMonths(months: number): string {
  return `${months} ${months === 1 ? "month" : "months"}`;
}

// ── Contract term and year-by-year schedule ─────────────────────────────────

export interface ContractTerm {
  start: string;
  /** Last day of the contract (inclusive). */
  end: string;
  months: number;
}

/** Earliest start to latest end over the dated recurring lines; null when none is dated. */
export function contractTerm(lines: TermLineInput[]): ContractTerm | null {
  let start: string | null = null;
  let end: string | null = null;
  for (const line of lines) {
    const t = lineTerm(line);
    const day = toDay(line.startDate ?? null);
    if (!t.recurring || !day || t.termMonths === null) continue;
    const last = termEnd(day, t.termMonths);
    if (start === null || day < start) start = day;
    if (end === null || last > end) end = last;
  }
  if (start === null || end === null) return null;
  return { start, end, months: monthsBetween(start, addDays(end, 1)) };
}

/** "36 months · 1 Apr 2027 – 31 Mar 2030". */
export function formatContractTerm(term: ContractTerm): string {
  return `${formatTermMonths(term.months)} · ${formatDay(term.start)} – ${formatDay(term.end)}`;
}

export interface ScheduleYear {
  /** 1-based contract year. */
  year: number;
  start: string | null;
  end: string | null;
  recurring: number;
  oneTime: number;
  total: number;
}

/**
 * The contract value by contract year. Year k runs from the contract start plus k-1 years. Each
 * recurring line's term value is spread over the months it covers (undated lines start with the
 * contract), the remainder cent on its last year, so a line's years sum to its term value; one-time
 * fees fall in Year 1. The years therefore sum to the TCV exactly.
 */
export function yearSchedule(lines: TermLineInput[]): ScheduleYear[] {
  const term = contractTerm(lines);
  const contractStart = term?.start ?? null;
  const recurringByYear = new Map<number, number>();
  let oneTimeCents = 0;
  for (const line of lines) {
    const t = lineTerm(line);
    if (!t.recurring || t.termMonths === null) {
      oneTimeCents += t.termCents;
      continue;
    }
    const day = toDay(line.startDate ?? null);
    const offset = contractStart && day ? Math.max(0, monthsBetween(contractStart, day)) : 0;
    const months = t.termMonths;
    const firstYear = Math.floor(offset / 12);
    const lastYear = Math.floor((offset + months - 1) / 12);
    let allocated = 0;
    for (let y = firstYear; y <= lastYear; y++) {
      const covered = Math.min(offset + months, (y + 1) * 12) - Math.max(offset, y * 12);
      const cents = y === lastYear ? t.termCents - allocated : roundAway((t.termCents * covered) / months);
      allocated += cents;
      recurringByYear.set(y, (recurringByYear.get(y) ?? 0) + cents);
    }
  }
  const years = Math.max(1, ...[...recurringByYear.keys()].map((y) => y + 1));
  return Array.from({ length: years }, (_, y) => {
    const recurring = recurringByYear.get(y) ?? 0;
    const oneTime = y === 0 ? oneTimeCents : 0;
    return {
      year: y + 1,
      start: contractStart ? addMonths(contractStart, y * 12) : null,
      end: contractStart ? addDays(addMonths(contractStart, (y + 1) * 12), -1) : null,
      recurring: recurring / 100,
      oneTime: oneTime / 100,
      total: (recurring + oneTime) / 100,
    };
  });
}

// ── Year lines ("<product> – Year k") ────────────────────────────────────────

/** "Platform fee – Year 2" -> { base: "Platform fee", year: 2 }. Accepts an en dash, em dash or hyphen. */
export function parseYearName(name: string | null | undefined): { base: string; year: number } | null {
  const match = /^(.*\S)\s*[–—-]\s*Year\s+(\d{1,2})$/i.exec(String(name ?? "").trim());
  return match ? { base: match[1], year: Number(match[2]) } : null;
}

export function yearName(base: string, year: number): string {
  return `${base} – Year ${year}`;
}

export interface YearGroupMember {
  /** Shared by every year of one term line. */
  group: string;
  /** 0-based year. */
  index: number;
  count: number;
  base: string;
}

/**
 * Recognizes year lines: lines of one product, named "<base> – Year 1".."Year N" (N >= 2, no gaps or
 * repeats), whose billing start dates are exactly one calendar year apart from Year 1. Each such set
 * is one term line of N twelve-month years. A product whose lines do not all fit one such set is
 * left ungrouped. Returns the membership by line id.
 */
export function groupYearLines(
  lines: Array<{ id: string; productId: string; name: string; startDate: string | null; frequency: string | null | undefined }>
): Map<string, YearGroupMember> {
  const byProduct = new Map<string, Array<{ id: string; base: string; year: number; start: string }>>();
  const rejected = new Set<string>();
  for (const line of lines) {
    if (!line.productId || !normalizeFrequency(line.frequency)) continue;
    const parsed = parseYearName(line.name);
    const start = toDay(line.startDate);
    if (!parsed || !start) {
      rejected.add(line.productId);
      continue;
    }
    const list = byProduct.get(line.productId) ?? [];
    list.push({ id: line.id, base: parsed.base, year: parsed.year, start });
    byProduct.set(line.productId, list);
  }
  const members = new Map<string, YearGroupMember>();
  for (const [productId, list] of byProduct) {
    if (rejected.has(productId) || list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.year - b.year);
    const first = sorted[0];
    const fits = sorted.every((l, k) => l.year === k + 1 && l.base === first.base && l.start === addMonths(first.start, 12 * k));
    if (!fits) continue;
    sorted.forEach((l, k) => members.set(l.id, { group: `y_${first.id}`, index: k, count: sorted.length, base: first.base }));
  }
  return members;
}
