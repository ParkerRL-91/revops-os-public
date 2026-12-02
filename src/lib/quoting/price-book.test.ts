import { describe, expect, it } from "vitest";
import { bookListAmount, bookListLine, entryPricesCurrency, selectBookEntries, shadowedBooks, shadowSentence, validateBookCondition, validateEntry, type PriceBookEntry } from "./price-book";
import { evaluatePricing } from "./rules/pricing";
import type { PricingAction, PricingRuleInput } from "./rules/types";

// Expected values are computed by hand in the comments, not through the code under test.
const entry = (steps: PricingAction[], minLine: PriceBookEntry["minLine"] = null): PriceBookEntry => ({ productId: "p1", name: "Entry", steps, minLine, version: 1 });
const amount = (e: PriceBookEntry, qty: number, ccy = "AUD") => bookListAmount(e, qty, ccy).amount;

const B1 = entry([{ type: "tiered", mode: "graduated", tiers: [{ upTo: 50, unitPrice: { AUD: 899 } }, { upTo: 100, unitPrice: { AUD: 699 } }, { upTo: null, unitPrice: { AUD: 549 } }] }]);
const B2 = entry([{ type: "tiered", mode: "volume", tiers: [{ upTo: 50, unitPrice: { AUD: 199 } }, { upTo: 100, unitPrice: { AUD: 169 } }, { upTo: null, unitPrice: { AUD: 129 } }] }]);
const B3 = entry([{ type: "tiered", mode: "block", tiers: [{ upTo: 100, flatPrice: { AUD: 8000 }, blockSize: 25 }, { upTo: null, flatPrice: { AUD: 7000 }, blockSize: 25 }] }]);
const B4 = entry([{ type: "flat", flatPrice: { AUD: 2500 } }]);
const B5 = entry([{ type: "perUnit", unitPrice: { AUD: 250 } }], { AUD: 5000 });
const B6 = entry([{ type: "perUnit", unitPrice: { AUD: 10000 } }, { type: "discount", percent: 5 }]);
const B7 = entry([{ type: "perUnit", unitPrice: { AUD: 10000 } }, { type: "discount", amount: { AUD: 1000 } }]);
const B8 = entry([{ type: "perUnit", unitPrice: { USD: 8000 } }, { type: "discount", percent: 5 }]);

describe("price book models, hand-computed", () => {
  it("graduated tiers: 20 users at 899; 60 = 50x899 + 10x699; 150 = 44,950 + 34,950 + 50x549", () => {
    expect(amount(B1, 20)).toBe(17980);
    expect(amount(B1, 60)).toBe(51940);
    expect(amount(B1, 150)).toBe(107350);
  });

  it("volume tiers: every unit at the bracket price; 50 = 9,950, 51 = 51x169 = 8,619, 60 = 10,140", () => {
    expect(amount(B2, 50)).toBe(9950);
    expect(amount(B2, 51)).toBe(8619);
    expect(amount(B2, 60)).toBe(10140);
  });

  it("block tiers: ceil(60/25) = 3 blocks x 8,000; ceil(101/25) = 5 x 7,000; ceil(3/25) = 1 x 8,000", () => {
    expect(amount(B3, 60)).toBe(24000);
    expect(amount(B3, 101)).toBe(35000);
    expect(amount(B3, 3)).toBe(8000);
  });

  it("flat fee ignores quantity, and quantity zero gets no book amount at all", () => {
    expect(amount(B4, 2)).toBe(2500);
    expect(bookListAmount(B4, 0, "AUD")).toEqual({ amount: 0, trace: [], ignored: "quantity" });
  });

  it("per unit: 10 x 250 = 2,500 and 40 x 250 = 10,000 (the product minimum is applied later, after rules)", () => {
    expect(amount(B5, 10)).toBe(2500);
    expect(amount(B5, 40)).toBe(10000);
  });

  it("discounts after the price: 10,000 less 5% = 9,500; 2 x 10,000 less 1,000 off the line = 19,000", () => {
    expect(amount(B6, 1)).toBe(9500);
    expect(amount(B7, 2)).toBe(19000);
  });

  it("ignores the whole entry when any amount lacks the deal currency, never a partial book", () => {
    expect(bookListAmount(B8, 1, "AUD")).toEqual({ amount: 0, trace: [], ignored: "currency" });
    expect(amount(B8, 1, "USD")).toBe(7600);
    const priceButNoFloor = entry([{ type: "perUnit", unitPrice: { AUD: 250 } }], { USD: 5000 });
    expect(entryPricesCurrency(priceButNoFloor, "AUD")).toBe(false);
    expect(bookListAmount(priceButNoFloor, 10, "AUD").ignored).toBe("currency");
  });

  it("evaluates through the engine with no evaluator errors and a readable trace (synthetic rules are valid)", () => {
    const result = bookListAmount(B1, 60, "AUD");
    expect(result.ignored).toBeNull();
    expect(result.trace.join(" ")).toMatch(/graduated \(60 units\): 50 @ 899.00 \+ 10 @ 699.00 = 51940.00/);
  });
});

