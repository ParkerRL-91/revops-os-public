import { describe, expect, it } from "vitest";
import { canEditByYear, expandByYear, groupRows, mergeYears, shapeForPush, yearOf, yearsAreIdentical } from "./term-lines";
import { multiYearLines, normalizeStagedLines, stagedFromLive, type StagedLine } from "./staged-lines";
import { planLinePush, reconcileTermFigures, termCheckMessage, verifyPush, type LivePushLine } from "./line-push";
import { assembleDealContext } from "./context";
import type { CatalogProduct } from "./products";

let n = 0;
const newKey = () => `k${++n}`;

const live36 = (over: Partial<StagedLine> = {}): StagedLine => ({
  key: "hs_101",
  hubspotId: "101",
  productId: "501",
  sku: "PLAT",
  name: "Platform fee",
  quantity: 2,
  startDate: "2027-04-01",
  uplift: null,
  baseline: { quantity: 2, price: 6000, startDate: "2027-04-01" },
  removed: false,
  termMonths: 36,
  frequency: "annually",
  discountPercent: 50,
  ...over,
});

const product: CatalogProduct = { id: "501", name: "Platform fee", sku: "PLAT", listPrice: 12000, recurringBillingFrequency: "annually", billingPeriod: "P36M", unavailableReason: null };
const catalog = new Map([["501", product]]);
const liveLine = (over: Partial<LivePushLine> = {}): LivePushLine => ({
  id: "101",
  name: "Platform fee",
  quantity: 2,
  price: 6000,
  startDate: "2027-04-01",
  frequency: "annually",
  billingPeriod: "P36M",
  discountPercent: 50,
  ...over,
});
// The live line's list price is its HubSpot price (no pricing run wrote it).
const listPrices = new Map([["101", 6000]]);

