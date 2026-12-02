import { describe, expect, it } from "vitest";
import { priceDeal, selectPriceUpdates, type DealPricing, type DealPricingInput } from "./pricing";
import { priceLineByBook, type PriceBookEntry } from "./price-book";
import { validatePricingRule } from "./rules/pricing";
import { LINE_ITEM_OPS, PROPERTY_OPS } from "./rules/evaluate";
import type { PricingRuleInput } from "./rules/types";
import { ACTION_KEYS, APPLIES_KEYS, buildDocument, emptyForm, type MoneyRow, type PricingForm } from "@/components/settings/quoting/pricing-form";
import { PRICING_TEMPLATES } from "@/components/settings/quoting/pricing-templates";
import {
  LINE_ITEM_FIELDS,
  OPERATORS,
  conditionToJson,
  newRow,
  withOperator,
  withValue,
  type FieldDef,
  type FieldKind,
} from "@/components/settings/quoting/condition-model";
import { MODEL_LABELS, stepsFromForm, type EntryForm, type Model } from "@/components/settings/quoting/entry-fields";

/*
 * the pricing capability matrix. Every section below is keyed by a list the product itself
 * renders (ACTION_KEYS, PRICING_TEMPLATES, LINE_ITEM_FIELDS and the operator lists, APPLIES_KEYS,
 * MODEL_LABELS) and has an explicit expectations table with one entry per key. The completeness
 * tests at the end fail when a list gains a member the table does not cover.
 * Every expected number is worked out by hand in the comment beside it; none comes from the code under test.
 */

const sorted = (keys: readonly string[]) => [...keys].sort();

// ── Shared fixtures ────────────────────────────────────────────────────────────

interface Line {
  id: string;
  sku: string;
  productId: string;
  qty: number;
  price: number;
  recurring?: string | null;
}

function dealOf(currency: string, lines: Line[], extra: { deal?: Record<string, unknown>; company?: Record<string, string> } = {}): DealPricingInput {
  const currentPriceById = new Map<string, number>();
  const lineItems = lines.map((l) => {
    currentPriceById.set(l.id, l.price);
    return {
      lineItemId: l.id,
      sku: l.sku,
      name: l.sku,
      productId: l.productId,
      quantity: l.qty,
      listUnitPrice: l.price,
      recurringBillingPeriod: l.recurring ?? null,
    };
  });
  return { currency, deal: { currency, ...extra.deal }, company: extra.company ?? {}, lineItems, currentPriceById };
}

const ruleOf = (id: string, priority: number, doc: unknown): PricingRuleInput => ({
  id,
  name: id,
  priority,
  active: true,
  rule_json: doc as PricingRuleInput["rule_json"],
});

const priceWith = (input: DealPricingInput, rules: PricingRuleInput[]) => priceDeal("D1", input, rules, []);

/** The rule an admin gets from the guided form: form -> buildDocument -> validatePricingRule, then one rule. */
function ruleFromForm(form: PricingForm, id = "R1", priority = 100): PricingRuleInput {
  const { doc, errors } = buildDocument(form);
  expect(errors, "buildDocument errors").toEqual([]);
  const checked = validatePricingRule(doc);
  expect(checked.errors, "validatePricingRule errors").toEqual([]);
  expect(checked.valid).toBe(true);
  return ruleOf(id, priority, doc);
}

interface Cell {
  unit: number;
  amount: number;
}

function expectLines(pricing: DealPricing, cells: Record<string, Cell>) {
  for (const [id, cell] of Object.entries(cells)) {
    const line = pricing.lines.find((l) => String(l.lineItemId) === id);
    expect(line, `line ${id} exists`).toBeDefined();
    expect(line!.computedUnitPrice, `${id} unit price`).toBe(cell.unit);
    expect(line!.computedAmount, `${id} amount`).toBe(cell.amount);
  }
}

function expectUpdates(pricing: DealPricing, writes: Record<string, string>) {
  expect(selectPriceUpdates(pricing)).toEqual(Object.entries(writes).map(([id, price]) => ({ id, properties: { price } })));
}

const money = (usd: number, gbp: number): MoneyRow[] => [
  { currency: "USD", amount: String(usd) },
  { currency: "GBP", amount: String(gbp) },
];

// ── every rule action ──────────────────────────────────────────────────────
// Deal: L1 = 10 units listed at 100 (list 10 x 100 = 1,000), L2 = 4 units listed at 150 (list 4 x 150 = 600).
// HubSpot's current unit prices equal list, so any priced line whose unit differs drifts and is written.
// List total = 1,000 + 600 = 1,600.

const ACTION_DEAL = (currency: string) =>
  dealOf(currency, [
    { id: "L1", sku: "Seat-A", productId: "p1", qty: 10, price: 100 },
    { id: "L2", sku: "Svc-B", productId: "p2", qty: 4, price: 150 },
  ]);

interface Priced {
  cells: Record<string, Cell>;
  computed: number;
  updates: Record<string, string>;
  unmatched: string[];
}

const AT_LIST: Priced = {
  cells: { L1: { unit: 100, amount: 1000 }, L2: { unit: 150, amount: 600 } }, // 10 x 100 = 1,000 and 4 x 150 = 600, untouched
  computed: 1600, // 1,000 + 600
  updates: {},
  unmatched: ["L1", "L2"],
};

interface ActionCase {
  form: PricingForm;
  USD: Priced;
  GBP: Priced;
  /** EUR is a currency no rule prices: "list" means the rule fails closed and the lines stay at list, unmatched. */
  EUR: Priced | "list";
}

const DISCOUNT_10_USD: Priced = {
  cells: { L1: { unit: 90, amount: 900 }, L2: { unit: 135, amount: 540 } }, // 1,000 x 0.9 = 900 -> 900 / 10 = 90; 600 x 0.9 = 540 -> 540 / 4 = 135
  computed: 1440, // 900 + 540
  updates: { L1: "90", L2: "135" },
  unmatched: [],
};

