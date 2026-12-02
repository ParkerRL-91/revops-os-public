import { describe, expect, it } from "vitest";
import { evaluatePricing, validatePricingRule } from "@/lib/quoting/rules/pricing";
import type { PricingAction, PricingLineItem } from "@/lib/quoting/rules/types";
import { PRICING_TEMPLATES } from "./pricing-templates";
import { formatAmount } from "./rule-sentence";
import {
  ACTION_GUIDANCE,
  ACTION_KEYS,
  APPLIES_GUIDANCE,
  APPLIES_KEYS,
  buildDocument,
  emptyForm,
  parseDocument,
  type ActionKey,
  type AppliesKey,
} from "./pricing-form";

const APPLIES_VALUE: Record<AppliesKey, string> = { all: "", productIds: "101, 102", skus: "SEAT-1, SEAT-2", skuPrefix: "Seat-" };

function filled(action: ActionKey, applies: AppliesKey) {
  const form = emptyForm(action);
  form.appliesKey = applies;
  form.appliesValue = APPLIES_VALUE[applies];
  form.money = [{ currency: "USD", amount: "120" }, { currency: "GBP", amount: "95" }];
  form.percent = "15";
  form.tiers = form.tiers.map((t, i, all) => ({ ...t, upTo: i === all.length - 1 ? "" : String((i + 1) * 100), money: [{ currency: "USD", amount: String(10 + i) }], blockSize: "250" }));
  return form;
}

