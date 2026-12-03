/**
 * The term-aware quote document. The shared renderer feeds both the on-screen
 * document and the PDF, so the PDF HTML is checked alongside the table model.
 */
import { describe, expect, it } from "vitest";
import { buildRenderedHeader, buildRenderedTable, termCell, type HeaderContext } from "./render-doc";
import { buildQuoteDocumentHtml } from "./pdf/document";
import {
  defaultColumnConfig,
  defaultHeaderConfig,
  normalizeColumnConfig,
  normalizeHeaderConfig,
  validateColumnConfig,
  type ColumnConfig,
  type HeaderConfig,
} from "./templates";
import type { QuotingLineItem } from "./types";

const line = (over: Partial<QuotingLineItem>): QuotingLineItem => ({
  id: "1",
  sku: "PLAT",
  name: "Platform fee",
  productId: "p1",
  amount: 1000,
  quantity: 1,
  price: 1000,
  recurringBillingPeriod: "annually",
  termMonths: 36,
  startDate: "2027-04-01",
  termYear: null,
  ...over,
});

const LINES: QuotingLineItem[] = [
  line({ id: "1" }),
  line({ id: "2", name: "Implementation", sku: "IMPL", amount: 500, recurringBillingPeriod: null, termMonths: null, startDate: null }),
];

// A template saved before contract terms: the seven original columns, no totalsDisplay.
const LEGACY_COLUMNS: ColumnConfig = {
  columns: [
    { key: "name", enabled: true },
    { key: "sku", enabled: true },
    { key: "quantity", enabled: true },
    { key: "unitPrice", enabled: false },
    { key: "recurringBillingPeriod", enabled: false },
    { key: "annualPrice", enabled: true },
    { key: "lineTotal", enabled: false },
  ],
  showTotalRow: true,
  totalLabel: "Total",
};
const LEGACY_HEADER: HeaderConfig = [
  { key: "validUntil", enabled: true },
  { key: "quoteDate", enabled: true },
  { key: "currency", enabled: true },
];

const header = (lineItems: QuotingLineItem[]): HeaderContext => ({
  deal: {},
  company: { name: "Customer Co" },
  currency: "USD",
  validUntil: "2026-12-31",
  quoteDate: "2026-12-02",
  lineItems,
});

describe("contract totals", () => {
  it("states recurring per year, one-time, ACV and TCV for a multi-year quote", () => {
    const table = buildRenderedTable(LINES, defaultColumnConfig(), "USD");
    expect(table.totalRows.map((r) => [r.key, r.label, r.value])).toEqual([
      ["recurring", "Recurring per year", "$1,000.00"],
      ["oneTime", "One-time fees", "$500.00"],
      ["acv", "Annual contract value (ACV)", "$1,500.00"],
      ["tcv", "Total contract value (TCV)", "$3,500.00"],
    ]);
    expect(table.totalFormatted).toBe("$3,500.00");
  });

  it("keeps the single Total row for a quote of single-period lines", () => {
    const simple = [line({ termMonths: 12 }), LINES[1]];
    const table = buildRenderedTable(simple, LEGACY_COLUMNS, "USD");
    expect(table.totalRows).toEqual([{ key: "total", label: "Total", value: "$1,500.00", grand: true }]);
  });

  it("uses a custom total label for the TCV row", () => {
    const table = buildRenderedTable(LINES, { ...defaultColumnConfig(), totalLabel: "Contract total" }, "USD");
    expect(table.totalRows.at(-1)).toMatchObject({ label: "Contract total", value: "$3,500.00", grand: true });
  });
});

describe("year-by-year schedule", () => {
  it("renders one row per contract year, one-time fees in Year 1, rows summing to the TCV", () => {
    const table = buildRenderedTable(LINES, { ...defaultColumnConfig(), totalsDisplay: "yearly" }, "USD");
    expect(table.totalRows.map((r) => [r.label, r.value])).toEqual([
      ["Year 1 · 1 Apr 2027 – 31 Mar 2028 (includes one-time fees)", "$1,500.00"],
      ["Year 2 · 1 Apr 2028 – 31 Mar 2029", "$1,000.00"],
      ["Year 3 · 1 Apr 2029 – 31 Mar 2030", "$1,000.00"],
      ["Total contract value (TCV)", "$3,500.00"],
    ]);
  });

  it("the setting changes the output and its absence means contract totals (no dead setting)", () => {
    const yearly = buildRenderedTable(LINES, { ...LEGACY_COLUMNS, totalsDisplay: "yearly" }, "USD");
    const legacy = buildRenderedTable(LINES, LEGACY_COLUMNS, "USD");
    expect(yearly.totalRows.map((r) => r.key)).toEqual(["year-1", "year-2", "year-3", "tcv"]);
    expect(legacy.totalsDisplay).toBe("contract");
    expect(legacy.totalRows.map((r) => r.key)).toEqual(["recurring", "oneTime", "acv", "tcv"]);
  });

  it("the PDF renders the same rows", () => {
    const html = buildQuoteDocumentHtml({
      title: "Q",
      columnConfig: { ...defaultColumnConfig(), totalsDisplay: "yearly" },
      headerConfig: defaultHeaderConfig(),
      lineItems: LINES,
      header: { ...header(LINES), lineItems: undefined },
      sections: [],
      logoDataUri: null,
    });
    expect(html).toContain('data-total="year-2"');
    expect(html).toContain("Year 3 · 1 Apr 2029 – 31 Mar 2030");
    expect(html).toContain('<tr class="q-total" data-total="tcv">');
    expect(html).toContain("$3,500.00");
    // The header's Contract term comes from the PDF's own lines even when the caller passes none.
    expect(html).toContain("36 months · 1 Apr 2027 – 31 Mar 2030");
  });
});

