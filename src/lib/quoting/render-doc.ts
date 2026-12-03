/**
 * Shared quote-document renderer.
 *
 * ONE place that turns a template's columnConfig / headerConfig plus the deal
 * context into the products table and the quote header. The builder preview
 * consumes it today; the PDF path will consume the same derivations later, so
 * this module stays framework-agnostic (pure data in, pure data out) and the
 * React presentation lives in components/quoting/QuoteDocument.tsx.
 *
 * Amount / derived-column decision — HubSpot stores a line item's `amount` as
 * the already-computed LINE TOTAL (unit price × quantity), which is what
 * buildDealContext surfaces as QuotingLineItem.amount. Therefore:
 *   • lineTotal   renders `amount` directly — re-multiplying by quantity would
 *                 double-count it.
 *   • annualPrice renders `amount` too — for an annually-billed line the line
 *                 total is its annual value (matches today's preview, which
 *                 shows amount as the per-line figure and sums it for the total).
 *   • unitPrice   is DERIVED as amount / quantity (falling back to amount when
 *                 quantity is 0 or absent), since the client contract carries no
 *                 standalone unit price.
 * The total row sums `amount` across lines.
 */
import type { QuotingLineItem } from "./types";
import {
  COLUMN_DEFAULT_LABELS,
  HEADER_DEFAULT_LABELS,
  PROP_COLUMN_RE,
  normalizeColumnConfig,
  normalizeHeaderConfig,
  propColumnName,
  type ColumnConfig,
  type ColumnField,
  type ColumnKey,
  type HeaderConfig,
  type TotalsDisplay,
} from "./templates";
import {
  addMonths,
  contractTerm,
  defaultTermMonths,
  formatContractTerm,
  formatDay,
  formatMonthYear,
  formatTermMonths,
  frequencyLabel,
  frequencyPer,
  lineTerm,
  normalizeFrequency,
  termTotals,
  yearSchedule,
  type TermLineInput,
  type TermTotals,
} from "./term";

/** The term-math view of a quote line: HubSpot's amount, frequency, term and start. */
export function termInputOf(item: Pick<QuotingLineItem, "amount" | "recurringBillingPeriod" | "termMonths" | "startDate">): TermLineInput {
  return { amount: Number(item.amount) || 0, frequency: item.recurringBillingPeriod, termMonths: item.termMonths ?? null, startDate: item.startDate ?? null };
}

/** ACV, TCV, ARR and one-time fees of the quote's lines (term.ts). */
export function quoteTermTotals(lineItems: Array<Pick<QuotingLineItem, "amount" | "recurringBillingPeriod" | "termMonths" | "startDate">>): TermTotals {
  return termTotals(lineItems.map(termInputOf));
}

/** Currency formatting shared by the deal header and the products table. */
export function formatAmount(amount: number, currencyCode: string): string {
  if (/^[A-Za-z]{3}$/.test(currencyCode)) {
    try {
      return new Intl.NumberFormat("en-US", { style: "currency", currency: currencyCode }).format(
        amount,
      );
    } catch {
      // fall through to the unformatted fallback
    }
  }
  return `${amount} ${currencyCode}`;
}

/**
 * Sums money in integer cents. A float sum drifts over many lines
 * (19319.700000000004), and the total feeds the approval threshold's strict
 * comparison, so a quote exactly at the threshold would need approval.
 */
export function sumMoney(values: Iterable<number | string | null | undefined>): number {
  let cents = 0;
  for (const value of values) cents += Math.round((Number(value) || 0) * 100);
  return cents / 100;
}

/**
 * A line whose override pin is in a different currency than the quote. Pricing applies no FX, so
 * the pin is excluded from the deal-currency figures and the line keeps HubSpot's amount; the
 * renderers say so on the line rather than hiding the pin.
 */
export type CurrencyMismatchPin = NonNullable<QuotingLineItem["currencyMismatchPin"]>;

export function currencyMismatchNote(pin: CurrencyMismatchPin): string {
  return `Pinned price ${formatAmount(pin.unitPrice, pin.currency)} is in a different currency than this quote and is not applied. The amount shown is the current deal price.`;
}