describe("pricing rule form", () => {
  it("covers every rule type the pricing spec lists", () => {
    expect([...ACTION_KEYS].sort()).toEqual(
      ["discount-amount", "discount-percent", "flat", "minimum-line", "minimum-total", "perUnit", "tiered-block", "tiered-graduated", "tiered-volume"].sort()
    );
    expect([...APPLIES_KEYS].sort()).toEqual(["all", "productIds", "skuPrefix", "skus"]);
  });

  it("carries inline guidance for every action and every product match", () => {
    for (const key of ACTION_KEYS) expect(ACTION_GUIDANCE[key].guidance.length, key).toBeGreaterThan(40);
    for (const key of APPLIES_KEYS) expect(APPLIES_GUIDANCE[key].guidance.length, key).toBeGreaterThan(30);
  });

  it.each(ACTION_KEYS.flatMap((a) => APPLIES_KEYS.map((m) => [a, m] as const)))("builds a document the engine accepts: %s on %s", (action, applies) => {
    const result = buildDocument(filled(action, applies));
    expect(result.errors).toEqual([]);
    expect(validatePricingRule(result.doc)).toEqual({ valid: true, errors: [] });
  });

  it("round-trips a built document through the editor form", () => {
    for (const action of ACTION_KEYS) {
      const built = buildDocument(filled(action, "skus")).doc;
      const form = parseDocument(built);
      expect(form, action).not.toBeNull();
      expect(buildDocument(form!).doc).toEqual(built);
    }
  });

  it("returns null for a document the form cannot represent, so the editor falls back to JSON", () => {
    const doc = { ...(buildDocument(filled("flat", "all")).doc as object), when: { op: "SKU_PREFIX", prefix: "Seat-" } };
    expect(parseDocument(doc)?.when).toContain("SKU_PREFIX");
    expect(parseDocument({ schemaVersion: 1 })).toBeNull();
  });

  // the whole-document JSON fallback covers only documents the form would change.
  it("opens every valid stored shape in the form and saves it back unchanged", () => {
    const stored = [
      { when: { op: "EQ", value: "1001", source: "deal", property: "hs_object_id" }, action: { type: "discount", percent: 15 }, appliesTo: { skus: ["Seat-Cloud"] }, schemaVersion: 1 },
      { when: null, action: { type: "minimum", scope: "total", amount: { USD: 75000 } }, appliesTo: { all: true }, schemaVersion: 1 },
      { when: null, action: { mode: "graduated", type: "tiered", tiers: [{ upTo: 25, unitPrice: { GBP: 900 } }, { upTo: 100, unitPrice: { GBP: 825 } }, { upTo: null, unitPrice: { GBP: 700 } }] }, appliesTo: { skus: ["U"] }, schemaVersion: 1 },
      { when: null, action: { mode: "block", type: "tiered", tiers: [{ upTo: 10, blockSize: 5, flatPrice: { AUD: 600 } }, { upTo: null, blockSize: 10, flatPrice: { AUD: 1000 } }] }, appliesTo: { skuPrefix: "Seat-" }, schemaVersion: 1 },
      { when: { op: "NOT", child: { op: "NOT", child: { op: "HAS_RECURRING" } } }, action: { type: "flat", flatPrice: { EUR: 9000 } }, appliesTo: { productIds: ["1", "2"] }, schemaVersion: 1 },
      { when: null, action: { type: "perUnit", unitPrice: { USD: 0.5 } }, appliesTo: { productIds: [2001, 2002] }, schemaVersion: 1 },
    ];
    for (const doc of stored) {
      expect(validatePricingRule(doc).valid).toBe(true);
      const form = parseDocument(doc);
      expect(form, JSON.stringify(doc.action)).not.toBeNull();
      const rebuilt = buildDocument(form!);
      expect(rebuilt.errors).toEqual([]);
      const expected = Array.isArray(doc.appliesTo.productIds) ? { ...doc, appliesTo: { productIds: doc.appliesTo.productIds.map(String) } } : doc;
      expect(rebuilt.doc).toEqual(expected);
    }
  });

  it.each([
    ["an unknown action type", { schemaVersion: 1, when: null, appliesTo: { all: true }, action: { type: "surcharge" } }],
    ["a missing when", { schemaVersion: 1, appliesTo: { all: true }, action: { type: "discount", percent: 5 } }],
    ["an extra top-level field", { schemaVersion: 1, when: null, appliesTo: { all: true }, action: { type: "discount", percent: 5 }, note: "x" }],
    ["a discount with both percent and amount", { schemaVersion: 1, when: null, appliesTo: { all: true }, action: { type: "discount", percent: 5, amount: { USD: 1 } } }],
    ["a block tier priced per unit", { schemaVersion: 1, when: null, appliesTo: { all: true }, action: { type: "tiered", mode: "block", tiers: [{ upTo: null, blockSize: 5, unitPrice: { USD: 1 } }] } }],
    ["two selectors", { schemaVersion: 1, when: null, appliesTo: { all: true, skus: ["A"] }, action: { type: "discount", percent: 5 } }],
  ])("keeps %s in the JSON editor rather than rewriting it", (_name, doc) => {
    expect(parseDocument(doc)).toBeNull();
  });

  it("reports readable errors for blank amounts and an out-of-range percent", () => {
    const form = filled("discount-percent", "all");
    form.percent = "150";
    expect(buildDocument(form).errors.join(" ")).toMatch(/percent/i);
    const flat = filled("flat", "all");
    flat.money = [{ currency: "usd", amount: "" }];
    expect(buildDocument(flat).errors.length).toBeGreaterThan(0);
  });

  it("reports a tier that is not above the previous one", () => {
    const form = filled("tiered-graduated", "all");
    form.tiers = [
      { upTo: "100", money: [{ currency: "USD", amount: "5" }], blockSize: "" },
      { upTo: "100", money: [{ currency: "USD", amount: "4" }], blockSize: "" },
      { upTo: "", money: [{ currency: "USD", amount: "3" }], blockSize: "" },
    ];
    expect(buildDocument(form).errors.join(" ")).toMatch(/greater than/);
  });
});