describe("bookListLine", () => {
  it("keeps the exact book amount without uplift: 51,940 for 60 users, unit 865.666...", () => {
    const line = bookListLine(51940, 60, null);
    expect(line.listLineAmount).toBe(51940);
    expect(line.listUnitPrice).toBeCloseTo(865.6667, 4);
  });

  it("uplifts the unit and rounds it to cents first: Year 2 = 899 x 1.03 = 925.97 x 20 = 18,519.40; Year 3 = 899 x 1.0609 = 953.75 x 20 = 19,075.00", () => {
    expect(bookListLine(17980, 20, { percent: 3, year: 1 })).toEqual({ listLineAmount: 18519.4, listUnitPrice: 925.97 });
    expect(bookListLine(17980, 20, { percent: 3, year: 2 })).toEqual({ listLineAmount: 19075, listUnitPrice: 953.75 });
    expect(bookListLine(17980, 20, { percent: 3, year: 0 })).toEqual({ listLineAmount: 17980, listUnitPrice: 899 });
  });
});

describe("validateEntry", () => {
  it("accepts every engine price model and discounts after it", () => {
    for (const e of [B1, B2, B3, B4, B5, B6, B7, B8]) expect(validateEntry(e.steps, e.minLine)).toEqual([]);
  });

  it("refuses a discount-only entry, a second price model and a minimum among the steps", () => {
    expect(validateEntry([{ type: "discount", percent: 10 }], null)[0]).toMatchObject({ field: "steps[0]" });
    expect(validateEntry([{ type: "flat", flatPrice: { AUD: 1 } }, { type: "perUnit", unitPrice: { AUD: 1 } }], null)[0].message).toMatch(/exactly one price model/);
    expect(validateEntry([{ type: "flat", flatPrice: { AUD: 1 } }, { type: "minimum", scope: "line", amount: { AUD: 1 } }], null)[0].message).toMatch(/product minimum/);
    expect(validateEntry([], null)[0].field).toBe("steps");
  });

  it("refuses sub-cent amounts, which HubSpot would store as 0.00", () => {
    const errors = validateEntry([{ type: "perUnit", unitPrice: { AUD: 0.004 } }], null);
    expect(errors).toEqual([{ field: "steps[0].unitPrice.AUD", message: "0.004 has more than two decimal places; HubSpot stores prices in whole cents." }]);
  });

  it("names the field for invalid tiers and a bad product minimum", () => {
    expect(validateEntry([{ type: "tiered", mode: "graduated", tiers: [{ upTo: 50, unitPrice: { AUD: 1 } }] }], null)[0].field).toBe("steps[0]");
    expect(validateEntry(B4.steps, { aud: 5 }).map((e) => e.field)).toContain("minLine.aud");
    expect(validateEntry(B4.steps, { AUD: -1 }).map((e) => e.field)).toContain("minLine.AUD");
  });
});

describe("evaluator listLineAmount", () => {
  const line = { lineItemId: "L", quantity: 60, listUnitPrice: 865.67, listLineAmount: 51940 };
  const discount: PricingRuleInput = { id: "r", name: "Ten off", priority: 1, active: true, rule_json: { schemaVersion: 1, when: null, appliesTo: { all: true }, action: { type: "discount", percent: 10 } } as PricingRuleInput["rule_json"] };

  it("uses the exact list line total instead of the cents unit x quantity (865.67 x 60 would be 51,940.20)", () => {
    const result = evaluatePricing([], { currency: "AUD", lineItems: [line] });
    expect(result.totals.list).toBe(51940);
    expect(result.lines[0].computedAmount).toBe(51940);
  });

  it("applies rule discounts to it: 51,940 less 10% = 46,746.00", () => {
    const result = evaluatePricing([discount], { currency: "AUD", lineItems: [line] });
    expect(result.lines[0].computedAmount).toBe(46746);
    expect(result.lines[0].discountPercent).toBe(10);
  });

  it("is unchanged when absent", () => {
    const { listLineAmount: _omit, ...plain } = line;
    expect(evaluatePricing([], { currency: "AUD", lineItems: [plain] }).totals.list).toBe(51940.2);
  });
});

