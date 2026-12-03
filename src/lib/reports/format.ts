import type { FilterGroup, FilterRule } from "@/types";

export type ReportColumnFormat =
  | "currency"
  | "count"
  | "days"
  | "month"
  | "outcome"
  | "text"
  // Guided metrics: ratios, plain numbers, coverage multiples, quarters,
  // and ID columns the caller resolves to names before formatting.
  | "percent"
  | "number"
  | "multiple"
  | "quarter"
  | "owner"
  | "stage"
  | "pipeline";

export interface ReportColumn {
  key: string;
  label: string;
  format: ReportColumnFormat;
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function formatReportValue(value: unknown, format: ReportColumnFormat, currency: string): string {
  if (value === null || value === undefined || value === "") return "";
  switch (format) {
    case "currency": {
      const n = toNumber(value);
      if (n === null) return String(value);
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency,
        currencyDisplay: "narrowSymbol",
        maximumFractionDigits: 0,
      }).format(n);
    }
    case "count": {
      const n = toNumber(value);
      return n === null ? String(value) : Math.round(n).toLocaleString("en-US");
    }
    case "days": {
      const n = toNumber(value);
      return n === null ? String(value) : `${n.toFixed(1)} days`;
    }
    case "month": {
      const d = new Date(String(value));
      if (Number.isNaN(d.getTime())) return String(value);
      return d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
    }
    case "percent": {
      const n = toNumber(value);
      return n === null ? String(value) : `${n.toFixed(1)}%`;
    }
    case "number": {
      const n = toNumber(value);
      return n === null ? String(value) : n.toLocaleString("en-US", { maximumFractionDigits: 1 });
    }
    case "multiple": {
      const n = toNumber(value);
      return n === null ? String(value) : `${n.toFixed(2)}x`;
    }
    case "quarter": {
      const d = new Date(String(value));
      if (Number.isNaN(d.getTime())) return String(value);
      return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`;
    }
    case "outcome":
      if (value === true || value === "true") return "Won";
      if (value === false || value === "false") return "Lost";
      return String(value);
    default:
      return String(value);
  }
}

export function columnHeader(column: ReportColumn, currency: string): string {
  return column.format === "currency" ? `${column.label} (${currency})` : column.label;
}

const MONEY_KEY_RE = /(amount|value|revenue|pipeline|deal_size)/i;
const COUNT_KEY_RE = /(count|^total_deals$|deals_closed)/i;

/** Column metadata for a result without a definition (recipe-backed reports). */
export function inferColumns(rows: Record<string, unknown>[]): ReportColumn[] {
  const keys: string[] = [];
  for (const row of rows.slice(0, 50)) {
    for (const k of Object.keys(row)) if (!keys.includes(k)) keys.push(k);
  }
  return keys.map((key) => {
    const numeric = rows.slice(0, 50).every((r) => r[key] === null || r[key] === undefined || r[key] === "" || toNumber(r[key]) !== null);
    const label = key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
    let format: ReportColumnFormat = "text";
    if (numeric && COUNT_KEY_RE.test(key)) format = "count";
    else if (numeric && MONEY_KEY_RE.test(key)) format = "currency";
    return { key, label, format };
  });
}

const OP_LABELS: Record<string, string> = {
  eq: "is",
  neq: "is not",
  in: "is one of",
  not_in: "is not one of",
  gt: "is greater than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
};

function describeRule(rule: FilterRule): string {
  const prop = rule.field.includes(".") ? rule.field.split(".")[1] : rule.field;
  if (prop === "hs_is_closed") return String(rule.value) === "true" ? "deal is closed" : "deal is open";
  if (prop === "hs_is_closed_won") return String(rule.value) === "true" ? "deal is closed won" : "deal is not closed won";
  return `${prop} ${OP_LABELS[rule.op] ?? rule.op} ${String(rule.value ?? "")}`.trim();
}

/** Plain-language list of a report's filters, for the empty-result hint. */
export function describeFilters(group: FilterGroup | null | undefined): string[] {
  if (!group) return [];
  const out: string[] = [];
  for (const rule of group.rules) {
    if (rule && typeof rule === "object" && "rules" in rule && Array.isArray((rule as FilterGroup).rules)) {
      out.push(...describeFilters(rule as FilterGroup));
    } else {
      out.push(describeRule(rule as FilterRule));
    }
  }
  return out;
}
