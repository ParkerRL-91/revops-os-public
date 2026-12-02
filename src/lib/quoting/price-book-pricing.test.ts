import { describe, expect, it } from "vitest";
import { assembleDealContext } from "./context";
import { planLinePush } from "./line-push";
import type { PriceBookContext, PriceBookEntry } from "./price-book";
import { computeInputHash, priceDeal, pricingInputFromContext, selectPriceUpdates } from "./pricing";
import type { CatalogProduct } from "./products";
import type { PricingAction, PricingRuleInput } from "./rules/types";
import { stagedFromLive, stagedPricingInput, type CatalogEntry, type StagedLine } from "./staged-lines";

// Live and staged lines priced with the price book through the real pricing path. Expected values are computed by hand
// in the test titles; none is derived from the code under test.

const entry = (productId: string, name: string, steps: PricingAction[], minLine: PriceBookEntry["minLine"] = null, version = 1): PriceBookEntry => ({ productId, name, steps, minLine, version });
const USERS = entry("P-USERS", "Users", [{ type: "tiered", mode: "graduated", tiers: [{ upTo: 50, unitPrice: { AUD: 899 } }, { upTo: 100, unitPrice: { AUD: 699 } }, { upTo: null, unitPrice: { AUD: 549 } }] }]);
const API = entry("P-API", "API Access", [{ type: "flat", flatPrice: { AUD: 2500 } }]);
const DEV = entry("P-DEV", "Custom Dev", [{ type: "perUnit", unitPrice: { AUD: 250 } }], { AUD: 5000 });
const CC = entry("P-CC", "Cloud Platform", [{ type: "perUnit", unitPrice: { AUD: 10000 } }, { type: "discount", percent: 5 }]);
const ENT = entry("P-ENT", "Enterprise License", [{ type: "perUnit", unitPrice: { USD: 8000 } }, { type: "discount", percent: 5 }]);
const ONLY = entry("P-ONLY", "Book Only", [{ type: "perUnit", unitPrice: { AUD: 1200 } }]);

const bookOf = (entries: PriceBookEntry[], terms: Array<[string, { percent: number; year: number }]> = []): PriceBookContext => ({
  entries: new Map(entries.map((e) => [e.productId, e])),
  terms: new Map(terms),
});

const rule = (id: string, action: PricingAction, appliesTo: object = { all: true }): PricingRuleInput => ({
  id,
  name: id,
  priority: 1,
  active: true,
  rule_json: { schemaVersion: 1, when: null, appliesTo, action } as PricingRuleInput["rule_json"],
});

type Line = { id: string; product: string; qty: number; price: number; start?: string };
const ctxOf = (lines: Line[]) =>
  assembleDealContext({
    deal: { dealname: "Test", deal_currency_code: "AUD" },
    company: null,
    contactIds: [],
    lineItems: lines.map((l) => ({
      id: l.id,
      properties: {
        name: l.id,
        hs_sku: l.product,
        hs_product_id: l.product,
        quantity: String(l.qty),
        price: String(l.price),
        amount: String(Math.round(l.price * l.qty * 100) / 100),
        ...(l.start ? { hs_recurring_billing_start_date: l.start } : {}),
      },
    })),
  });

const priced = (lines: Line[], book: PriceBookContext | null, rules: PricingRuleInput[] = [], written = new Map<string, number>()) =>
  priceDeal("D", pricingInputFromContext(ctxOf(lines), written, book), rules, []);

const lineOf = (pricing: ReturnType<typeof priced>, id: string) => pricing.lines.find((l) => String(l.lineItemId) === id)!;

describe("live lines priced by the book", () => {
  it("prices 60 users at 50 x 899 + 10 x 699 = 51,940.00; HubSpot unit 865.67, amount 51,940.20", () => {
    const line = lineOf(priced([{ id: "1", product: "P-USERS", qty: 60, price: 899 }], bookOf([USERS])), "1");
    expect(line.computedUnitPrice).toBe(865.67);
    expect(line.computedAmount).toBe(51940.2);
    expect(line.drift).toBe(true);
    expect(line.bookName).toBe("Users");
    expect(line.appliedRules[0].name).toBe("Price book: Users");
    expect(line.appliedRules[0].trace.join(" ")).toMatch(/50 @ 899.00 \+ 10 @ 699.00 = 51940.00/);
  });

  it("does nothing with the switch off (book null): the line keeps HubSpot's 899", () => {
    const line = lineOf(priced([{ id: "1", product: "P-USERS", qty: 60, price: 899 }], null), "1");
    expect(line.computedUnitPrice).toBe(899);
    expect(line.drift).toBe(false);
    expect(line.bookName).toBeUndefined();
  });

  it("does not report a book line as unmatched", () => {
    expect(priced([{ id: "1", product: "P-USERS", qty: 20, price: 899 }], bookOf([USERS])).unmatchedLines).toEqual([]);
  });
});

