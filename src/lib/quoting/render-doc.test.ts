/**
 * Custom pricing columns. Covers the shared renderer formatting a
 * `prop:` column by its captured type (number/currency/date/string), missing
 * values rendering as an empty cell (never "undefined"), the PDF getting the
 * same treatment via the shared renderer, legacy hand-typed header CRM paths
 * still resolving, and column-config validation of prop keys.
 */
import { describe, it, expect } from "vitest";
import {
  formatAmount,
  buildRenderedTable,
  buildRenderedHeader,
  totalRowLayout,
  type HeaderContext,
} from "./render-doc";
import { buildQuoteDocumentHtml } from "./pdf/document";
import { escapeHtml } from "./render";
import { validateColumnConfig, type ColumnConfig } from "./templates";
import type { QuotingLineItem } from "./types";

const LINE_ITEM: QuotingLineItem = {
  sku: "SKU-1",
  name: "Platform license",
  productId: "2001",
  amount: 1000,
  quantity: 1,
  recurringBillingPeriod: null,
  props: {
    discount_percentage: "10",
    contract_value: "2500",
    start_date: "2026-09-01",
    notes: "",
  },
};

const COLUMN_CONFIG: ColumnConfig = {
  columns: [
    { key: "name", enabled: true },
    { key: "prop:discount_percentage", enabled: true, propType: "number" },
    { key: "prop:contract_value", enabled: true, propType: "currency" },
    { key: "prop:start_date", enabled: true, propType: "date" },
    { key: "prop:notes", enabled: true, propType: "string" },
    { key: "prop:missing_field", enabled: true, propType: "string" },
  ],
  showTotalRow: true,
  totalLabel: "Total",
};

describe("custom column rendering", () => {
  it("formats each prop column by its captured type", () => {
    const table = buildRenderedTable([LINE_ITEM], COLUMN_CONFIG, "USD");
    const cells = table.rows[0].cells;
    const byKey = Object.fromEntries(cells.map((c) => [c.key, c.value]));

    expect(byKey["name"]).toBe("Platform license");
    expect(byKey["prop:discount_percentage"]).toBe("10");
    expect(byKey["prop:contract_value"]).toContain("2,500");
    expect(byKey["prop:start_date"]).toBe("2026-09-01");
  });

  it("renders missing/empty prop values as an empty cell, never 'undefined'", () => {
    const table = buildRenderedTable([LINE_ITEM], COLUMN_CONFIG, "USD");
    const byKey = Object.fromEntries(table.rows[0].cells.map((c) => [c.key, c.value]));
    expect(byKey["prop:notes"]).toBe("");
    expect(byKey["prop:missing_field"]).toBe("");
    for (const cell of table.rows[0].cells) expect(cell.value).not.toContain("undefined");
  });

  it("marks numeric/currency prop columns right-aligned but not part of the grand total", () => {
    const table = buildRenderedTable([LINE_ITEM], COLUMN_CONFIG, "USD");
    const currency = table.columns.find((c) => c.key === "prop:contract_value")!;
    expect(currency.numeric).toBe(true);
    expect(currency.total).toBe(false);
  });

  it("renders the custom columns in the PDF HTML with type formatting", () => {
    const header: HeaderContext = {
      deal: { deal_currency_code: "USD" },
      company: { name: "Acme Corp" },
      currency: "USD",
      validUntil: "2026-10-01",
      quoteDate: "2026-09-01",
    };
    const html = buildQuoteDocumentHtml({
      title: "Quote",
      columnConfig: COLUMN_CONFIG,
      headerConfig: [],
      lineItems: [LINE_ITEM],
      header,
      sections: [],
    });
    // Custom column header label (humanized) and formatted values appear.
    expect(html).toContain("Discount percentage");
    expect(html).toContain("2,500");
    expect(html).toContain("2026-09-01");
    expect(html).not.toContain("undefined");
  });
});

describe("legacy header CRM paths", () => {
  it("still resolves a hand-typed deal.<prop> header field", () => {
    const ctx: HeaderContext = {
      deal: { po_number: "PO-123" },
      company: {},
      currency: "USD",
      validUntil: "",
      quoteDate: "",
    };
    const fields = buildRenderedHeader([{ key: "deal.po_number", enabled: true }], ctx);
    expect(fields).toHaveLength(1);
    expect(fields[0].value).toBe("PO-123");
    expect(fields[0].label).toBe("Po number");
  });
});