const ACTION_CASES: Record<(typeof ACTION_KEYS)[number], ActionCase> = {
  flat: {
    form: { ...emptyForm("flat"), money: money(500, 400) },
    USD: {
      cells: { L1: { unit: 50, amount: 500 }, L2: { unit: 125, amount: 500 } }, // flat 500 per line: 500 / 10 = 50; 500 / 4 = 125
      computed: 1000, // 500 + 500
      updates: { L1: "50", L2: "125" },
      unmatched: [],
    },
    GBP: {
      cells: { L1: { unit: 40, amount: 400 }, L2: { unit: 100, amount: 400 } }, // flat 400: 400 / 10 = 40; 400 / 4 = 100
      computed: 800, // 400 + 400
      updates: { L1: "40", L2: "100" },
      unmatched: [],
    },
    EUR: "list",
  },
  perUnit: {
    form: { ...emptyForm("perUnit"), money: money(75, 60) },
    USD: {
      cells: { L1: { unit: 75, amount: 750 }, L2: { unit: 75, amount: 300 } }, // 10 x 75 = 750; 4 x 75 = 300
      computed: 1050, // 750 + 300
      updates: { L1: "75", L2: "75" },
      unmatched: [],
    },
    GBP: {
      cells: { L1: { unit: 60, amount: 600 }, L2: { unit: 60, amount: 240 } }, // 10 x 60 = 600; 4 x 60 = 240
      computed: 840, // 600 + 240
      updates: { L1: "60", L2: "60" },
      unmatched: [],
    },
    EUR: "list",
  },
  "tiered-graduated": {
    form: {
      ...emptyForm("tiered-graduated"),
      tiers: [
        { upTo: "5", money: money(100, 80), blockSize: "" },
        { upTo: "20", money: money(80, 64), blockSize: "" },
        { upTo: "", money: money(60, 48), blockSize: "" },
      ],
    },
    USD: {
      cells: { L1: { unit: 90, amount: 900 }, L2: { unit: 100, amount: 400 } }, // L1: 5 x 100 + 5 x 80 = 500 + 400 = 900 -> 90; L2: 4 x 100 = 400 -> 100
      computed: 1300, // 900 + 400
      updates: { L1: "90", L2: "100" },
      unmatched: [],
    },
    GBP: {
      cells: { L1: { unit: 72, amount: 720 }, L2: { unit: 80, amount: 320 } }, // L1: 5 x 80 + 5 x 64 = 400 + 320 = 720 -> 72; L2: 4 x 80 = 320 -> 80
      computed: 1040, // 720 + 320
      updates: { L1: "72", L2: "80" },
      unmatched: [],
    },
    EUR: "list",
  },
  "tiered-volume": {
    form: {
      ...emptyForm("tiered-volume"),
      tiers: [
        { upTo: "5", money: money(100, 85), blockSize: "" },
        { upTo: "20", money: money(85, 70), blockSize: "" },
        { upTo: "", money: money(70, 50), blockSize: "" },
      ],
    },
    USD: {
      cells: { L1: { unit: 85, amount: 850 }, L2: { unit: 100, amount: 400 } }, // L1: 10 units in the up-to-20 bracket, 10 x 85 = 850; L2: 4 units in the up-to-5 bracket, 4 x 100 = 400
      computed: 1250, // 850 + 400
      updates: { L1: "85", L2: "100" },
      unmatched: [],
    },
    GBP: {
      cells: { L1: { unit: 70, amount: 700 }, L2: { unit: 85, amount: 340 } }, // L1: 10 x 70 = 700; L2: 4 x 85 = 340
      computed: 1040, // 700 + 340
      updates: { L1: "70", L2: "85" },
      unmatched: [],
    },
    EUR: "list",
  },
  "tiered-block": {
    form: { ...emptyForm("tiered-block"), tiers: [{ upTo: "", money: money(600, 480), blockSize: "3" }] },
    USD: {
      cells: { L1: { unit: 240, amount: 2400 }, L2: { unit: 300, amount: 1200 } }, // blocks of 3: L1 ceil(10 / 3) = 4 x 600 = 2,400 -> 240; L2 ceil(4 / 3) = 2 x 600 = 1,200 -> 300
      computed: 3600, // 2,400 + 1,200
      updates: { L1: "240", L2: "300" },
      unmatched: [],
    },
    GBP: {
      cells: { L1: { unit: 192, amount: 1920 }, L2: { unit: 240, amount: 960 } }, // L1: 4 x 480 = 1,920 -> 192; L2: 2 x 480 = 960 -> 240
      computed: 2880, // 1,920 + 960
      updates: { L1: "192", L2: "240" },
      unmatched: [],
    },
    EUR: "list",
  },
  "discount-percent": {
    form: { ...emptyForm("discount-percent"), percent: "10" },
    USD: DISCOUNT_10_USD,
    GBP: DISCOUNT_10_USD, // a percent has no currency, and the list amounts are the same in GBP: same 900 and 540
    EUR: DISCOUNT_10_USD, // a percent discount is currency-neutral, so EUR is priced too (guidance: "Percent discounts do not depend on currency")
  },
  "discount-amount": {
    form: { ...emptyForm("discount-amount"), money: money(120, 90) },
    USD: {
      cells: { L1: { unit: 88, amount: 880 }, L2: { unit: 120, amount: 480 } }, // 1,000 - 120 = 880 -> 88; 600 - 120 = 480 -> 120
      computed: 1360, // 880 + 480
      updates: { L1: "88", L2: "120" },
      unmatched: [],
    },
    GBP: {
      cells: { L1: { unit: 91, amount: 910 }, L2: { unit: 127.5, amount: 510 } }, // 1,000 - 90 = 910 -> 91; 600 - 90 = 510 -> 510 / 4 = 127.5
      computed: 1420, // 910 + 510
      updates: { L1: "91", L2: "127.5" },
      unmatched: [],
    },
    EUR: "list",
  },
  "minimum-line": {
    form: { ...emptyForm("minimum-line"), money: money(700, 650) },
    USD: {
      cells: { L1: { unit: 100, amount: 1000 }, L2: { unit: 175, amount: 700 } }, // L1: 1,000 is above the 700 floor, unchanged; L2: 600 < 700 so 700 -> 700 / 4 = 175
      computed: 1700, // 1,000 + 700
      updates: { L2: "175" }, // L1 does not drift
      unmatched: [],
    },
    GBP: {
      cells: { L1: { unit: 100, amount: 1000 }, L2: { unit: 162.5, amount: 650 } }, // L1 above the 650 floor; L2: 600 < 650 so 650 -> 650 / 4 = 162.5
      computed: 1650, // 1,000 + 650
      updates: { L2: "162.5" },
      unmatched: [],
    },
    EUR: "list",
  },
  "minimum-total": {
    form: { ...emptyForm("minimum-total"), money: money(2000, 1800) },
    USD: {
      // Shortfall = 2,000 - 1,600 = 400, split by line share: L1 gets 400 x 1,000 / 1,600 = 250, L2 gets 400 - 250 = 150.
      cells: { L1: { unit: 125, amount: 1250 }, L2: { unit: 187.5, amount: 750 } }, // L1: 1,000 + 250 = 1,250 -> 125; L2: 600 + 150 = 750 -> 187.5
      computed: 2000, // 1,250 + 750
      updates: { L1: "125", L2: "187.5" },
      unmatched: [],
    },
    GBP: {
      // Shortfall = 1,800 - 1,600 = 200, split: L1 gets 200 x 1,000 / 1,600 = 125, L2 gets 200 - 125 = 75.
      cells: { L1: { unit: 112.5, amount: 1125 }, L2: { unit: 168.75, amount: 675 } }, // L1: 1,000 + 125 = 1,125 -> 112.5; L2: 600 + 75 = 675 -> 168.75
      computed: 1800, // 1,125 + 675
      updates: { L1: "112.5", L2: "168.75" },
      unmatched: [],
    },
    EUR: "list",
  },
};