describe("stability: a second reprice writes nothing", () => {
  const cases: Array<[string, Line, PriceBookEntry, PricingRuleInput[], number]> = [
    ["tiers, 60 users", { id: "1", product: "P-USERS", qty: 60, price: 899 }, USERS, [], 865.67],
    ["book discount, 10,000 less 5%", { id: "1", product: "P-CC", qty: 1, price: 10000 }, CC, [], 9500],
    ["tiers then a 10% deal rule", { id: "1", product: "P-USERS", qty: 60, price: 899 }, USERS, [rule("ten", { type: "discount", percent: 10 })], 779.1],
    ["product minimum floors 6 hours", { id: "1", product: "P-DEV", qty: 6, price: 250 }, DEV, [], 833.34],
  ];
  it.each(cases)("%s", (_name, line, book, rules, expectedUnit) => {
    const first = priced([line], bookOf([book]), rules);
    const updates = selectPriceUpdates(first);
    expect(updates).toEqual([{ id: "1", properties: { price: String(expectedUnit) } }]);
    // HubSpot now holds the written price, and the run's baseline maps it back.
    const written = new Map([[`1@${expectedUnit}`, first.lines[0].listUnitPrice]]);
    const second = priced([{ ...line, price: expectedUnit }], bookOf([book]), rules, written);
    expect(selectPriceUpdates(second)).toEqual([]);
    expect(second.lines[0].manualEdit).toBeUndefined();
  });
});

describe("currency and quantity", () => {
  it("ignores an entry with no AUD amount, keeps HubSpot's 10,000, flags it, and stays put on a second run", () => {
    const first = priced([{ id: "1", product: "P-ENT", qty: 1, price: 10000 }], bookOf([ENT]));
    expect(lineOf(first, "1")).toMatchObject({ computedUnitPrice: 10000, drift: false, bookNote: "currency" });
    expect(lineOf(first, "1").bookName).toBeUndefined();
    expect(selectPriceUpdates(first)).toEqual([]);
  });

  it("gives a quantity-0 line no book amount, so it adds nothing to the list total", () => {
    const pricing = priced([{ id: "1", product: "P-API", qty: 0, price: 2950 }], bookOf([API]));
    expect(pricing.totals.list).toBe(0);
    expect(lineOf(pricing, "1").bookName).toBeUndefined();
  });
});

describe("product minimum is a final floor", () => {
  it("10 hours: 2,500 floored to 5,000, unit 500.00", () => {
    expect(lineOf(priced([{ id: "1", product: "P-DEV", qty: 10, price: 250 }], bookOf([DEV])), "1")).toMatchObject({ computedUnitPrice: 500, computedAmount: 5000 });
  });

  it("6 hours: the binding floor rounds the unit up to 833.34, amount 5,000.04", () => {
    expect(lineOf(priced([{ id: "1", product: "P-DEV", qty: 6, price: 250 }], bookOf([DEV])), "1")).toMatchObject({ computedUnitPrice: 833.34, computedAmount: 5000.04 });
  });

  it("40 hours: 10,000 is above the floor, so no round-up, unit 250.00", () => {
    expect(lineOf(priced([{ id: "1", product: "P-DEV", qty: 40, price: 250 }], bookOf([DEV])), "1")).toMatchObject({ computedUnitPrice: 250, computedAmount: 10000 });
  });

  it("a 10% deal rule takes 2,500 to 2,250, then the product minimum lifts it to 5,000", () => {
    const line = lineOf(priced([{ id: "1", product: "P-DEV", qty: 10, price: 250 }], bookOf([DEV]), [rule("ten", { type: "discount", percent: 10 })]), "1");
    expect(line.computedAmount).toBe(5000);
    expect(line.appliedRules.map((r) => r.name)).toEqual(["Price book: Custom Dev", "ten", "Price book minimum: Custom Dev"]);
  });
});

