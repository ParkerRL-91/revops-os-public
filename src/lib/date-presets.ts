/**
 * Date preset computation utilities.
 *
 * Every function returns { from: string; to: string } where both are ISO date
 * strings (YYYY-MM-DD). Fiscal presets accept the org's fiscal-year start month.
 */

import { getFiscalYear, getFiscalQuarter } from "./fiscal";

export interface DateRange {
  from: string;
  to: string;
}

function iso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// ─── Calendar presets ────────────────────────────────────────────────────────

export function today(): DateRange {
  const d = iso(new Date());
  return { from: d, to: d };
}

export function thisWeek(): DateRange {
  const now = new Date();
  const day = now.getDay(); // 0=Sun
  const start = new Date(now);
  start.setDate(now.getDate() - day);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return { from: iso(start), to: iso(end) };
}

export function lastWeek(): DateRange {
  const now = new Date();
  const day = now.getDay();
  const end = new Date(now);
  end.setDate(now.getDate() - day - 1);
  const start = new Date(end);
  start.setDate(end.getDate() - 6);
  return { from: iso(start), to: iso(end) };
}

export function thisMonth(): DateRange {
  const now = new Date();
  return {
    from: iso(new Date(now.getFullYear(), now.getMonth(), 1)),
    to: iso(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
  };
}

export function lastMonth(): DateRange {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const end = new Date(now.getFullYear(), now.getMonth(), 0);
  return { from: iso(start), to: iso(end) };
}

export function thisQuarter(): DateRange {
  const now = new Date();
  const q = Math.floor(now.getMonth() / 3);
  return {
    from: iso(new Date(now.getFullYear(), q * 3, 1)),
    to: iso(new Date(now.getFullYear(), q * 3 + 3, 0)),
  };
}

export function lastQuarter(): DateRange {
  const now = new Date();
  const q = Math.floor(now.getMonth() / 3);
  const prevQ = q === 0 ? 3 : q - 1;
  const year = q === 0 ? now.getFullYear() - 1 : now.getFullYear();
  const start = new Date(year, prevQ * 3, 1);
  const end = new Date(year, prevQ * 3 + 3, 0);
  return { from: iso(start), to: iso(end) };
}

export function thisYear(): DateRange {
  const now = new Date();
  return {
    from: iso(new Date(now.getFullYear(), 0, 1)),
    to: iso(new Date(now.getFullYear(), 11, 31)),
  };
}

export function lastYear(): DateRange {
  const y = new Date().getFullYear() - 1;
  return {
    from: iso(new Date(y, 0, 1)),
    to: iso(new Date(y, 11, 31)),
  };
}

export function last7Days(): DateRange {
  return {
    from: iso(new Date(Date.now() - 7 * 86400000)),
    to: iso(new Date()),
  };
}

export function last30Days(): DateRange {
  return {
    from: iso(new Date(Date.now() - 30 * 86400000)),
    to: iso(new Date()),
  };
}

export function last90Days(): DateRange {
  return {
    from: iso(new Date(Date.now() - 90 * 86400000)),
    to: iso(new Date()),
  };
}

// ─── Fiscal presets ──────────────────────────────────────────────────────────

export function thisFiscalYear(startMonth: number): DateRange {
  const fy = getFiscalYear(new Date(), startMonth);
  return { from: iso(fy.from), to: iso(fy.to) };
}

export function lastFiscalYear(startMonth: number): DateRange {
  const now = new Date();
  const current = getFiscalYear(now, startMonth);
  // Go back 1 year from the current FY start
  const prevStart = new Date(current.from);
  prevStart.setFullYear(prevStart.getFullYear() - 1);
  const prevEnd = new Date(current.from);
  prevEnd.setDate(prevEnd.getDate() - 1);
  return { from: iso(prevStart), to: iso(prevEnd) };
}

export function thisFiscalQuarter(startMonth: number): DateRange {
  const fq = getFiscalQuarter(new Date(), startMonth);
  return { from: iso(fq.from), to: iso(fq.to) };
}

export function lastFiscalQuarter(startMonth: number): DateRange {
  const now = new Date();
  // Go back to the first day of this fiscal quarter, then subtract 1 day to land in prev quarter
  const thisFQ = getFiscalQuarter(now, startMonth);
  const prevDay = new Date(thisFQ.from);
  prevDay.setDate(prevDay.getDate() - 1);
  const prevFQ = getFiscalQuarter(prevDay, startMonth);
  return { from: iso(prevFQ.from), to: iso(prevFQ.to) };
}

// ─── Preset registry ─────────────────────────────────────────────────────────

export interface DatePreset {
  label: string;
  key: string;
  range: (fiscalYearStartMonth?: number) => DateRange;
  group: "relative" | "calendar" | "fiscal";
}

export const DATE_PRESETS: DatePreset[] = [
  // Relative
  { label: "Today", key: "today", range: today, group: "relative" },
  { label: "Last 7 Days", key: "last_7d", range: last7Days, group: "relative" },
  { label: "Last 30 Days", key: "last_30d", range: last30Days, group: "relative" },
  { label: "Last 90 Days", key: "last_90d", range: last90Days, group: "relative" },
  // Calendar
  { label: "This Week", key: "this_week", range: thisWeek, group: "calendar" },
  { label: "Last Week", key: "last_week", range: lastWeek, group: "calendar" },
  { label: "This Month", key: "this_month", range: thisMonth, group: "calendar" },
  { label: "Last Month", key: "last_month", range: lastMonth, group: "calendar" },
  { label: "This Quarter", key: "this_quarter", range: thisQuarter, group: "calendar" },
  { label: "Last Quarter", key: "last_quarter", range: lastQuarter, group: "calendar" },
  { label: "This Year", key: "this_year", range: thisYear, group: "calendar" },
  { label: "Last Year", key: "last_year", range: lastYear, group: "calendar" },
  // Fiscal
  { label: "This Fiscal Year", key: "this_fy", range: (m = 1) => thisFiscalYear(m), group: "fiscal" },
  { label: "Last Fiscal Year", key: "last_fy", range: (m = 1) => lastFiscalYear(m), group: "fiscal" },
  { label: "This Fiscal Quarter", key: "this_fq", range: (m = 1) => thisFiscalQuarter(m), group: "fiscal" },
  { label: "Last Fiscal Quarter", key: "last_fq", range: (m = 1) => lastFiscalQuarter(m), group: "fiscal" },
];