describe("columns", () => {
  it("Term, Billing frequency, per-period and Term total cells", () => {
    const config: ColumnConfig = {
      columns: ["name", "term", "recurringBillingPeriod", "annualPrice", "termTotal"].map((key) => ({ key, enabled: true })),
      showTotalRow: false,
    };
    const table = buildRenderedTable(LINES, config, "USD");
    expect(table.columns.map((c) => c.label)).toEqual(["Product", "Term", "Billing frequency", "Price per year", "Term total"]);
    expect(table.rows.map((r) => r.cells.map((c) => c.value))).toEqual([
      ["Platform fee", "36 months", "Annually", "$1,000.00", "$3,000.00"],
      ["Implementation", "One-time", "One-time", "$500.00", "$500.00"],
    ]);
  });

  it("labels a monthly per-period amount per month, and suffixes mixed frequencies", () => {
    const monthly = [line({ recurringBillingPeriod: "monthly", termMonths: 12, amount: 100 })];
    const config: ColumnConfig = { columns: [{ key: "annualPrice", enabled: true }], showTotalRow: false };
    expect(buildRenderedTable(monthly, config, "USD").columns[0].label).toBe("Price per month");
    const mixed = [...monthly, line({ id: "2" })];
    const table = buildRenderedTable(mixed, config, "USD");
    expect(table.columns[0].label).toBe("Price per period");
    expect(table.rows.map((r) => r.cells[0].value)).toEqual(["$100.00 / month", "$1,000.00 / year"]);
  });

  it("shows a year of a year-line set with its dates", () => {
    expect(termCell(line({ termMonths: 12, termYear: { index: 1, count: 3 }, startDate: "2028-04-01" }))).toBe("Year 2 of 3 · Apr 2028 – Apr 2029");
    expect(termCell(line({ termMonths: undefined, recurringBillingPeriod: "monthly" }))).toBe("12 months");
  });
});

describe("header", () => {
  it("resolves Contract term from the recurring lines, and omits it when none is dated", () => {
    const fields = buildRenderedHeader(defaultHeaderConfig(), header(LINES));
    expect(fields.find((f) => f.key === "contractTerm")).toEqual({ key: "contractTerm", label: "Contract term", value: "36 months · 1 Apr 2027 – 31 Mar 2030" });
    const undated = buildRenderedHeader(defaultHeaderConfig(), header([LINES[1]]));
    expect(undated.some((f) => f.key === "contractTerm")).toBe(false);
  });
});

describe("saved templates keep rendering", () => {
  it("adds Term after Quantity (enabled) and Term total (disabled) to a legacy column config, keeping everything else", () => {
    const normalized = normalizeColumnConfig(LEGACY_COLUMNS);
    expect(normalized.columns.map((c) => `${c.key}:${c.enabled}`)).toEqual([
      "name:true",
      "sku:true",
      "quantity:true",
      "term:true",
      "unitPrice:false",
      "recurringBillingPeriod:false",
      "annualPrice:true",
      "lineTotal:false",
      "termTotal:false",
    ]);
    expect(normalized.totalsDisplay).toBe("contract");
    expect(normalizeColumnConfig(normalized)).toEqual(normalized); // idempotent
  });

  it("respects an admin who turned Term off and keeps custom labels", () => {
    const stored: ColumnConfig = { ...LEGACY_COLUMNS, columns: [...LEGACY_COLUMNS.columns, { key: "term", enabled: false, label: "Duration" }] };
    const table = buildRenderedTable(LINES, stored, "USD");
    expect(table.columns.map((c) => c.key)).toEqual(["name", "sku", "quantity", "annualPrice"]);
  });

  it("adds Contract term after Quote date to a legacy header config", () => {
    expect(normalizeHeaderConfig(LEGACY_HEADER).map((f) => f.key)).toEqual(["validUntil", "quoteDate", "contractTerm", "currency"]);
    const fields = buildRenderedHeader(LEGACY_HEADER, header(LINES));
    expect(fields.map((f) => f.key)).toEqual(["validUntil", "quoteDate", "contractTerm", "currency"]);
  });

  it("validates totalsDisplay and keeps it out of configs that never set it", () => {
    expect(validateColumnConfig({ ...LEGACY_COLUMNS, totalsDisplay: "yearly" }).value?.totalsDisplay).toBe("yearly");
    expect(validateColumnConfig(LEGACY_COLUMNS).value).not.toHaveProperty("totalsDisplay");
    expect(validateColumnConfig({ ...LEGACY_COLUMNS, totalsDisplay: "weekly" }).errors["columnConfig.totalsDisplay"]).toBeDefined();
    expect(validateColumnConfig({ ...LEGACY_COLUMNS, columns: [...LEGACY_COLUMNS.columns, { key: "term", enabled: true }, { key: "termTotal", enabled: true }] }).value?.columns).toHaveLength(9);
  });
});
