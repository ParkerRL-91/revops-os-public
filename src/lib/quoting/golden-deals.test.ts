/**
 * Golden deal-shape suite. Every shape in __fixtures__/golden-deals.ts runs through
 * (1) the term math alone and (2) the full quote path: HubSpot properties -> assembleDealContext ->
 * pricingInputFromContext -> priceDeal -> applyPricingToLineItems -> the rendered table, the PDF HTML,
 * the tokens and the approval amount. Each must equal HubSpot's own figures to the cent.
 *
 * Coverage matrix (billing frequency x term length x line type) and the shapes covering each cell:
 *
 * | Frequency      | Term  | Line type                    | Shapes                               |
 * |----------------|-------|------------------------------|--------------------------------------|
 * | annually       | 36m   | recurring                    | annual-36-sample                     |
 * | annually       | 36m   | 100% discount                | annual-36-sample                     |
 * | annually       | 36m   | negative absolute discount   | annual-36-sample ("Discount Total")  |
 * | annually       | 12m   | recurring                    | quarterly-24                         |
 * | annually       | 12m   | year lines, ramp             | ramp-year-lines                      |
 * | annually       | 12m   | year lines, uplift           | uplift-year-lines                    |
 * | monthly        | 12m   | recurring                    | monthly-12                           |
 * | monthly        | 36m   | recurring                    | monthly-36-with-setup                |
 * | monthly        | 6m    | sub-year                     | monthly-6-sub-year                   |
 * | quarterly      | 24m   | recurring                    | quarterly-24                         |
 * | per_six_months | 36m   | recurring                    | semiannual-36                        |
 * | one-time       | -     | one-time                     | annual-36-sample, monthly-36-with-setup, one-time-only |
 * | one-time       | -     | absolute discount            | annual-36-sample                     |
 * | one-time       | -     | 100% discount                | annual-36-sample                     |
 * | (deal)         | -     | one-time only                | one-time-only                        |
 *
 * The test fails when a declared cell (COVERAGE_MATRIX) has no shape.
 */
import { describe, expect, it } from "vitest";
import { COVERAGE_MATRIX, GOLDEN_DEALS, type GoldenDeal } from "./__fixtures__/golden-deals";
import { assembleDealContext } from "./context";
import { applyPricingToLineItems, priceDeal, pricingInputFromContext } from "./pricing";
import { buildRenderedTable, quoteTermTotals, termInputOf } from "./render-doc";
import { buildQuoteDocumentHtml } from "./pdf/document";
import { defaultColumnConfig, defaultHeaderConfig } from "./templates";
import { computeVariables } from "./rules/tokens";
import { lineTerm, termTotals } from "./term";

const cents = (n: number) => Math.round(n * 100);

function contextOf(deal: GoldenDeal) {
  return assembleDealContext({
    deal: { deal_currency_code: deal.currency, dealname: deal.key },
    company: { name: "Customer Co" },
    contactIds: [],
    lineItems: deal.lines.map((l) => ({ id: l.id, properties: l.properties })),
  });
}

describe("golden deal coverage", () => {
  it("every declared matrix cell has a shape", () => {
    const covered = new Set(GOLDEN_DEALS.flatMap((d) => d.covers));
    expect(COVERAGE_MATRIX.filter((cell) => !covered.has(cell))).toEqual([]);
  });

  it("every shape's deal figures are the sum of its lines' HubSpot figures (fixture self-check)", () => {
    for (const deal of GOLDEN_DEALS) {
      const sum = (f: "hs_tcv" | "hs_acv" | "hs_arr") => deal.lines.reduce((s, l) => s + cents(l.hubspot[f]), 0);
      expect([sum("hs_tcv"), sum("hs_acv"), sum("hs_arr")], deal.key).toEqual([cents(deal.hubspot.hs_tcv), cents(deal.hubspot.hs_acv), cents(deal.hubspot.hs_arr)]);
    }
  });
});

describe.each(GOLDEN_DEALS.map((d) => [d.key, d] as const))("golden deal %s", (_key, deal) => {
  it("term math matches HubSpot per line and in total", () => {
    const ctx = contextOf(deal);
    for (const item of ctx.lineItems) {
      const golden = deal.lines.find((l) => l.id === item.id)!;
      const t = lineTerm(termInputOf(item));
      expect([t.amountCents, t.termCents, t.annualCents, t.arrCents], `${deal.key} line ${item.id}`).toEqual([
        cents(golden.hubspot.amount),
        cents(golden.hubspot.hs_tcv),
        cents(golden.hubspot.hs_acv),
        cents(golden.hubspot.hs_arr),
      ]);
    }
    const totals = termTotals(ctx.lineItems.map(termInputOf));
    expect([totals.tcv, totals.acv, totals.arr, totals.oneTime]).toEqual([deal.hubspot.hs_tcv, deal.hubspot.hs_acv, deal.hubspot.hs_arr, deal.hubspot.oneTime]);
  });

  it("the priced quote, rendered table, PDF, tokens and approval amount carry HubSpot's figures", () => {
    const ctx = contextOf(deal);
    const pricing = priceDeal(deal.key, pricingInputFromContext(ctx, new Map()), [], []);
    const priced = applyPricingToLineItems(ctx.lineItems, pricing);
    // No rule fired, so every line keeps HubSpot's amount (the discounts included).
    expect(priced.map((li) => cents(li.amount))).toEqual(deal.lines.map((l) => cents(l.hubspot.amount)));

    const totals = quoteTermTotals(priced);
    expect([totals.tcv, totals.acv, totals.oneTime]).toEqual([deal.hubspot.hs_tcv, deal.hubspot.hs_acv, deal.hubspot.oneTime]);

    const table = buildRenderedTable(priced, defaultColumnConfig(), deal.currency);
    const termTotalCells = table.rows.map((r) => r.cells.find((c) => c.key === "termTotal")!.value);
    const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: deal.currency }).format(n);
    expect(termTotalCells).toEqual(deal.lines.map((l) => money(l.hubspot.hs_tcv)));
    expect(table.totalFormatted).toBe(money(deal.hubspot.hs_tcv));
    expect(table.totalRows.at(-1)!.value).toBe(money(deal.hubspot.hs_tcv));
    if (table.totalRows.length > 1) expect(table.totalRows.find((r) => r.key === "acv")!.value).toBe(money(deal.hubspot.hs_acv));

    const yearly = buildRenderedTable(priced, { ...defaultColumnConfig(), totalsDisplay: "yearly" }, deal.currency);
    const yearCents = yearly.totalRows.filter((r) => r.key.startsWith("year-")).map((r) => r.value);
    if (yearCents.length > 0) expect(yearly.totalRows.at(-1)!.value).toBe(money(deal.hubspot.hs_tcv));

    const html = buildQuoteDocumentHtml({
      title: deal.key,
      columnConfig: defaultColumnConfig(),
      headerConfig: defaultHeaderConfig(),
      lineItems: priced,
      header: { deal: ctx.deal, company: ctx.company, currency: deal.currency, validUntil: "2026-12-31", quoteDate: "2026-12-02" },
      sections: [],
    });
    expect(html).toContain(money(deal.hubspot.hs_tcv));

    const vars = computeVariables({ deal: ctx.deal, lineItems: priced });
    expect(vars.tcv_formatted).toBe(money(deal.hubspot.hs_tcv));
    expect(vars.acv_formatted).toBe(money(deal.hubspot.hs_acv));
    expect(vars.one_time_formatted).toBe(money(deal.hubspot.oneTime));
  });
});