describe("every rule action (ACTION_KEYS) prices a two-line deal", () => {
  for (const key of ACTION_KEYS) {
    const expected = ACTION_CASES[key];

    it(`${key}: the guided form builds a rule the validator accepts`, () => {
      expect(expected, `ACTION_CASES has an entry for ${key}`).toBeDefined();
      ruleFromForm(expected.form);
    });

    for (const currency of ["USD", "GBP"] as const) {
      it(`${key}: prices both lines in ${currency} and writes the drifted unit prices`, () => {
        expect(expected, `ACTION_CASES has an entry for ${key}`).toBeDefined();
        const exp = expected[currency];
        const pricing = priceWith(ACTION_DEAL(currency), [ruleFromForm(expected.form)]);
        expect(pricing.errors).toEqual([]);
        expectLines(pricing, exp.cells);
        expect(pricing.totals.list).toBe(1600); // 1,000 + 600
        expect(pricing.totals.computed).toBe(exp.computed);
        expect(pricing.unmatchedLines).toEqual(exp.unmatched);
        expectUpdates(pricing, exp.updates);
      });
    }

    it(`${key}: in EUR, a currency no amount is set for, ${expected?.EUR === "list" ? "the line stays at list and unmatched" : "the rule still prices (currency-neutral)"}`, () => {
      expect(expected, `ACTION_CASES has an entry for ${key}`).toBeDefined();
      const pricing = priceWith(ACTION_DEAL("EUR"), [ruleFromForm(expected.form)]);
      expect(pricing.errors).toEqual([]);
      const exp = expected.EUR === "list" ? AT_LIST : expected.EUR;
      expectLines(pricing, exp.cells);
      expect(pricing.totals.computed).toBe(exp.computed);
      expect(pricing.unmatchedLines).toEqual(exp.unmatched);
      expectUpdates(pricing, exp.updates);
      const traces = pricing.lines.flatMap((l) => l.appliedRules.flatMap((r) => r.trace));
      expect(traces.some((t) => t.startsWith("currency_not_configured"))).toBe(expected.EUR === "list");
    });
  }
});

// ── every starter template ─────────────────────────────────────────────────

interface TemplateScenario {
  deal: DealPricingInput;
  cells: Record<string, Cell>;
  computed: number;
  updates: Record<string, string>;
  unmatched: string[];
}

interface TemplateCase {
  /** What the admin types into the blanks the template leaves on purpose. */
  fill: (form: PricingForm) => PricingForm;
  /** Whether the template as shipped (blanks unfilled) must be refused by the form. */
  blankRejected: boolean;
  fires: TemplateScenario;
  stays: TemplateScenario;
}