describe("rules on top of the book", () => {
  it("a deal rule's price action replaces the book: Cloud Platform at 8,000", () => {
    const line = lineOf(priced([{ id: "1", product: "P-CC", qty: 1, price: 10000 }], bookOf([CC]), [rule("flat", { type: "flat", flatPrice: { AUD: 8000 } })]), "1");
    expect(line.computedAmount).toBe(8000);
    expect(line.appliedRules[0].trace.join(" ")).toMatch(/discount 5%: 10000.00 -> 9500.00/);
  });

  // Worked by hand from rules/pricing.ts Phase D (minimum(total)) + apportion(), then pricing.ts unitPriceAtCents:
  //   Book prices (cents): 1 USERS 20 x 899 graduated (all in the first band) = 1,798,000;
  //   2 API flat 2,500 "regardless of quantity" = 250,000; 3 CC 1 x 10,000 less 5% = 950,000;
  //   4 PLATFORM has no entry, stays at list 1 x 32,500 = 3,250,000. Group = 6,248,000 (62,480.00).
  //   Shortfall = 7,500,000 - 6,248,000 = 1,252,000. apportion() floors every share but the last,
  //   pro rata by line cents, and puts the remainder on the LAST line so the shares sum exactly:
  //     1: floor(1,252,000 x 1,798,000 / 6,248,000) = floor(360,290.65) = 360,290 -> 2,158,290 (21,582.90)
  //     2: floor(1,252,000 x   250,000 / 6,248,000) = floor( 50,096.03) =  50,096 ->   300,096 ( 3,000.96)
  //     3: floor(1,252,000 x   950,000 / 6,248,000) = floor(190,364.92) = 190,364 -> 1,140,364 (11,403.64)
  //     4: 1,252,000 - 360,290 - 50,096 - 190,364  =                      651,250 -> 3,901,250 (39,012.50)
  //   Platform's exact pro-rata share is 651,248.40; it gets +1.60 cents more because the three floored
  //   fractions (.65 + .03 + .92 = 1.60) land on the last line. That is apportion()'s documented
  //   "remainder on the last bucket" rule, not a bug. The engine group total is exactly 75,000.00.
  //   HubSpot stores a unit price: a minimum-lifted line's unit is rounded UP (unitPriceAtCents), so
  //   line 1 is 2,158,290 / 20 = 107,914.5 -> 107,915 cents -> 20 x 1,079.15 = 21,583.00 (+0.10);
  //   line 2 is 300,096 / 2 = 150,048 exactly; lines 3 and 4 have quantity 1. HubSpot total 75,000.10.
  it("a 75,000 total minimum over three book lines and one catalog line: 21,583.00 + 3,000.96 + 11,403.64 + 39,012.50 = 75,000.10 in HubSpot", () => {
    const pricing = priced(
      [
        { id: "1", product: "P-USERS", qty: 20, price: 899 },
        { id: "2", product: "P-API", qty: 2, price: 2950 },
        { id: "3", product: "P-CC", qty: 1, price: 10000 },
        { id: "4", product: "P-PLATFORM", qty: 1, price: 32500 },
      ],
      bookOf([USERS, API, CC]),
      [rule("min", { type: "minimum", scope: "total", amount: { AUD: 75000 } })]
    );
    expect(pricing.lines.map((l) => l.computedAmount)).toEqual([21583, 3000.96, 11403.64, 39012.5]);
    expect(pricing.totals.computed).toBe(75000.1);
  });
});

describe("multi-year terms", () => {
  it("prices Year 3 of 20 users at 899 x 1.03^2 = 953.75 per user, 19,075.00", () => {
    const line = lineOf(priced([{ id: "9", product: "P-USERS", qty: 20, price: 953.75 }], bookOf([USERS], [["9", { percent: 3, year: 2 }]])), "9");
    expect(line).toMatchObject({ computedUnitPrice: 953.75, computedAmount: 19075, drift: false });
  });

  it("ignores terms on a line whose product has no entry, so nothing compounds", () => {
    const line = lineOf(priced([{ id: "9", product: "P-PLATFORM", qty: 20, price: 925.97 }], bookOf([USERS], [["9", { percent: 3, year: 1 }]])), "9");
    expect(line).toMatchObject({ computedUnitPrice: 925.97, drift: false });
  });
});