const MONEY_COLUMNS: ReadonlySet<ColumnKey> = new Set(["unitPrice", "annualPrice", "lineTotal", "termTotal"]);

/** "36 months", "Year 2 of 3 · Apr 2028 – Apr 2029", or "One-time". */
export function termCell(item: QuotingLineItem): string {
  const frequency = normalizeFrequency(item.recurringBillingPeriod);
  if (!frequency) return "One-time";
  if (item.termYear && item.termYear.count > 1) {
    const label = `Year ${item.termYear.index + 1} of ${item.termYear.count}`;
    return item.startDate ? `${label} · ${formatMonthYear(item.startDate)} – ${formatMonthYear(addMonths(item.startDate, 12))}` : label;
  }
  return formatTermMonths(item.termMonths ?? defaultTermMonths(frequency));
}

/**
 * The per-period amount's column label when the admin set none: "Price per year" when every
 * recurring line is annual, "Price per month" when every one is monthly, else "Price per period"
 * (and then each recurring cell carries its own "/ month" suffix).
 */
function perPeriodUnit(lineItems: QuotingLineItem[]): string | null {
  const pers = new Set(lineItems.map((item) => frequencyPer(item.recurringBillingPeriod)).filter((p): p is string => p !== null));
  return pers.size === 1 ? [...pers][0] : null;
}

function unitPrice(item: QuotingLineItem): number {
  return item.quantity ? item.amount / item.quantity : item.amount;
}

/** Formats a raw line-item property value by the column's captured type. */
function derivePropCell(item: QuotingLineItem, column: ColumnField, currency: string): string {
  const name = propColumnName(column.key);
  if (!name) return "";
  const raw = item.props?.[name];
  // Missing/null values render as an empty cell — never "undefined".
  if (raw === null || raw === undefined || raw === "") return "";
  switch (column.propType) {
    case "currency": {
      const n = Number(raw);
      return Number.isFinite(n) ? formatAmount(n, currency) : "";
    }
    case "number": {
      const n = Number(raw);
      return Number.isFinite(n) ? String(n) : String(raw);
    }
    case "date":
      return toIsoDate(raw);
    default:
      return String(raw);
  }
}