const TEMPLATE_CASES: Record<string, TemplateCase> = {
  "volume-discount": {
    fill: (f) => f,
    blankRejected: false,
    fires: {
      // List: 10 x 4,000 = 40,000 and 4 x 5,000 = 20,000, total 60,000 which is more than 50,000.
      deal: dealOf("USD", [
        { id: "L1", sku: "Seat-A", productId: "p1", qty: 10, price: 4000 },
        { id: "L2", sku: "Svc-B", productId: "p2", qty: 4, price: 5000 },
      ]),
      cells: { L1: { unit: 3600, amount: 36000 }, L2: { unit: 4500, amount: 18000 } }, // 40,000 x 0.9 = 36,000 -> 3,600; 20,000 x 0.9 = 18,000 -> 4,500
      computed: 54000, // 36,000 + 18,000
      updates: { L1: "3600", L2: "4500" },
      unmatched: [],
    },
    stays: {
      // List: 10 x 4,000 = 40,000 and 4 x 2,500 = 10,000, total exactly 50,000, which is not more than 50,000.
      deal: dealOf("USD", [
        { id: "L1", sku: "Seat-A", productId: "p1", qty: 10, price: 4000 },
        { id: "L2", sku: "Svc-B", productId: "p2", qty: 4, price: 2500 },
      ]),
      cells: { L1: { unit: 4000, amount: 40000 }, L2: { unit: 2500, amount: 10000 } }, // untouched
      computed: 50000, // 40,000 + 10,000
      updates: {},
      unmatched: ["L1", "L2"],
    },
  },
  "regional-eur": {
    fill: (f) => ({ ...f, appliesValue: "Seat-Intl-", money: [{ currency: "EUR", amount: "70" }] }),
    blankRejected: true,
    fires: {
      // EUR deal: Seat-Intl-100 is 10 units; Svc-B does not start with Seat-Intl- so it stays.
      deal: dealOf(
        "EUR",
        [
          { id: "L1", sku: "Seat-Intl-100", productId: "p1", qty: 10, price: 100 },
          { id: "L2", sku: "Svc-B", productId: "p2", qty: 4, price: 150 },
        ],
        { deal: { deal_currency_code: "EUR" } }
      ),
      cells: { L1: { unit: 70, amount: 700 }, L2: { unit: 150, amount: 600 } }, // L1: 10 x 70 = 700; L2: untouched 4 x 150 = 600
      computed: 1300, // 700 + 600
      updates: { L1: "70" },
      unmatched: ["L2"],
    },
    stays: {
      // The same SKUs on a USD deal: the condition (deal_currency_code is EUR) is false.
      deal: dealOf(
        "USD",
        [
          { id: "L1", sku: "Seat-Intl-100", productId: "p1", qty: 10, price: 100 },
          { id: "L2", sku: "Svc-B", productId: "p2", qty: 4, price: 150 },
        ],
        { deal: { deal_currency_code: "USD" } }
      ),
      cells: { L1: { unit: 100, amount: 1000 }, L2: { unit: 150, amount: 600 } }, // untouched
      computed: 1600, // 1,000 + 600
      updates: {},
      unmatched: ["L1", "L2"],
    },
  },
  "minimum-contract-value": {
    fill: (f) => ({ ...f, money: [{ currency: "USD", amount: "2000" }] }),
    blankRejected: true,
    fires: {
      // List 10 x 100 = 1,000 and 4 x 150 = 600, total 1,600 which is under the 2,000 floor.
      deal: dealOf("USD", [
        { id: "L1", sku: "Seat-A", productId: "p1", qty: 10, price: 100 },
        { id: "L2", sku: "Svc-B", productId: "p2", qty: 4, price: 150 },
      ]),
      // Shortfall 2,000 - 1,600 = 400; L1 share 400 x 1,000 / 1,600 = 250, L2 share 400 - 250 = 150.
      cells: { L1: { unit: 125, amount: 1250 }, L2: { unit: 187.5, amount: 750 } }, // 1,000 + 250 = 1,250 -> 125; 600 + 150 = 750 -> 187.5
      computed: 2000, // 1,250 + 750
      updates: { L1: "125", L2: "187.5" },
      unmatched: [],
    },
    stays: {
      // List 10 x 150 = 1,500 and 4 x 250 = 1,000, total 2,500 which is above the 2,000 floor: no top-up.
      deal: dealOf("USD", [
        { id: "L1", sku: "Seat-A", productId: "p1", qty: 10, price: 150 },
        { id: "L2", sku: "Svc-B", productId: "p2", qty: 4, price: 250 },
      ]),
      cells: { L1: { unit: 150, amount: 1500 }, L2: { unit: 250, amount: 1000 } }, // unchanged
      computed: 2500, // 1,500 + 1,000
      updates: {},
      unmatched: [], // the floor rule is evaluated on both lines, so they are matched (above floor), not unmatched
    },
  },
  "per-seat-tiers": {
    fill: (f) => ({
      ...f,
      appliesValue: "Seat-",
      tiers: f.tiers.map((t, i) => ({ ...t, money: [{ currency: "USD", amount: ["100", "90", "80"][i] }] })),
    }),
    blankRejected: true,
    fires: {
      deal: dealOf("USD", [
        { id: "L1", sku: "Seat-Pro", productId: "p1", qty: 60, price: 120 },
        { id: "L2", sku: "Seat-Lite", productId: "p2", qty: 50, price: 120 },
        { id: "L3", sku: "Svc-B", productId: "p3", qty: 4, price: 150 },
      ]),
      cells: {
        L1: { unit: 90, amount: 5400 }, // 60 seats: 10 x 100 + 40 x 90 + 10 x 80 = 1,000 + 3,600 + 800 = 5,400 -> 90
        L2: { unit: 92, amount: 4600 }, // 50 seats stay inside tier 2: 10 x 100 + 40 x 90 = 1,000 + 3,600 = 4,600 -> 92
        L3: { unit: 150, amount: 600 }, // not a Seat- SKU: 4 x 150 = 600
      },
      computed: 10600, // 5,400 + 4,600 + 600
      updates: { L1: "90", L2: "92" },
      unmatched: ["L3"],
    },
    stays: {
      // Svc-Seat-Pro contains Seat- but does not start with it; Pro-A is another family.
      deal: dealOf("USD", [
        { id: "L1", sku: "Svc-Seat-Pro", productId: "p1", qty: 60, price: 120 },
        { id: "L2", sku: "Pro-A", productId: "p2", qty: 10, price: 100 },
      ]),
      cells: { L1: { unit: 120, amount: 7200 }, L2: { unit: 100, amount: 1000 } }, // 60 x 120 = 7,200 and 10 x 100 = 1,000, untouched
      computed: 8200, // 7,200 + 1,000
      updates: {},
      unmatched: ["L1", "L2"],
    },
  },
};

describe("every starter template (PRICING_TEMPLATES) fires on a deal built to match and not on one built to miss", () => {
  for (const template of PRICING_TEMPLATES) {
    const expected = TEMPLATE_CASES[template.id];

    it(`${template.id}: as shipped, ${expected?.blankRejected ? "the blank amounts are refused until filled" : "it is complete and valid as is"}`, () => {
      expect(expected, `TEMPLATE_CASES has an entry for ${template.id}`).toBeDefined();
      const { errors } = buildDocument(template.form());
      expect(errors.length > 0).toBe(expected.blankRejected);
    });

    for (const scenario of ["fires", "stays"] as const) {
      it(`${template.id}: ${scenario === "fires" ? "fires on the matching deal" : "does not fire on the missing deal"}`, () => {
        expect(expected, `TEMPLATE_CASES has an entry for ${template.id}`).toBeDefined();
        const sc = expected[scenario];
        const rule = ruleFromForm(expected.fill(template.form()), template.id, template.priority);
        const pricing = priceWith(sc.deal, [rule]);
        expect(pricing.errors).toEqual([]);
        expectLines(pricing, sc.cells);
        expect(pricing.totals.computed).toBe(sc.computed);
        expect(pricing.unmatchedLines).toEqual(sc.unmatched);
        expectUpdates(pricing, sc.updates);
      });
    }
  }
});

// ── every condition the builder offers ─────────────────────────────────────
// Base deal: L1 = Seat-A, product p1, 10 x 100 = 1,000, recurring annual; L2 = Svc-B, product p2, 4 x 150 = 600.
// List total 1,600, 2 line items. Deal properties: string "Acme Renewal", number 5000, enumeration "closedwon",
// boolean "true", date 2026-03-31T09:00:00Z. The "bare" deal has no recurring line and none of those properties.
// A 10% discount applies on every line when the condition is true: 1,000 -> 900 (unit 90), 600 -> 540 (unit 135).

type Variant = "base" | "bare";
interface Branch {
  value?: string;
  deal?: Variant;
}
interface CondCase {
  yes: Branch;
  no: Branch;
}

const condDeal = (variant: Variant) =>
  dealOf(
    "USD",
    [
      { id: "L1", sku: "Seat-A", productId: "p1", qty: 10, price: 100, recurring: variant === "base" ? "annual" : null },
      { id: "L2", sku: "Svc-B", productId: "p2", qty: 4, price: 150 },
    ],
    {
      deal:
        variant === "base"
          ? { t_string: "Acme Renewal", t_number: "5000", t_enum: "closedwon", t_bool: "true", t_date: "2026-03-31T09:00:00Z" }
          : {},
    }
  );