describe("named books: selection by condition and priority", () => {
  const e = (productId: string, name: string, price: number): PriceBookEntry => ({ productId, name, steps: [{ type: "perUnit", unitPrice: { GBP: price } }], minLine: null, version: 1 });
  const books = [
    { id: "std", name: "Standard", when: null, priority: 100 },
    { id: "eu", name: "Standard - Europe", when: { op: "EQ", source: "company", property: "region", value: "Europe" }, priority: 50 },
    { id: "reseller", name: "Reseller", when: { op: "EQ", source: "deal", property: "pricing_tier", value: "Reseller" }, priority: 10 },
  ];
  const rows = [
    { bookId: "std", entry: e("P1", "Users", 899) },
    { bookId: "std", entry: e("P2", "Platform", 32500) },
    { bookId: "eu", entry: e("P1", "Users", 945) },
    { bookId: "reseller", entry: e("P1", "Users", 850) },
  ];
  const pick = (deal: Record<string, unknown>, company: Record<string, unknown>) =>
    Object.fromEntries([...selectBookEntries(books, rows, { deal, company })].map(([id, entry]) => [id, entry.name]));

  it("uses the catch-all book when no condition matches", () => {
    expect(pick({}, { region: "Asia" })).toEqual({ P1: "Standard – Users", P2: "Standard – Platform" });
  });

  it("prefers the matching higher-priority book, and falls through for products it has no entry for", () => {
    expect(pick({}, { region: "Europe" })).toEqual({ P1: "Standard - Europe – Users", P2: "Standard – Platform" });
    expect(pick({ pricing_tier: "Reseller" }, { region: "Europe" })).toEqual({ P1: "Reseller – Users", P2: "Standard – Platform" });
  });

  it("validates a book condition with the rules grammar and refuses contact or quote sources", () => {
    expect(validateBookCondition(null)).toEqual([]);
    expect(validateBookCondition(books[1].when)).toEqual([]);
    expect(validateBookCondition({ op: "EQ", source: "contact", property: "email", value: "x" }).map((x) => x.message)).toContain("Conditions can read the deal and the company only.");
    expect(validateBookCondition({ op: "NOPE" }).length).toBeGreaterThan(0);
  });
});

describe("shadowedBooks: a condition-less book takes precedence over every book checked after it", () => {
  const std = { id: "std", name: "Standard", when: null, priority: 100 };
  const eu = { id: "eu", name: "Standard - Europe", when: { op: "EQ", source: "company", property: "region", value: "Europe" }, priority: 50 };
  const reseller = { id: "reseller", name: "Reseller", when: null, priority: 10 };
  const late = { id: "late", name: "Partner", when: null, priority: 200 };
  const names = (list: Array<{ name: string }>) => list.map((b) => b.name);

  it("a condition-less book at priority 10 shadows every book with a larger number, in checking order", () => {
    expect(names(shadowedBooks([std, eu, reseller, late], reseller))).toEqual(["Standard - Europe", "Standard", "Partner"]);
  });

  it("a book with a condition shadows nothing", () => {
    expect(shadowedBooks([std, eu, reseller], eu)).toEqual([]);
  });

  it("the last book checked shadows nothing, and a book never shadows itself", () => {
    expect(shadowedBooks([std, reseller, late], late)).toEqual([]);
    expect(shadowedBooks([std], std)).toEqual([]);
  });

  it("books with a smaller priority number are checked first and are not shadowed", () => {
    expect(names(shadowedBooks([std, eu, reseller, late], std))).toEqual(["Partner"]);
  });

  it("an equal priority is settled by name, as selectBookEntries does", () => {
    const a = { id: "a", name: "Alpha", when: null, priority: 100 };
    expect(names(shadowedBooks([a, std], a))).toEqual(["Standard"]);
    expect(shadowedBooks([a, std], std)).toEqual([]);
  });

  it("a book being created (no id yet) is compared against every saved book", () => {
    expect(names(shadowedBooks([std, eu], { id: null, name: "New", when: null, priority: 5 }))).toEqual(["Standard - Europe", "Standard"]);
  });

  it("agrees with selectBookEntries: a shadowed book never prices a product the shadowing book has an active entry for", () => {
    const e: PriceBookEntry = { productId: "P1", name: "Users", steps: [{ type: "perUnit", unitPrice: { GBP: 1 } }], minLine: null, version: 1 };
    const picked = selectBookEntries([std, eu, reseller], [{ bookId: "std", entry: e }, { bookId: "eu", entry: e }, { bookId: "reseller", entry: e }], { deal: {}, company: { region: "Europe" } });
    expect(picked.get("P1")?.name).toBe("Reseller – Users");
  });

  it("states the precedence in one sentence that names the shadowed books", () => {
    expect(shadowSentence([])).toBeNull();
    expect(shadowSentence([std])).toBe("This book has no condition and is checked before Standard, so it prices every deal for the products it has entries for.");
    expect(shadowSentence([eu, std])).toBe("This book has no condition and is checked before Standard - Europe and Standard, so it prices every deal for the products it has entries for.");
    expect(shadowSentence([eu, std, late])).toBe("This book has no condition and is checked before Standard - Europe, Standard and Partner, so it prices every deal for the products it has entries for.");
  });
});