/** HubSpot dates arrive as epoch-millis strings or ISO; normalize to YYYY-MM-DD. */
function toIsoDate(raw: string): string {
  if (/^\d+$/.test(raw)) {
    const date = new Date(Number(raw));
    return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? String(raw) : date.toISOString().slice(0, 10);
}

/** Derives one cell value for a line item and column, formatted for display. */
export function deriveCell(item: QuotingLineItem, column: ColumnField, currency: string, options: { perPeriodSuffix?: boolean } = {}): string {
  if (PROP_COLUMN_RE.test(column.key)) return derivePropCell(item, column, currency);
  switch (column.key as ColumnKey) {
    case "name":
      return item.name;
    case "sku":
      return item.sku;
    case "quantity":
      return String(item.quantity);
    case "term":
      return termCell(item);
    case "recurringBillingPeriod":
      return frequencyLabel(item.recurringBillingPeriod);
    case "unitPrice":
      return formatAmount(unitPrice(item), currency);
    case "annualPrice": {
      // The per-period amount (HubSpot's `amount`), never an annual figure for a monthly line.
      const per = frequencyPer(item.recurringBillingPeriod);
      return options.perPeriodSuffix && per ? `${formatAmount(item.amount, currency)} / ${per}` : formatAmount(item.amount, currency);
    }
    case "lineTotal":
      return formatAmount(item.amount, currency);
    case "termTotal":
      return formatAmount(lineTerm(termInputOf(item)).termCents / 100, currency);
  }
  return "";
}

export interface RenderedColumn {
  key: string;
  label: string;
  /** Right-aligned columns (built-in money columns + numeric/currency props). */
  numeric: boolean;
  /** Whether the grand total figure appears under this column in the total row. */
  total: boolean;
}

export interface RenderedRow {
  item: QuotingLineItem;
  /** Set when the line carries a pin that is not applied (cross-currency). */
  note?: string;
  cells: Array<{ key: string; value: string; numeric: boolean }>;
}

export interface RenderedTotalRow {
  key: string;
  label: string;
  value: string;
  /** The row that states the total contract value (bold in both renderers). */
  grand: boolean;
}

export interface RenderedTable {
  columns: RenderedColumn[];
  rows: RenderedRow[];
  showTotalRow: boolean;
  totalLabel: string;
  /** The total contract value, formatted (it was the sum of line amounts). */
  totalFormatted: string;
  /**
   * The rows of the totals block, in order, each placed under the money column. A quote
   * whose every line is one billing period gets one row, `totalLabel` = TCV, exactly as before.
   */
  totalRows: RenderedTotalRow[];
  totalsDisplay: TotalsDisplay;
  totals: TermTotals;
}

/** The totals block: contract totals or a year-by-year schedule, always ending in the TCV. */
export function buildTotalRows(lineItems: QuotingLineItem[], totalLabel: string, display: TotalsDisplay, currency: string): RenderedTotalRow[] {
  const inputs = lineItems.map(termInputOf);
  const totals = termTotals(inputs);
  const money = (n: number) => formatAmount(n, currency);
  if (!totals.multiPeriod) return [{ key: "total", label: totalLabel, value: money(totals.tcv), grand: true }];
  const tcvLabel = totalLabel === "Total" ? "Total contract value (TCV)" : totalLabel;
  const rows: RenderedTotalRow[] = [];
  if (display === "yearly") {
    for (const year of yearSchedule(inputs)) {
      const span = year.start && year.end ? ` · ${formatDay(year.start)} – ${formatDay(year.end)}` : "";
      const oneTime = year.oneTime !== 0 ? " (includes one-time fees)" : "";
      rows.push({ key: `year-${year.year}`, label: `Year ${year.year}${span}${oneTime}`, value: money(year.total), grand: false });
    }
  } else {
    if (totals.recurringAnnual !== 0) rows.push({ key: "recurring", label: "Recurring per year", value: money(totals.recurringAnnual), grand: false });
    if (totals.oneTime !== 0) rows.push({ key: "oneTime", label: "One-time fees", value: money(totals.oneTime), grand: false });
    rows.push({ key: "acv", label: "Annual contract value (ACV)", value: money(totals.acv), grand: false });
  }
  rows.push({ key: "tcv", label: tcvLabel, value: money(totals.tcv), grand: true });
  return rows;
}

/**
 * Where the grand total sits in the total row.
 *
 * Both renderers used to assume the money column was last and hard-code
 * `colspan = columns.length - 1`, so a template whose last column is a custom
 * `prop:` one printed the grand total under that heading instead of the
 * amount. RenderedColumn has carried a `total` flag all along; this uses it,
 * and lives here so the PDF and the on-screen document cannot drift apart.
 *
 * `labelSpan: 0` means the money column is first and there is no room for a
 * label before it, so the value leads and the label follows.
 */
export interface TotalRowLayout {
  labelSpan: number;
  trailingSpan: number;
}

export function totalRowLayout(columns: Pick<RenderedColumn, "total">[]): TotalRowLayout {
  const count = columns.length;
  if (count === 0) return { labelSpan: 1, trailingSpan: 0 };
  let index = -1;
  for (let i = 0; i < count; i++) if (columns[i].total) index = i;
  // No money column configured at all: keep the old rightmost placement.
  if (index === -1) index = count - 1;
  return { labelSpan: index, trailingSpan: count - index - 1 };
}

/** Builds the products table from a template's column config and the line items. */
export function buildRenderedTable(
  lineItems: QuotingLineItem[],
  storedColumnConfig: ColumnConfig,
  currency: string,
): RenderedTable {
  const columnConfig = normalizeColumnConfig(storedColumnConfig);
  const unit = perPeriodUnit(lineItems);
  const columns: RenderedColumn[] = columnConfig.columns
    .filter((column) => column.enabled)
    .map((column) => {
      const propName = propColumnName(column.key);
      const isMoney = !propName && MONEY_COLUMNS.has(column.key as ColumnKey);
      const propNumeric = column.propType === "number" || column.propType === "currency";
      return {
        key: column.key,
        label:
          column.label?.trim() ||
          (propName
            ? propName.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())
            : column.key === "annualPrice" && unit
              ? `Price per ${unit}`
              : COLUMN_DEFAULT_LABELS[column.key as ColumnKey]),
        numeric: isMoney || propNumeric,
        total: isMoney,
      };
    });

  const columnByKey = new Map(columnConfig.columns.map((column) => [column.key, column]));
  const rows: RenderedRow[] = lineItems.map((item) => ({
    item,
    ...(item.currencyMismatchPin ? { note: currencyMismatchNote(item.currencyMismatchPin) } : {}),
    cells: columns.map((column) => ({
      key: column.key,
      value: deriveCell(item, columnByKey.get(column.key)!, currency, { perPeriodSuffix: unit === null }),
      numeric: column.numeric,
    })),
  }));

  const totals = quoteTermTotals(lineItems);
  const totalLabel = columnConfig.totalLabel?.trim() || "Total";
  const totalsDisplay = columnConfig.totalsDisplay ?? "contract";

  return {
    columns,
    rows,
    showTotalRow: columnConfig.showTotalRow,
    totalLabel,
    totalFormatted: formatAmount(totals.tcv, currency),
    totalRows: buildTotalRows(lineItems, totalLabel, totalsDisplay, currency),
    totalsDisplay,
    totals,
  };
}