const PROPERTY_FIELD: Record<string, FieldDef> = {
  string: { key: "deal.t_string", source: "deal", property: "t_string", label: "String", kind: "string" },
  number: { key: "deal.t_number", source: "deal", property: "t_number", label: "Number", kind: "number" },
  enumeration: { key: "deal.t_enum", source: "deal", property: "t_enum", label: "Enumeration", kind: "enumeration" },
  boolean: { key: "deal.t_bool", source: "deal", property: "t_bool", label: "Boolean", kind: "boolean" },
  date: { key: "deal.t_date", source: "deal", property: "t_date", label: "Date", kind: "date" },
};

const HAS_PAIR = (kindPrefix: string): Record<string, CondCase> => ({
  [`${kindPrefix}|HAS`]: { yes: { deal: "base" }, no: { deal: "bare" } },
  [`${kindPrefix}|not:HAS`]: { yes: { deal: "bare" }, no: { deal: "base" } },
});

const COND_CASES: Record<string, CondCase> = {
  // Line-item fields
  "lineItems.sku|HAS_SKU": { yes: { value: "Seat-A" }, no: { value: "Nope" } }, // Seat-A is on L1
  "lineItems.sku|not:HAS_SKU": { yes: { value: "Nope" }, no: { value: "Seat-A" } },
  "lineItems.sku|SKU_PREFIX": { yes: { value: "Seat-" }, no: { value: "Zzz-" } }, // L1 starts with Seat-
  "lineItems.sku|not:SKU_PREFIX": { yes: { value: "Zzz-" }, no: { value: "Seat-" } },
  "lineItems.product|PRODUCT_ID_IN": { yes: { value: "p9, p1" }, no: { value: "p8, p9" } }, // p1 is on L1
  "lineItems.product|not:PRODUCT_ID_IN": { yes: { value: "p8, p9" }, no: { value: "p9, p2" } }, // p2 is on L2
  "lineItems.recurring|HAS_RECURRING": { yes: { deal: "base" }, no: { deal: "bare" } },
  "lineItems.recurring|not:HAS_RECURRING": { yes: { deal: "bare" }, no: { deal: "base" } },
  "lineItems.total|TOTAL_GT": { yes: { value: "1599" }, no: { value: "1600" } }, // 1,000 + 600 = 1,600 > 1,599 but not > 1,600
  "lineItems.total|not:TOTAL_GT": { yes: { value: "1600" }, no: { value: "1599" } }, // at most 1,600
  "lineItems.count|COUNT_GT": { yes: { value: "1" }, no: { value: "2" } }, // 2 lines > 1 but not > 2
  "lineItems.count|not:COUNT_GT": { yes: { value: "2" }, no: { value: "1" } },
  // String
  "string|EQ": { yes: { value: "Acme Renewal" }, no: { value: "Acme" } },
  "string|NEQ": { yes: { value: "Acme" }, no: { value: "Acme Renewal" } },
  "string|CONTAINS": { yes: { value: "renew" }, no: { value: "expansion" } }, // case-insensitive substring
  "string|not:CONTAINS": { yes: { value: "expansion" }, no: { value: "renew" } },
  "string|IN": { yes: { value: "Foo, Acme Renewal" }, no: { value: "Foo, Bar" } },
  "string|not:IN": { yes: { value: "Foo, Bar" }, no: { value: "Foo, Acme Renewal" } },
  ...HAS_PAIR("string"),
  // Number (5000); equals and does not equal compare numerically
  "number|num:EQ": { yes: { value: "5000" }, no: { value: "4999" } },
  "number|num:NEQ": { yes: { value: "4999" }, no: { value: "5000" } },
  "number|GT": { yes: { value: "4999" }, no: { value: "5000" } },
  "number|GTE": { yes: { value: "5000" }, no: { value: "5001" } },
  "number|LT": { yes: { value: "5001" }, no: { value: "5000" } },
  "number|LTE": { yes: { value: "5000" }, no: { value: "4999" } },
  ...HAS_PAIR("number"),
  // Enumeration ("closedwon")
  "enumeration|EQ": { yes: { value: "closedwon" }, no: { value: "open" } },
  "enumeration|NEQ": { yes: { value: "open" }, no: { value: "closedwon" } },
  "enumeration|IN": { yes: { value: "open, closedwon" }, no: { value: "open, lost" } },
  "enumeration|not:IN": { yes: { value: "open, lost" }, no: { value: "open, closedwon" } },
  ...HAS_PAIR("enumeration"),
  // Boolean ("true")
  "boolean|EQ": { yes: { value: "true" }, no: { value: "false" } },
  ...HAS_PAIR("boolean"),
  // Date (2026-03-31T09:00:00Z): "is on" matches the day
  "date|CONTAINS": { yes: { value: "2026-03-31" }, no: { value: "2026-04-01" } },
  "date|not:CONTAINS": { yes: { value: "2026-04-01" }, no: { value: "2026-03-31" } },
  ...HAS_PAIR("date"),
};

interface CondInstance {
  id: string;
  field: FieldDef;
  choiceKey: string;
  label: string;
}

const PROPERTY_KINDS = (Object.keys(OPERATORS) as FieldKind[]).filter((kind) => !kind.startsWith("li-"));

const CONDITION_INSTANCES: CondInstance[] = [
  ...LINE_ITEM_FIELDS.flatMap((field) => OPERATORS[field.kind].map((c) => ({ id: `${field.key}|${c.key}`, field, choiceKey: c.key, label: `${field.label} ${c.label}` }))),
  ...PROPERTY_KINDS.flatMap((kind) =>
    OPERATORS[kind].map((c) => ({ id: `${kind}|${c.key}`, field: PROPERTY_FIELD[kind], choiceKey: c.key, label: `${kind} ${c.label}` }))
  ),
];

/** The rule node the builder stores for one operator and value: newRow, withOperator, withValue, conditionToJson. */
function nodeFor(field: FieldDef, choiceKey: string, value: string | undefined) {
  let row = withOperator(newRow(field), field, choiceKey);
  if (value !== undefined) row = withValue(row, field, value);
  return conditionToJson(row);
}