// every number in a worked example is what the engine computes for that scenario.
describe("worked examples match the pricing engine", () => {
  const price = (rules: Array<{ action: PricingAction; priority?: number; appliesTo?: unknown }>, lines: PricingLineItem[]) =>
    evaluatePricing(
      rules.map((r, i) => ({ id: `r${i}`, priority: r.priority ?? i, schemaVersion: 1, when: null, appliesTo: (r.appliesTo ?? { all: true }) as never, action: r.action })),
      { deal: { currency: "USD" }, lineItems: lines }
    );
  const line = (qty: number, unit = 0, sku = "Seat-Adv") => ({ lineItemId: sku + qty + unit, sku, quantity: qty, listUnitPrice: unit });
  const amounts = (r: ReturnType<typeof price>) => r.lines.map((l) => l.computedAmount);
  const tiers = [
    { upTo: 100, unitPrice: { USD: 10 } },
    { upTo: null, unitPrice: { USD: 8 } },
  ];
  const usd = (n: number) => formatAmount(n, "USD");

  it.each<[string, () => number[]]>([
    ["flat", () => [price([{ action: { type: "flat", flatPrice: { USD: 20000 } } }], [line(1)]), price([{ action: { type: "flat", flatPrice: { USD: 20000 } } }], [line(5)])].flatMap(amounts)],
    ["perUnit", () => amounts(price([{ action: { type: "perUnit", unitPrice: { USD: 120 } } }], [line(25)]))],
    ["tiered-graduated", () => amounts(price([{ action: { type: "tiered", mode: "graduated", tiers } }], [line(150)]))],
    ["tiered-volume", () => amounts(price([{ action: { type: "tiered", mode: "volume", tiers } }], [line(150)]))],
    ["tiered-block", () => amounts(price([{ action: { type: "tiered", mode: "block", tiers: [{ upTo: null, flatPrice: { USD: 4500 }, blockSize: 250 }] } }], [line(300)]))],
    ["discount-percent", () => amounts(price([{ action: { type: "flat", flatPrice: { USD: 10000 } } }, { action: { type: "discount", percent: 15 } }], [line(1)]))],
    ["discount-amount", () => [10000, 2000].flatMap((p) => amounts(price([{ action: { type: "flat", flatPrice: { USD: p } } }, { action: { type: "discount", amount: { USD: 2500 } } }], [line(1)])))],
    ["minimum-line", () => amounts(price([{ action: { type: "minimum", scope: "line", amount: { USD: 500 } } }], [line(1, 300, "A"), line(1, 800, "B")]))],
    ["minimum-total", () => amounts(price([{ action: { type: "minimum", scope: "total", amount: { USD: 12000 } } }], [line(1, 6000, "A"), line(1, 3000, "B")]))],
  ])("%s", (key, compute) => {
    const text = ACTION_GUIDANCE[key as ActionKey].example;
    for (const amount of compute()) if (amount > 0) expect(text, `${key} example should state ${usd(amount)}`).toContain(usd(amount));
    expect(ACTION_GUIDANCE[key as ActionKey].when.length).toBeGreaterThan(30);
  });

  it("states the totals of the match-type examples", () => {
    const all = price([{ action: { type: "discount", percent: 10 } }], [line(1, 30000, "A"), line(1, 10000, "B")]);
    expect(APPLIES_GUIDANCE.all.example).toContain(usd(all.totals.list));
    expect(APPLIES_GUIDANCE.all.example).toContain(usd(all.totals.computed));
    const skus = price([{ action: { type: "flat", flatPrice: { USD: 1 } }, appliesTo: { skus: ["Seat-Adv", "Seat-Ent"] } }], [line(1, 5, "Seat-Adv-EU")]);
    expect(skus.unmatchedLines).toHaveLength(1);
    const prefix = price([{ action: { type: "flat", flatPrice: { USD: 1 } }, appliesTo: { skuPrefix: "Seat-" } }], [line(1, 5, "Seat-Ent-EU"), line(1, 5, "Svc-Seat-Setup")]);
    expect(prefix.unmatchedLines).toEqual(["Svc-Seat-Setup15"]);
    for (const key of APPLIES_KEYS) expect(APPLIES_GUIDANCE[key].example.length).toBeGreaterThan(30);
  });
});

// each starter template becomes a valid rule once its blank amounts are filled.
describe("starter templates", () => {
  it("covers the four starters and leaves every amount blank", () => {
    expect(PRICING_TEMPLATES.map((t) => t.id)).toEqual(["volume-discount", "regional-eur", "minimum-contract-value", "per-seat-tiers"]);
    for (const t of PRICING_TEMPLATES) {
      const form = t.form();
      const amounts = [...form.money, ...form.tiers.flatMap((tier) => tier.money)].map((m) => m.amount);
      if (form.actionKey !== "discount-percent") expect(amounts.every((a) => a === ""), t.id).toBe(true);
    }
  });

  it.each(PRICING_TEMPLATES.map((t) => [t.id, t] as const))("%s builds a valid document once amounts and match values are filled", (_id, t) => {
    const form = t.form();
    form.money = form.money.map((m) => ({ ...m, amount: m.amount || "100" }));
    form.tiers = form.tiers.map((tier, i) => ({ ...tier, money: tier.money.map((m) => ({ ...m, amount: String(50 - i * 10) })) }));
    if (form.appliesKey !== "all" && !form.appliesValue) form.appliesValue = "Seat-";
    const built = buildDocument(form);
    expect(built.errors).toEqual([]);
    expect(validatePricingRule(built.doc)).toEqual({ valid: true, errors: [] });
    expect(parseDocument(built.doc)).not.toBeNull();
  });

  it("refuses to build a template whose amounts are still blank", () => {
    const blank = PRICING_TEMPLATES.find((t) => t.id === "minimum-contract-value")!.form();
    expect(buildDocument(blank).errors.join(" ")).toMatch(/enter an amount/);
  });
});