/** Values the header renderer resolves built-in header keys against. */
export interface HeaderContext {
  deal: Record<string, string | undefined>;
  company: Record<string, string>;
  currency: string;
  /** Rep-entered valid-until (YYYY-MM-DD). */
  validUntil: string;
  /** Quote date (YYYY-MM-DD). */
  quoteDate: string;
  repName?: string;
  /** The quote's lines, for the Contract term field. Absent: the field resolves to nothing. */
  lineItems?: Array<Pick<QuotingLineItem, "amount" | "recurringBillingPeriod" | "termMonths" | "startDate">>;
}

const CRM_PATH_RE = /^(deal|company|contact)\.([a-z0-9_]+)$/;

/** Resolves a header key to its display value, or null when nothing is available. */
export function resolveHeaderValue(key: string, ctx: HeaderContext): string | null {
  switch (key) {
    case "validUntil":
      return ctx.validUntil || null;
    case "quoteDate":
      return ctx.quoteDate || null;
    case "currency":
      return ctx.currency || null;
    case "preparedFor":
      return ctx.company.name || null;
    case "repName":
      return ctx.repName || null;
    case "contractTerm": {
      const term = ctx.lineItems ? contractTerm(ctx.lineItems.map(termInputOf)) : null;
      return term ? formatContractTerm(term) : null;
    }
  }
  const match = CRM_PATH_RE.exec(key);
  if (match) {
    const [, scope, property] = match;
    if (scope === "deal") return ctx.deal[property] || null;
    if (scope === "company") return ctx.company[property] || null;
    // contact.* is not carried in the builder context yet.
    return null;
  }
  return null;
}

export interface RenderedHeaderField {
  key: string;
  label: string;
  value: string;
}

function headerLabel(key: string, override: string | undefined): string {
  if (override?.trim()) return override.trim();
  if (key in HEADER_DEFAULT_LABELS) return HEADER_DEFAULT_LABELS[key as keyof typeof HEADER_DEFAULT_LABELS];
  // CRM path — humanize the property segment (deal.po_number → "Po number").
  const property = key.split(".")[1] ?? key;
  const spaced = property.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Builds the enabled header fields that resolve to a value, in config order. */
export function buildRenderedHeader(
  headerConfig: HeaderConfig,
  ctx: HeaderContext,
): RenderedHeaderField[] {
  const fields: RenderedHeaderField[] = [];
  for (const field of normalizeHeaderConfig(headerConfig)) {
    if (!field.enabled) continue;
    const value = resolveHeaderValue(field.key, ctx);
    if (value === null) continue;
    fields.push({ key: field.key, label: headerLabel(field.key, field.label), value });
  }
  return fields;
}