describe("every condition (LINE_ITEM_FIELDS and the property operators) gates a 10% discount", () => {
  for (const inst of CONDITION_INSTANCES) {
    const expected = COND_CASES[inst.id];

    for (const branch of ["yes", "no"] as const) {
      it(`${inst.id} (${inst.label}): a 10% discount ${branch === "yes" ? "applies when true" : "does not apply when false"}`, () => {
        expect(inst.field, `a field definition exists for ${inst.id}`).toBeDefined();
        expect(expected, `COND_CASES has an entry for ${inst.id}`).toBeDefined();
        const b = expected[branch];
        const node = nodeFor(inst.field, inst.choiceKey, b.value);
        const form: PricingForm = { ...emptyForm("discount-percent"), percent: "10", when: JSON.stringify(node) };
        const pricing = priceWith(condDeal(b.deal ?? "base"), [ruleFromForm(form)]);
        expect(pricing.errors).toEqual([]);
        if (branch === "yes") {
          expectLines(pricing, { L1: { unit: 90, amount: 900 }, L2: { unit: 135, amount: 540 } }); // 1,000 x 0.9 = 900 -> 90; 600 x 0.9 = 540 -> 135
          expect(pricing.totals.computed).toBe(1440); // 900 + 540
          expect(pricing.unmatchedLines).toEqual([]);
          expectUpdates(pricing, { L1: "90", L2: "135" });
        } else {
          expectLines(pricing, { L1: { unit: 100, amount: 1000 }, L2: { unit: 150, amount: 600 } }); // untouched
          expect(pricing.totals.computed).toBe(1600); // 1,000 + 600
          expect(pricing.unmatchedLines).toEqual(["L1", "L2"]);
          expectUpdates(pricing, {});
        }
      });
    }
  }

  it("a company-source property condition reads the company record: industry is Software", () => {
    const field: FieldDef = { key: "company.industry", source: "company", property: "industry", label: "Industry", kind: "string" };
    for (const [value, discounted] of [["Software", true], ["Banking", false]] as const) {
      const form: PricingForm = { ...emptyForm("discount-percent"), percent: "10", when: JSON.stringify(nodeFor(field, "EQ", value)) };
      const input = dealOf("USD", [{ id: "L1", sku: "Seat-A", productId: "p1", qty: 10, price: 100 }], { company: { industry: "Software" } });
      const pricing = priceWith(input, [ruleFromForm(form)]);
      expect(pricing.lines[0].computedAmount).toBe(discounted ? 900 : 1000); // 1,000 x 0.9 = 900, or untouched 1,000
    }
  });
});

// ── every "applies to" option ──────────────────────────────────────────────
// A = Seat-Adv, product 2001, 10 x 100 = 1,000;  B = Seat-Ent, product 2002, 5 x 200 = 1,000;
// C = Seat-Adv-EU, product 2003, 4 x 250 = 1,000;  D = Svc-Seat-Setup, product 3001, 2 x 300 = 600.
// A 10% discount prices a selected line: A 900 (unit 90), B 900 (unit 180), C 900 (unit 225), D 540 (unit 270).

const APPLIES_DEAL = () =>
  dealOf("USD", [
    { id: "A", sku: "Seat-Adv", productId: "2001", qty: 10, price: 100 },
    { id: "B", sku: "Seat-Ent", productId: "2002", qty: 5, price: 200 },
    { id: "C", sku: "Seat-Adv-EU", productId: "2003", qty: 4, price: 250 },
    { id: "D", sku: "Svc-Seat-Setup", productId: "3001", qty: 2, price: 300 },
  ]);

const APPLIES_PRICED: Record<string, Cell> = {
  A: { unit: 90, amount: 900 }, // 1,000 x 0.9 = 900 / 10
  B: { unit: 180, amount: 900 }, // 1,000 x 0.9 = 900 / 5
  C: { unit: 225, amount: 900 }, // 1,000 x 0.9 = 900 / 4
  D: { unit: 270, amount: 540 }, // 600 x 0.9 = 540 / 2
};
const APPLIES_LIST: Record<string, Cell> = {
  A: { unit: 100, amount: 1000 }, // 10 x 100
  B: { unit: 200, amount: 1000 }, // 5 x 200
  C: { unit: 250, amount: 1000 }, // 4 x 250
  D: { unit: 300, amount: 600 }, // 2 x 300
};

const APPLIES_CASES: Record<(typeof APPLIES_KEYS)[number], { value: string; selected: string[]; computed: number }> = {
  all: { value: "", selected: ["A", "B", "C", "D"], computed: 3240 }, // 900 + 900 + 900 + 540
  productIds: { value: "2001, 2002", selected: ["A", "B"], computed: 3400 }, // 900 + 900 + 1,000 + 600
  skus: { value: "Seat-Adv, Seat-Ent", selected: ["A", "B"], computed: 3400 }, // exact match only: Seat-Adv-EU (C) is not selected; 900 + 900 + 1,000 + 600
  skuPrefix: { value: "Seat-", selected: ["A", "B", "C"], computed: 3300 }, // Svc-Seat-Setup does not start with Seat-; 900 + 900 + 900 + 600
};

describe("every applies-to option (APPLIES_KEYS) prices exactly the intended lines", () => {
  for (const key of APPLIES_KEYS) {
    const expected = APPLIES_CASES[key];

    it(`${key}: prices exactly ${expected?.selected.join(", ")} and leaves the rest at list`, () => {
      expect(expected, `APPLIES_CASES has an entry for ${key}`).toBeDefined();
      const form: PricingForm = { ...emptyForm("discount-percent"), percent: "10", appliesKey: key, appliesValue: expected.value };
      const pricing = priceWith(APPLIES_DEAL(), [ruleFromForm(form)]);
      const cells = Object.fromEntries(Object.keys(APPLIES_LIST).map((id) => [id, expected.selected.includes(id) ? APPLIES_PRICED[id] : APPLIES_LIST[id]]));
      expectLines(pricing, cells);
      expect(pricing.totals.list).toBe(3600); // 1,000 + 1,000 + 1,000 + 600
      expect(pricing.totals.computed).toBe(expected.computed);
      expect(pricing.unmatchedLines).toEqual(Object.keys(APPLIES_LIST).filter((id) => !expected.selected.includes(id)));
      expectUpdates(pricing, Object.fromEntries(expected.selected.map((id) => [id, String(APPLIES_PRICED[id].unit)])));
    });

    it(`${key}: ${key === "all" ? "needs no value" : "refuses an empty value"}`, () => {
      expect(expected, `APPLIES_CASES has an entry for ${key}`).toBeDefined();
      const { errors } = buildDocument({ ...emptyForm("discount-percent"), percent: "10", appliesKey: key, appliesValue: "" });
      expect(errors.length).toBe(key === "all" ? 0 : 1);
    });
  }
});

// ── every price book model ─────────────────────────────────────────────────
// Quantity 10 on every model. USD and GBP amounts per model (list line amount for the entry, alone):
//   flat       USD 2,000 / GBP 1,500 regardless of quantity
//   perUnit    USD 75 x 10 = 750 / GBP 60 x 10 = 600
//   volume     brackets up to 5, up to 20, above: USD 100 / 90 / 80, GBP 80 / 70 / 60; qty 10 is in the up-to-20 bracket
//   graduated  same brackets: USD 5 x 100 + 5 x 90 = 950, GBP 5 x 80 + 5 x 70 = 750
//   block      blocks of 4, up to 20 at USD 350 / GBP 240 per block, above at 300 / 200; ceil(10 / 4) = 3 blocks

