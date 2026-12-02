/**
 * Stacking: graduated, volume and block tiers, a percent discount, an amount discount, a
 * line minimum and a total minimum all on one quote, under every ordering of rule priority (7
 * rules, 5,040 orderings). The expected cents come from an independent exact-fraction model of the
 * evaluator's documented contract, not from the evaluator itself; every ordering is also
 * evaluated twice to prove determinism.
 *
 * Contract (rules/pricing.ts header): the first price action sets the base; discounts stack in
 * priority order; the line total is rounded half-up once; minimum(line) then floors it whatever its
 * priority; minimum(total) tops the group up last, apportioned by line weight. So among all 5,040
 * orderings only "percent before amount" or "amount before percent" can change the result.
 */
import { describe, expect, it } from "vitest";
import { centsById, ctxOf, line, permutations, priceChecked, rule, toCents } from "./support";
import type { PricingRuleInput } from "../rules/types";

const LINES = [
  line("G", "SEAT-G", 30, 25),
  line("V", "SEAT-V", 30, 25),
  line("B", "SEAT-B", 12, 25),
  line("A", "ADDON", 1, 100),
  line("S", "SVC", 3, 33.33),
];

type Spec = Omit<PricingRuleInput, "priority"> & { key: string };
const spec = (key: string, r: PricingRuleInput): Spec => ({ ...r, key });

function ruleSet(totalMinimum: number): Spec[] {
  return [
    spec("graduated", rule("graduated", 0, { skus: ["SEAT-G"] }, {
      type: "tiered",
      mode: "graduated",
      tiers: [
        { upTo: 10, unitPrice: { USD: 20 } },
        { upTo: 25, unitPrice: { USD: 15 } },
        { upTo: null, unitPrice: { USD: 10.005 } },
      ],
    })),
    spec("volume", rule("volume", 0, { skus: ["SEAT-V"] }, {
      type: "tiered",
      mode: "volume",
      tiers: [
        { upTo: 10, unitPrice: { USD: 20 } },
        { upTo: 25, unitPrice: { USD: 15 } },
        { upTo: null, unitPrice: { USD: 9.99 } },
      ],
    })),
    spec("block", rule("block", 0, { skus: ["SEAT-B"] }, {
      type: "tiered",
      mode: "block",
      tiers: [
        { upTo: 10, flatPrice: { USD: 100 }, blockSize: 5 },
        { upTo: null, flatPrice: { USD: 180 }, blockSize: 10 },
      ],
    })),
    spec("percent", rule("percent", 0, { all: true }, { type: "discount", percent: 12.5 })),
    spec("amount", rule("amount", 0, { all: true }, { type: "discount", amount: { USD: 40 } })),
    spec("lineMin", rule("lineMin", 0, { skuPrefix: "SEAT-" }, { type: "minimum", scope: "line", amount: { USD: 250 } })),
    spec("totalMin", rule("totalMin", 0, { all: true }, { type: "minimum", scope: "total", amount: { USD: totalMinimum } })),
  ];
}

// Hand-checked from the independent model (exact fractions):
//   G graduated 10x20 + 15x15 + 5x10.005 = 475.025 -> 47503 cents (half-up once).
//   V volume 30 x 9.99 = 299.70.  B block: 12 > 10 so the unbounded tier, ceil(12/10) = 2 x 180 = 360.
//   Percent first: G 47503 x 0.875 - 4000 = 37565.125 -> 37565; V 22223.75 -> 22224 -> floored to 25000;
//   B 27500; A 4750; S 9999 x 0.875 - 4000 = 4749.125 -> 4749. Sum 99564.
//   Amount first:  G (47503 - 4000) x 0.875 = 38065.125 -> 38065; V 22722.5 -> 22723 -> 25000;
//   B 28000; A 5250; S 5249.125 -> 5249. Sum 101564.
const EXPECTED = {
  percentFirst: {
    noFloor: { G: 37565, V: 25000, B: 27500, A: 4750, S: 4749, total: 99564 },
    // 1500.00 floor: shortfall 50436 cents apportioned floor(50436 * w / 99564), remainder on the last line.
    floored: { G: 56594, V: 37664, B: 41430, A: 7156, S: 7156, total: 150000 },
  },
  amountFirst: {
    noFloor: { G: 38065, V: 25000, B: 28000, A: 5250, S: 5249, total: 101564 },
    floored: { G: 56218, V: 36922, B: 41353, A: 7753, S: 7754, total: 150000 },
  },
};

function assign(order: Spec[]): PricingRuleInput[] {
  return order.map((r, priority) => {
    const { key, ...input } = r;
    return { ...input, id: input.id ?? key, priority: (priority + 1) * 10 };
  });
}