describe("staged lines", () => {
  const catalog = new Map<string, CatalogEntry>([
    ["P-USERS", { id: "P-USERS", name: "Users", sku: "P-USERS", listPrice: 899, recurringBillingFrequency: "annually", billingPeriod: "P12M" }],
    ["P-ONLY", { id: "P-ONLY", name: "Book Only", sku: "P-ONLY", listPrice: null, recurringBillingFrequency: null, billingPeriod: null }],
  ]);
  const book = bookOf([USERS, ONLY]);

  it("re-prices a live book line at the staged quantity and equals the reprice after the push", () => {
    const ctx = ctxOf([{ id: "1", product: "P-USERS", qty: 20, price: 899 }]);
    const live = pricingInputFromContext(ctx, new Map(), book);
    const yearTwo: StagedLine = { key: "y2", hubspotId: null, productId: "P-USERS", sku: "P-USERS", name: "Users – Year 2", quantity: 20, startDate: "2036-01-01", uplift: { percent: 3, year: 1 }, baseline: null, removed: false };
    const only: StagedLine = { key: "o", hubspotId: null, productId: "P-ONLY", sku: "P-ONLY", name: "Book Only", quantity: 1, startDate: null, uplift: null, baseline: null, removed: false };
    const staged = [...stagedFromLive(ctx).map((l) => ({ ...l, quantity: 60 })), yearTwo, only];
    const { input, problems } = stagedPricingInput(live, staged, catalog, book);
    expect(problems).toEqual([]);
    const stagedPricing = priceDeal("D", input, [], []);

    // The push creates each new line at the create price the planner chose, then reprices.
    const plan = planLinePush(staged, [{ id: "1", name: "1", quantity: 20, price: 899, startDate: null }], catalog as Map<string, CatalogProduct>, "AUD", book);
    expect(plan.problems).toEqual([]);
    expect(plan.creates.map((c) => [c.key, c.listPrice])).toEqual([["y2", 925.97], ["o", 1200]]);
    const afterPush = ctxOf([
      { id: "1", product: "P-USERS", qty: 60, price: 899 },
      { id: "700", product: "P-USERS", qty: 20, price: 925.97, start: "2036-01-01" },
      { id: "701", product: "P-ONLY", qty: 1, price: 1200 },
    ]);
    const livePricing = priceDeal("D", pricingInputFromContext(afterPush, new Map(), bookOf([USERS, ONLY], [["700", { percent: 3, year: 1 }]])), [], []);

    const ids = new Map([["y2", "700"], ["o", "701"]]);
    const rows = (p: typeof stagedPricing) =>
      p.lines.map((l) => [ids.get(String(l.lineItemId)) ?? String(l.lineItemId), l.computedUnitPrice, l.computedAmount]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(rows(stagedPricing)).toEqual(rows(livePricing));
    expect(rows(stagedPricing)).toEqual([["1", 865.67, 51940.2], ["700", 925.97, 18519.4], ["701", 1200, 1200]]);
    expect(stagedPricing.totals.computed).toBe(livePricing.totals.computed);
  });
});

describe("manual HubSpot edits and the input hash", () => {
  it("flags a book line whose HubSpot price moved away from the last written price", () => {
    const line = lineOf(priced([{ id: "1", product: "P-USERS", qty: 20, price: 850 }], bookOf([USERS]), [], new Map([["1@899", 899]])), "1");
    expect(line.manualEdit).toEqual({ hubspotPrice: 850, writtenPrice: 899 });
    expect(line.computedUnitPrice).toBe(899);
  });

  it("changes the input hash when an entry's version or a line's terms change", () => {
    const ctx = ctxOf([{ id: "1", product: "P-USERS", qty: 20, price: 899 }]);
    const hash = (b: PriceBookContext) => computeInputHash(pricingInputFromContext(ctx, new Map(), b), []);
    const base = hash(bookOf([USERS]));
    expect(hash(bookOf([{ ...USERS, version: 2 }]))).not.toBe(base);
    expect(hash(bookOf([USERS], [["1", { percent: 3, year: 1 }]]))).not.toBe(base);
  });
});