interface BookCase {
  entryForm: (currencies: string[]) => EntryForm;
  alone: { USD: Cell; GBP: Cell };
  percent10: Cell;
  amount150: Cell;
  minimumBinds: { floor: number; cell: Cell };
  uplift3Year2: Cell;
}

const tiersOf = (rows: Array<[string, string, string, string]>) =>
  rows.map(([upTo, usd, gbp, blockSize]) => ({ upTo, amounts: { USD: usd, GBP: gbp }, blockSize }));

const BOOK_ENTRY_FORM: Record<Model, (currencies: string[]) => EntryForm> = {
  flat: (currencies) => ({ currencies, model: "flat", amounts: { USD: "2000", GBP: "1500" }, tiers: [], discounts: [], minimum: {} }),
  perUnit: (currencies) => ({ currencies, model: "perUnit", amounts: { USD: "75", GBP: "60" }, tiers: [], discounts: [], minimum: {} }),
  volume: (currencies) => ({
    currencies,
    model: "volume",
    amounts: {},
    tiers: tiersOf([["5", "100", "80", ""], ["20", "90", "70", ""], ["", "80", "60", ""]]),
    discounts: [],
    minimum: {},
  }),
  graduated: (currencies) => ({
    currencies,
    model: "graduated",
    amounts: {},
    tiers: tiersOf([["5", "100", "80", ""], ["20", "90", "70", ""], ["", "80", "60", ""]]),
    discounts: [],
    minimum: {},
  }),
  block: (currencies) => ({
    currencies,
    model: "block",
    amounts: {},
    tiers: tiersOf([["20", "350", "240", "4"], ["", "300", "200", "4"]]),
    discounts: [],
    minimum: {},
  }),
};

const BOOK_CASES: Record<Model, BookCase> = {
  flat: {
    entryForm: BOOK_ENTRY_FORM.flat,
    alone: { USD: { amount: 2000, unit: 200 }, GBP: { amount: 1500, unit: 150 } }, // 2,000 / 10 = 200; 1,500 / 10 = 150
    percent10: { amount: 1800, unit: 180 }, // 2,000 x 0.9 = 1,800 / 10
    amount150: { amount: 1850, unit: 185 }, // 2,000 - 150 = 1,850 / 10
    minimumBinds: { floor: 2500, cell: { amount: 2500, unit: 250 } }, // 2,000 < 2,500 so 2,500 / 10
    uplift3Year2: { amount: 2060, unit: 206 }, // unit 200 x 1.03 = 206; 206 x 10 = 2,060
  },
  perUnit: {
    entryForm: BOOK_ENTRY_FORM.perUnit,
    alone: { USD: { amount: 750, unit: 75 }, GBP: { amount: 600, unit: 60 } }, // 10 x 75; 10 x 60
    percent10: { amount: 675, unit: 67.5 }, // 750 x 0.9 = 675 / 10
    amount150: { amount: 600, unit: 60 }, // 750 - 150 = 600 / 10
    minimumBinds: { floor: 1500, cell: { amount: 1500, unit: 150 } }, // 750 < 1,500 so 1,500 / 10
    uplift3Year2: { amount: 772.5, unit: 77.25 }, // 75 x 1.03 = 77.25; 77.25 x 10 = 772.50
  },
  volume: {
    entryForm: BOOK_ENTRY_FORM.volume,
    alone: { USD: { amount: 900, unit: 90 }, GBP: { amount: 700, unit: 70 } }, // 10 x 90; 10 x 70
    percent10: { amount: 810, unit: 81 }, // 900 x 0.9 = 810 / 10
    amount150: { amount: 750, unit: 75 }, // 900 - 150 = 750 / 10
    minimumBinds: { floor: 1500, cell: { amount: 1500, unit: 150 } }, // 900 < 1,500
    uplift3Year2: { amount: 927, unit: 92.7 }, // 90 x 1.03 = 92.70; 92.70 x 10 = 927
  },
  graduated: {
    entryForm: BOOK_ENTRY_FORM.graduated,
    alone: { USD: { amount: 950, unit: 95 }, GBP: { amount: 750, unit: 75 } }, // 5 x 100 + 5 x 90 = 500 + 450 = 950; 5 x 80 + 5 x 70 = 400 + 350 = 750
    percent10: { amount: 855, unit: 85.5 }, // 950 x 0.9 = 855 / 10
    amount150: { amount: 800, unit: 80 }, // 950 - 150 = 800 / 10
    minimumBinds: { floor: 1500, cell: { amount: 1500, unit: 150 } }, // 950 < 1,500
    uplift3Year2: { amount: 978.5, unit: 97.85 }, // 95 x 1.03 = 97.85; 97.85 x 10 = 978.50
  },
  block: {
    entryForm: BOOK_ENTRY_FORM.block,
    alone: { USD: { amount: 1050, unit: 105 }, GBP: { amount: 720, unit: 72 } }, // 3 x 350 = 1,050; 3 x 240 = 720
    percent10: { amount: 945, unit: 94.5 }, // 1,050 x 0.9 = 945 / 10
    amount150: { amount: 900, unit: 90 }, // 1,050 - 150 = 900 / 10
    minimumBinds: { floor: 1500, cell: { amount: 1500, unit: 150 } }, // 1,050 < 1,500
    uplift3Year2: { amount: 1081.5, unit: 108.15 }, // 105 x 1.03 = 108.15; 108.15 x 10 = 1,081.50
  },
};

const bookEntry = (form: EntryForm): PriceBookEntry => {
  const { steps, minLine } = stepsFromForm(form);
  return { productId: "p1", name: "Entry", steps, minLine, version: 1 };
};

/** The book line (10 units, HubSpot price 100) and one product with no entry (2 x 50 = 100), priced with no rules. */
function priceBookDeal(entry: PriceBookEntry, currency: string, uplift: { percent: number; year: number } | null = null) {
  const { booked, note } = priceLineByBook(entry, 10, currency, uplift);
  const input = dealOf(currency, [
    { id: "B1", sku: "Book-X", productId: "p1", qty: 10, price: 100 },
    { id: "P2", sku: "Plain", productId: "p9", qty: 2, price: 50 },
  ]);
  if (booked) {
    Object.assign(input.lineItems[0], {
      listUnitPrice: booked.listUnitPrice,
      listLineAmount: booked.listLineAmount,
      bookTrace: booked.bookTrace,
      bookName: booked.bookName,
      bookVersion: booked.bookVersion,
      ...(booked.floorAmount !== null ? { floorAmount: booked.floorAmount, floorName: booked.floorName, floorRuleId: booked.floorRuleId } : {}),
    });
  }
  return { booked, note, pricing: priceWith(input, []) };
}