describe("stacking every rule kind on one quote, under every priority ordering", () => {
  for (const [label, floor, which] of [
    ["a total minimum that does not bind (0.01)", 0.01, "noFloor"],
    ["a total minimum that binds (1500.00)", 1500, "floored"],
  ] as const) {
    it(`matches the exact cents for all 5,040 orderings with ${label}, deterministically`, () => {
      const orders = permutations(ruleSet(floor));
      expect(orders).toHaveLength(5040);
      const ctx = ctxOf("USD", LINES);
      const seen = new Set<string>();
      for (const order of orders) {
        const rules = assign(order);
        const result = priceChecked(rules, ctx);
        const keys = order.map((r) => r.key);
        const percentFirst = keys.indexOf("percent") < keys.indexOf("amount");
        const want = EXPECTED[percentFirst ? "percentFirst" : "amountFirst"][which];
        const { total, ...lines } = want;
        expect(centsById(result), keys.join(" > ")).toEqual(lines);
        expect(toCents(result.totals.computed)).toBe(total);
        expect(toCents(result.totals.list)).toBe(toCents(30 * 25 * 2 + 12 * 25 + 100) + 9999);
        expect(result.errors).toEqual([]);
        expect(result.unmatchedLines).toEqual([]);
        seen.add(JSON.stringify(centsById(result)));
      }
      expect(seen.size).toBe(2);
    });
  }

  it("records each rule in priority order in a line's trace, discounts after the price action", () => {
    const rules = assign(ruleSet(1500).reverse());
    const result = priceChecked(rules, ctxOf("USD", LINES));
    const g = result.lines.find((l) => l.lineItemId === "G")!;
    expect(g.appliedRules.map((r) => r.ruleId)).toEqual(["graduated", "amount", "percent", "lineMin", "totalMin"]);
    expect(g.appliedRules[0].trace).toContain("graduated (30 units): 10 @ 20.00 + 15 @ 15.00 + 5 @ 10.005 = 475.03");
  });

  it("lets the highest-priority price action set the base and records later ones as skipped, whatever the order", () => {
    const flat = rule("flat", 0, { skuPrefix: "SEAT-" }, { type: "flat", flatPrice: { USD: 999 } });
    const perUnit = rule("perUnit", 0, { all: true }, { type: "perUnit", unitPrice: { USD: 1.25 } });
    const tier = ruleSet(0.01)[0];
    for (const order of permutations([flat, perUnit, tier])) {
      const rules = order.map((r, i) => ({ ...r, priority: i }));
      const result = priceChecked(rules, ctxOf("USD", LINES));
      const g = result.lines.find((l) => l.lineItemId === "G")!;
      const winner = order[0].id;
      const expected = winner === "flat" ? 99900 : winner === "perUnit" ? 3750 : 47503;
      expect(toCents(g.computedAmount), order.map((r) => r.id).join(" > ")).toBe(expected);
      const skipped = g.appliedRules.filter((r) => r.trace.includes("price action skipped: line already priced by a higher-priority rule"));
      expect(skipped).toHaveLength(2);
      // ADDON only matches perUnit, whatever its priority.
      expect(toCents(result.lines.find((l) => l.lineItemId === "A")!.computedAmount)).toBe(125);
    }
  });

  it("keeps ties in input order when two discounts share a priority", () => {
    const pct = { ...rule("pct", 5, { all: true }, { type: "discount", percent: 50 }) };
    const amt = { ...rule("amt", 5, { all: true }, { type: "discount", amount: { USD: 10 } }) };
    const ctx = ctxOf("USD", [line("A", "ADDON", 1, 100)]);
    expect(toCents(priceChecked([pct, amt], ctx).lines[0].computedAmount)).toBe(4000);
    expect(toCents(priceChecked([amt, pct], ctx).lines[0].computedAmount)).toBe(4500);
  });

  it("floors an amount discount larger than the line at zero, then lets the line minimum lift it", () => {
    const rules = [
      rule("big", 1, { all: true }, { type: "discount", amount: { USD: 10_000 } }),
      rule("floor", 2, { all: true }, { type: "minimum", scope: "line", amount: { USD: 12.34 } }),
    ];
    const result = priceChecked(rules, ctxOf("USD", [line("A", "ADDON", 4, 100), line("S", "SVC", 1, 5)]));
    expect(centsById(result)).toEqual({ A: 1234, S: 1234 });
    expect(result.totals.computed).toBe(24.68);
    expect(result.totals.discountAmount).toBe(380.32);
  });
});