describe("loading from HubSpot", () => {
  it("a single P36M line is one 36-month term line; year lines are one group of 12-month rows", () => {
    const ctx = assembleDealContext({
      deal: {},
      company: null,
      contactIds: [],
      lineItems: [
        { id: "1", properties: { name: "Platform fee", hs_product_id: "501", quantity: "1", price: "100", amount: "100", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P36M", hs_recurring_billing_start_date: "2027-04-01", hs_discount_percentage: "50" } },
        { id: "2", properties: { name: "Seats – Year 1", hs_product_id: "502", quantity: "10", price: "10", amount: "100", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P12M", hs_recurring_billing_start_date: "2027-04-01" } },
        { id: "3", properties: { name: "Seats – Year 2", hs_product_id: "502", quantity: "15", price: "10", amount: "150", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P12M", hs_recurring_billing_start_date: "2028-04-01" } },
        { id: "4", properties: { name: "Setup", hs_product_id: "503", quantity: "1", price: "500", amount: "500" } },
      ],
    });
    const staged = stagedFromLive(ctx);
    expect(staged.map((l) => [l.hubspotId, l.termMonths ?? null, l.group ?? null, l.discountPercent ?? null])).toEqual([
      ["1", 36, null, 50],
      ["2", 12, "y_2", null],
      ["3", 12, "y_2", null],
      ["4", null, null, null],
    ]);
    expect(yearOf(staged, "hs_3")).toEqual({ index: 1, count: 2 });
    // The draft round-trips the new fields.
    expect(normalizeStagedLines(JSON.parse(JSON.stringify(staged)))).toEqual(staged);
  });

  it("drafts saved before contract terms still load", () => {
    const old = [{ key: "hs_1", hubspotId: "1", productId: "5", sku: "", name: "A", quantity: 1, startDate: null, uplift: null, baseline: { quantity: 1, price: 1, startDate: null }, removed: false }];
    expect(normalizeStagedLines(old)).toEqual(old);
  });
});

describe("edit each year / same every year", () => {
  it("expands a 36-month line into three identical years, year 1 keeping the HubSpot id", () => {
    const lines = expandByYear([live36()], "hs_101", newKey);
    expect(lines.map((l) => [l.hubspotId, l.name, l.startDate, l.termMonths, l.quantity, l.discountPercent, l.splitFrom ?? null])).toEqual([
      ["101", "Platform fee – Year 1", "2027-04-01", 12, 2, 50, null],
      [null, "Platform fee – Year 2", "2028-04-01", 12, 2, 50, "101"],
      [null, "Platform fee – Year 3", "2029-04-01", 12, 2, 50, "101"],
    ]);
    expect(new Set(lines.map((l) => l.group)).size).toBe(1);
  });

  it("merges the years back into the original line", () => {
    const expanded = expandByYear([live36()], "hs_101", newKey);
    const merged = mergeYears(expanded, expanded[0].group as string);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ hubspotId: "101", name: "Platform fee", termMonths: 36, startDate: "2027-04-01", quantity: 2, discountPercent: 50 });
    expect(merged[0].group).toBeUndefined();
  });

  it("merging live year lines keeps year 1 and marks the other years for removal", () => {
    const rows = [
      live36({ key: "hs_1", hubspotId: "1", name: "Seats – Year 1", termMonths: 12, group: "g" }),
      live36({ key: "hs_2", hubspotId: "2", name: "Seats – Year 2", termMonths: 12, group: "g", startDate: "2028-04-01", baseline: { quantity: 2, price: 6000, startDate: "2028-04-01" } }),
    ];
    const merged = mergeYears(rows, "g");
    expect(merged.map((l) => [l.hubspotId, l.name, l.termMonths, l.removed])).toEqual([
      ["1", "Seats", 24, false],
      ["2", "Seats – Year 2", 12, true],
    ]);
  });

  it("only whole multi-year recurring lines can be edited by year", () => {
    expect(canEditByYear(live36())).toBe(true);
    expect(canEditByYear(live36({ termMonths: 12 }))).toBe(false);
    expect(canEditByYear(live36({ termMonths: 18 }))).toBe(false);
    expect(canEditByYear(live36({ frequency: null }))).toBe(false);
    expect(canEditByYear(live36({ startDate: null }))).toBe(false);
  });

  it("the contract-years helper adds one line for identical years and a group for an uplift ramp", () => {
    const same = multiYearLines({ product, years: 3, startDate: "2027-01-01", upliftPercent: 0, quantity: 1, newKey });
    expect(same.map((l) => [l.name, l.termMonths, l.group ?? null])).toEqual([["Platform fee", 36, null]]);
    const ramp = multiYearLines({ product, years: 3, startDate: "2027-01-01", upliftPercent: 3, quantity: 1, newKey });
    expect(ramp.map((l) => [l.name, l.termMonths])).toEqual([
      ["Platform fee – Year 1", 12],
      ["Platform fee – Year 2", 12],
      ["Platform fee – Year 3", 12],
    ]);
    expect(groupRows(ramp).size).toBe(1);
  });
});

describe("push shape", () => {
  it("identical years push as one line with the whole term", () => {
    const expanded = expandByYear([live36()], "hs_101", newKey);
    const price = () => 6000;
    expect(yearsAreIdentical(groupRows(expanded).values().next().value as StagedLine[], price)).toBe(true);
    const { lines, changes } = shapeForPush(expanded, price);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ hubspotId: "101", termMonths: 36 });
    expect(changes).toEqual([{ kind: "merge", name: "Platform fee", years: 3 }]);
  });

  it("an expanded but unchanged live line plans no HubSpot change at all", () => {
    const expanded = expandByYear([live36()], "hs_101", newKey);
    const plan = planLinePush(expanded, [liveLine()], catalog, "USD", null, listPrices);
    expect([plan.creates.length, plan.updates.length, plan.archives.length, plan.conflicts.length]).toEqual([0, 0, 0, 0]);
    expect(plan.expected.get("101")).toEqual({ quantity: 2, startDate: "2027-04-01", billingPeriod: "P36M" });
  });

  it("1 to N: a ramp updates year 1 to P12M and creates the later years at the live list price, named per year", () => {
    const expanded = expandByYear([live36()], "hs_101", newKey);
    expanded[2] = { ...expanded[2], quantity: 3 };
    const plan = planLinePush(expanded, [liveLine()], catalog, "USD", null, listPrices);
    expect(plan.updates).toEqual([{ key: "hs_101", hubspotId: "101", name: "Platform fee – Year 1", properties: { hs_recurring_billing_period: "P12M", name: "Platform fee – Year 1" } }]);
    expect(plan.creates.map((c) => [c.name, c.listPrice, c.quantity, c.properties.hs_recurring_billing_period, c.properties.hs_recurring_billing_start_date, c.properties.hs_discount_percentage])).toEqual([
      ["Platform fee – Year 2", 6000, 2, "P12M", "2028-04-01", "50"],
      ["Platform fee – Year 3", 6000, 3, "P12M", "2029-04-01", "50"],
    ]);
    expect(plan.shapeChanges).toEqual([{ kind: "per_year", name: "Platform fee", years: 3 }]);
  });

  it("N to 1: identical live year lines merge into the first, which takes the whole term, and the rest are archived", () => {
    const rows: StagedLine[] = [1, 2, 3].map((k) =>
      live36({ key: `hs_${k}`, hubspotId: String(k), name: `Platform fee – Year ${k}`, termMonths: 12, group: "g", startDate: `${2026 + k}-04-01`, baseline: { quantity: 2, price: 6000, startDate: `${2026 + k}-04-01` } })
    );
    const live = [1, 2, 3].map((k) => liveLine({ id: String(k), name: `Platform fee – Year ${k}`, billingPeriod: "P12M", startDate: `${2026 + k}-04-01` }));
    const plan = planLinePush(rows, live, catalog, "USD", null, new Map());
    expect(plan.updates).toEqual([{ key: "hs_1", hubspotId: "1", name: "Platform fee", properties: { hs_recurring_billing_period: "P36M", name: "Platform fee" } }]);
    expect(plan.archives.map((a) => a.hubspotId)).toEqual(["2", "3"]);
    expect(plan.creates).toEqual([]);
    expect(plan.conflicts).toEqual([]);
  });

  it("year lines that copied the product's P36M are corrected to P12M when their years differ", () => {
    const rows: StagedLine[] = [1, 2].map((k) =>
      live36({ key: `hs_${k}`, hubspotId: String(k), name: `Platform fee – Year ${k}`, termMonths: 12, group: "g", quantity: k, startDate: `${2026 + k}-04-01`, baseline: { quantity: k, price: 6000, startDate: `${2026 + k}-04-01` } })
    );
    const live = [1, 2].map((k) => liveLine({ id: String(k), quantity: k, name: `Platform fee – Year ${k}`, billingPeriod: "P36M", startDate: `${2026 + k}-04-01` }));
    const plan = planLinePush(rows, live, catalog, "USD", null, new Map());
    expect(plan.updates.map((u) => u.properties)).toEqual([{ hs_recurring_billing_period: "P12M" }, { hs_recurring_billing_period: "P12M" }]);
  });

  it("a new line is created with its staged term, not the product's period", () => {
    const [line] = multiYearLines({ product, years: 2, startDate: "2027-01-01", upliftPercent: 0, quantity: 1, newKey });
    const plan = planLinePush([line], [], catalog, "USD");
    expect(plan.creates[0].properties).toMatchObject({ hs_recurring_billing_period: "P24M", price: "12000", hs_recurring_billing_start_date: "2027-01-01" });
  });
});

describe("verifyPush checks the term", () => {
  it("reports a billing period HubSpot did not take", () => {
    const mismatches = verifyPush({
      after: [liveLine({ billingPeriod: "P12M" })],
      expected: new Map([["101", { quantity: 2, startDate: "2027-04-01", price: 6000, billingPeriod: "P36M" }]]),
      archivedIds: [],
    });
    expect(mismatches).toEqual([{ hubspotId: "101", name: "Platform fee", field: "billing_period", expected: "P36M", actual: "P12M" }]);
  });
});

describe("reconcileTermFigures (post-push check)", () => {
  const ctx = (lineProps: Record<string, string>, deal: Record<string, string> = {}) =>
    assembleDealContext({
      deal,
      company: null,
      contactIds: [],
      lineItems: [{ id: "1", properties: { name: "Platform fee", quantity: "1", price: "1000", amount: "1000", recurringbillingfrequency: "annually", hs_recurring_billing_period: "P36M", ...lineProps } }],
    });

  it("matches when HubSpot's line figures equal the quote's (deal amount empty: lines are summed)", () => {
    const check = reconcileTermFigures(ctx({ hs_tcv: "3000", hs_acv: "1000" }), new Date("2026-12-02T00:00:00Z"));
    expect(check).toMatchObject({ status: "match", quote: { tcv: 3000, acv: 1000 }, hubspot: { tcv: 3000, acv: 1000, source: "lines", dealAmount: null }, lines: [] });
  });

  it("prefers the deal's hs_tcv and flags a mismatch with a readable message", () => {
    const check = reconcileTermFigures(ctx({ hs_tcv: "3000", hs_acv: "1000" }, { hs_tcv: "1000", amount: "1000" }));
    expect(check.status).toBe("mismatch");
    expect(check.hubspot.source).toBe("deal");
    expect(termCheckMessage(check, (v) => v.toFixed(2))).toBe("HubSpot calculates total contract value 1000.00; this quote shows 3000.00.");
  });

  it("flags a line whose hs_tcv differs by more than a cent, and tolerates one cent", () => {
    expect(reconcileTermFigures(ctx({ hs_tcv: "2999.99" })).status).toBe("match");
    const off = reconcileTermFigures(ctx({ hs_tcv: "2000" }));
    expect(off.status).toBe("mismatch");
    expect(off.lines).toEqual([{ hubspotId: "1", name: "Platform fee", quoteTcv: 3000, hubspotTcv: 2000, quoteAcv: 1000, hubspotAcv: null }]);
  });

  it("is unavailable when HubSpot returned no figures", () => {
    expect(reconcileTermFigures(ctx({})).status).toBe("unavailable");
  });
});