function expectBookLine(pricing: DealPricing, cell: Cell) {
  expectLines(pricing, { B1: cell, P2: { unit: 50, amount: 100 } }); // P2: 2 x 50 = 100, no entry, untouched
  expect(pricing.unmatchedLines).toEqual(["P2"]); // the book prices B1, so only P2 is unmatched
  expectUpdates(pricing, { B1: String(cell.unit) }); // B1 drifts from HubSpot's 100 for every case below
  expect(pricing.lines[0].bookName).toBe("Entry");
}

describe("every price book model (MODEL_LABELS) prices alone, with discounts, with a product minimum and with uplift", () => {
  for (const model of Object.keys(MODEL_LABELS) as Model[]) {
    const expected = BOOK_CASES[model];

    for (const currency of ["USD", "GBP"] as const) {
      it(`${model}: alone in ${currency}`, () => {
        expect(expected, `BOOK_CASES has an entry for ${model}`).toBeDefined();
        const cell = expected.alone[currency];
        const { booked, pricing } = priceBookDeal(bookEntry(expected.entryForm(["USD", "GBP"])), currency);
        expect(booked!.listLineAmount).toBe(cell.amount);
        expect(booked!.listUnitPrice).toBe(cell.unit);
        expect(booked!.floorAmount).toBeNull();
        expectBookLine(pricing, cell);
        expect(pricing.totals.computed).toBe(cell.amount + 100); // book line + P2's 100
      });
    }

    it(`${model}: in EUR the entry has no price, so the line keeps list and the note says currency`, () => {
      expect(expected, `BOOK_CASES has an entry for ${model}`).toBeDefined();
      const { booked, note } = priceLineByBook(bookEntry(expected.entryForm(["USD", "GBP"])), 10, "EUR", null);
      expect(booked).toBeNull();
      expect(note).toBe("currency");
    });

    it(`${model}: with a 10 percent discount step`, () => {
      expect(expected, `BOOK_CASES has an entry for ${model}`).toBeDefined();
      const form = { ...expected.entryForm(["USD"]), discounts: [{ kind: "percent" as const, percent: "10", amounts: {} }] };
      const { booked, pricing } = priceBookDeal(bookEntry(form), "USD");
      expect(booked!.listLineAmount).toBe(expected.percent10.amount);
      expectBookLine(pricing, expected.percent10);
    });

    it(`${model}: with a 150 amount discount step`, () => {
      expect(expected, `BOOK_CASES has an entry for ${model}`).toBeDefined();
      const form = { ...expected.entryForm(["USD"]), discounts: [{ kind: "amount" as const, percent: "", amounts: { USD: "150" } }] };
      const { booked, pricing } = priceBookDeal(bookEntry(form), "USD");
      expect(booked!.listLineAmount).toBe(expected.amount150.amount);
      expectBookLine(pricing, expected.amount150);
    });

    it(`${model}: a product minimum that binds raises the line to the floor`, () => {
      expect(expected, `BOOK_CASES has an entry for ${model}`).toBeDefined();
      const { floor, cell } = expected.minimumBinds;
      const form = { ...expected.entryForm(["USD"]), minimum: { USD: String(floor) } };
      const { booked, pricing } = priceBookDeal(bookEntry(form), "USD");
      expect(booked!.floorAmount).toBe(floor);
      expect(booked!.listLineAmount).toBe(expected.alone.USD.amount); // the minimum is applied after rules, not inside the book amount
      expectBookLine(pricing, cell);
    });

    it(`${model}: a product minimum of 500, below every model's line amount, changes nothing`, () => {
      expect(expected, `BOOK_CASES has an entry for ${model}`).toBeDefined();
      const form = { ...expected.entryForm(["USD"]), minimum: { USD: "500" } };
      const { pricing } = priceBookDeal(bookEntry(form), "USD");
      expectBookLine(pricing, expected.alone.USD);
    });

    it(`${model}: a year 2 line at 3 percent uplift`, () => {
      expect(expected, `BOOK_CASES has an entry for ${model}`).toBeDefined();
      const { booked, pricing } = priceBookDeal(bookEntry(expected.entryForm(["USD"])), "USD", { percent: 3, year: 1 });
      expect(booked!.listUnitPrice).toBe(expected.uplift3Year2.unit);
      expect(booked!.listLineAmount).toBe(expected.uplift3Year2.amount);
      expectBookLine(pricing, expected.uplift3Year2);
    });
  }
});

// ── completeness ───────────────────────────────────────────────────────────

describe("the expectations tables cover every member of the lists the product renders", () => {
  it("every rule action has an expectations entry and no entry is stale", () => {
    expect(sorted(Object.keys(ACTION_CASES))).toEqual(sorted(ACTION_KEYS));
  });

  it("every starter template has an expectations entry and no entry is stale", () => {
    expect(sorted(Object.keys(TEMPLATE_CASES))).toEqual(sorted(PRICING_TEMPLATES.map((t) => t.id)));
  });

  it("every line-item field and operator, and every property operator by field kind, has an expectations entry", () => {
    const needed = CONDITION_INSTANCES.map((i) => i.id);
    expect(sorted(Object.keys(COND_CASES))).toEqual(sorted(needed));
    for (const kind of PROPERTY_KINDS) expect(PROPERTY_FIELD[kind], `a test field exists for kind ${kind}`).toBeDefined();
  });

  it("every operator the evaluator accepts is offered by at least one builder choice", () => {
    const offered = new Set(Object.values(OPERATORS).flatMap((choices) => choices.map((c) => c.op)));
    for (const op of [...PROPERTY_OPS, ...LINE_ITEM_OPS]) expect(offered.has(op), `no builder choice emits ${op}`).toBe(true);
  });

  it("every applies-to option has an expectations entry and no entry is stale", () => {
    expect(sorted(Object.keys(APPLIES_CASES))).toEqual(sorted(APPLIES_KEYS));
  });

  it("every price book model has an expectations entry and no entry is stale", () => {
    expect(sorted(Object.keys(BOOK_CASES))).toEqual(sorted(Object.keys(MODEL_LABELS)));
  });
});