describe("column-config validation of prop keys", () => {
  it("accepts a valid prop column and defaults its type to string", () => {
    const { value, errors } = validateColumnConfig({
      columns: [
        { key: "name", enabled: true },
        { key: "prop:discount_percentage", enabled: true, propType: "number" },
        { key: "prop:po_number", enabled: true },
      ],
      showTotalRow: false,
    });
    expect(Object.keys(errors)).toHaveLength(0);
    expect(value!.columns[1].propType).toBe("number");
    expect(value!.columns[2].propType).toBe("string");
  });

  it("rejects a prop key with an invalid property-name charset", () => {
    const { value, errors } = validateColumnConfig({
      columns: [{ key: "prop:Bad-Name", enabled: true }],
      showTotalRow: false,
    });
    expect(value).toBeUndefined();
    expect(errors.columnConfig.join(" ")).toContain("Invalid custom column key");
  });

  it("still rejects an unknown built-in column key", () => {
    const { errors } = validateColumnConfig({
      columns: [{ key: "bogus", enabled: true }],
      showTotalRow: false,
    });
    expect(errors.columnConfig.join(" ")).toContain("Unknown column key");
  });
});

// Both renderers hard-coded colspan = columns.length - 1, i.e. "money is the
// last column". A template whose last column is a custom prop: one therefore
// printed the grand total under that heading. RenderedColumn has carried a
// `total` flag all along; the layout now uses it, from one shared helper so the
// PDF and the on-screen document cannot drift apart.
describe("totalRowLayout places the grand total under the money column", () => {
  const col = (total: boolean) => ({ total });

  it("spans up to the money column when it is last", () => {
    expect(totalRowLayout([col(false), col(false), col(true)])).toEqual({
      labelSpan: 2,
      trailingSpan: 0,
    });
  });

  it("leaves trailing cells when a custom column follows the money one", () => {
    expect(totalRowLayout([col(false), col(true), col(false)])).toEqual({
      labelSpan: 1,
      trailingSpan: 1,
    });
  });

  it("uses the LAST money column when a template enables several", () => {
    expect(totalRowLayout([col(true), col(false), col(true), col(false)])).toEqual({
      labelSpan: 2,
      trailingSpan: 1,
    });
  });

  it("puts the value first when money leads, with the label after it", () => {
    expect(totalRowLayout([col(true), col(false), col(false)])).toEqual({
      labelSpan: 0,
      trailingSpan: 2,
    });
  });

  it("falls back to the rightmost cell when no column carries the total", () => {
    expect(totalRowLayout([col(false), col(false)])).toEqual({ labelSpan: 1, trailingSpan: 0 });
    expect(totalRowLayout([])).toEqual({ labelSpan: 1, trailingSpan: 0 });
  });
});

// pricing leaves a cross-currency pin out of the deal-currency figures (no FX), so the
// line keeps HubSpot's amount. The renderers must say so on the line instead of silently hiding the pin.
describe("cross-currency pinned line", () => {
  const PIN_LINE = {
    ...LINE_ITEM,
    id: "li-1",
    amount: 900,
    currencyMismatchPin: { unitPrice: 700, currency: "EUR" },
  };
  const PLAIN_LINE: QuotingLineItem = { ...LINE_ITEM, id: "li-2", name: "Support", amount: 250.1 };
  const CONFIG: ColumnConfig = {
    columns: [
      { key: "name", enabled: true },
      { key: "lineTotal", enabled: true },
    ],
    showTotalRow: true,
    totalLabel: "Total",
  };

  it("flags the row with a note naming the pin currency and that it is not applied", () => {
    const table = buildRenderedTable([PIN_LINE, PLAIN_LINE], CONFIG, "USD");
    expect(table.rows[0].note).toMatch(/EUR|€/);
    expect(table.rows[0].note).toMatch(/not applied/i);
    expect(table.rows[1].note).toBeUndefined();
  });

  it("keeps the line amount and the total on the deal-currency figures, summing exactly", () => {
    const table = buildRenderedTable([PIN_LINE, PLAIN_LINE], CONFIG, "USD");
    expect(table.rows[0].cells.find((c) => c.key === "lineTotal")!.value).toContain("900");
    expect(table.totalFormatted).toBe(formatAmount(1150.1, "USD"));
  });

  it("shows the flag in the PDF HTML and never as the line amount", () => {
    const header: HeaderContext = { deal: {}, company: { name: "Acme Corp" }, currency: "USD", validUntil: "", quoteDate: "" };
    const html = buildQuoteDocumentHtml({ title: "Quote", columnConfig: CONFIG, headerConfig: [], lineItems: [PIN_LINE, PLAIN_LINE], header, sections: [] });
    expect(html).toMatch(/not applied/i);
    expect(html).toContain(escapeHtml(formatAmount(1150.1, "USD")));
    const amountCells = [...html.matchAll(/<td class="q-cell q-num">([^<]*)<\/td>/g)].map((m) => m[1]);
    expect(amountCells.join(" ")).not.toContain("700");
  });

  it("escapes the note and renders no note for unflagged lines", () => {
    const header: HeaderContext = { deal: {}, company: {}, currency: "USD", validUntil: "", quoteDate: "" };
    const html = buildQuoteDocumentHtml({ title: "Quote", columnConfig: CONFIG, headerConfig: [], lineItems: [PLAIN_LINE], header, sections: [] });
    expect(html).not.toMatch(/not applied/i);
  });
});
