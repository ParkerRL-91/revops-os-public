/**
 * Product matching: all, productIds, skus and skuPrefix selectors, overlapping matches,
 * group-scoped total minimums over overlapping groups, and lines that match nothing.
 */
import { describe, expect, it } from "vitest";
import { centsById, ctxOf, line, permutations, priceChecked, rule, toCents } from "./support";

// Seat first: Seat- lines 1600 -> 3000, then the whole quote is 8375 >= 8000, untouched.
// All first: 6975 -> 8000 across every line, then Seat- lines (still under 3000) are topped up again,
// so the quote ends at 9164.88. Both orders price the same way.
const OVERLAP_EXPECTED = {
  "seatFloor > allFloor": { L1: 187500, L2: 112500, L3: 20000, L4: 500000, L5: 10000, L6: 7500 },
  "allFloor > seatFloor": { L1: 187500, L2: 112500, L3: 22939, L4: 573476, L5: 11469, L6: 8604 },
};

const LINES = [
  line("L1", "Seat-Pro-100", 1, 1000, { productId: "101" }),
  line("L2", "Seat-Pro-USER", 20, 30, { productId: "102" }),
  line("L3", "seat-pro-lower", 1, 200, { productId: "103" }),
  line("L4", "SRV-IMPL", 1, 5000, { productId: "201" }),
  line("L5", "", 2, 50, { productId: undefined }),
  { ...line("L6", "x", 1, 75), sku: undefined as unknown as string, productId: 301 as unknown as string },
];

describe("product matching selectors", () => {
  it.each([
    ["all", { all: true }, ["L1", "L2", "L3", "L4", "L5", "L6"]],
    ["productIds (numbers and strings compare as text)", { productIds: [101, "201", "301"] }, ["L1", "L4", "L6"]],
    ["skus (exact and case-sensitive)", { skus: ["Seat-Pro-100", "SEAT-PRO-USER", "SRV-IMPL"] }, ["L1", "L4"]],
    ["skuPrefix (case-sensitive, never a line without a sku)", { skuPrefix: "Seat-Pro" }, ["L1", "L2"]],
  ] as const)("%s", (_label, appliesTo, matched) => {
    const result = priceChecked([rule("r", 1, appliesTo as never, { type: "discount", percent: 50 })], ctxOf("USD", LINES));
    const all = LINES.map((l) => l.lineItemId);
    expect(result.unmatchedLines).toEqual(all.filter((id) => !(matched as readonly string[]).includes(id)));
    for (const l of result.lines) {
      const list = l.listUnitPrice * l.quantity;
      expect(l.computedAmount, String(l.lineItemId)).toBe((matched as readonly string[]).includes(String(l.lineItemId)) ? list / 2 : list);
    }
  });

  it("resolves overlapping price selectors by priority and stacks every overlapping discount, in every order", () => {
    const rules = [
      rule("byProduct", 0, { productIds: ["101", "102"] }, { type: "perUnit", unitPrice: { USD: 10 } }),
      rule("byPrefix", 0, { skuPrefix: "Seat-" }, { type: "flat", flatPrice: { USD: 777 } }),
      rule("bySku", 0, { skus: ["Seat-Pro-USER"] }, { type: "tiered", mode: "volume", tiers: [{ upTo: 10, unitPrice: { USD: 9 } }, { upTo: null, unitPrice: { USD: 8 } }] }),
      rule("pctAll", 0, { all: true }, { type: "discount", percent: 10 }),
      rule("pctSeat", 0, { skuPrefix: "Seat-" }, { type: "discount", percent: 10 }),
    ];
    for (const order of permutations(rules)) {
      const ids = order.map((r) => r.id);
      const prioritized = order.map((r, i) => ({ ...r, priority: i }));
      const result = priceChecked(prioritized, ctxOf("USD", LINES));
      const first = (candidates: string[]) => ids.find((id) => candidates.includes(String(id)))!;
      // L1 matches byProduct and byPrefix; L2 matches all three price rules.
      const l1Base = first(["byProduct", "byPrefix"]) === "byProduct" ? 1000 : 77700;
      const l2Winner = first(["byProduct", "byPrefix", "bySku"]);
      const l2Base = l2Winner === "byProduct" ? 20000 : l2Winner === "byPrefix" ? 77700 : 16000;
      // Both 10% discounts apply to Seat- lines: x 0.81, rounded once.
      const after = (cents: number) => Math.floor(cents * 0.81 + 0.5 + 1e-9);
      expect(centsById(result), ids.join(" > ")).toEqual({
        L1: after(l1Base),
        L2: after(l2Base),
        L3: 18000,
        L4: 450000,
        L5: 9000,
        L6: 6750,
      });
      expect(result.unmatchedLines).toEqual([]);
    }
  });

  it("keeps a line that matches nothing at its list price, out of every rule's trace", () => {
    const rules = [rule("seat", 1, { skuPrefix: "Seat-" }, { type: "flat", flatPrice: { USD: 1 } })];
    const result = priceChecked(rules, ctxOf("USD", LINES));
    expect(result.unmatchedLines).toEqual(["L3", "L4", "L5", "L6"]);
    for (const id of ["L3", "L4", "L5", "L6"]) {
      const l = result.lines.find((x) => x.lineItemId === id)!;
      expect(l.appliedRules).toEqual([]);
      expect(l.discountPercent).toBe(0);
    }
  });

  it("tops up only the lines a total minimum selects, and meets both of two overlapping floors in either order", () => {
    const seatFloor = rule("seatFloor", 0, { skuPrefix: "Seat-" }, { type: "minimum", scope: "total", amount: { USD: 3000 } });
    const allFloor = rule("allFloor", 0, { all: true }, { type: "minimum", scope: "total", amount: { USD: 8000 } });
    const totals: Record<string, Record<string, number>> = {};
    for (const order of permutations([seatFloor, allFloor])) {
      const result = priceChecked(order.map((r, i) => ({ ...r, priority: i })), ctxOf("USD", LINES));
      const c = centsById(result);
      expect(c.L1 + c.L2).toBeGreaterThanOrEqual(300000);
      expect(Object.values(c).reduce((s, x) => s + x, 0)).toBeGreaterThanOrEqual(800000);
      expect(toCents(result.totals.computed)).toBe(Object.values(c).reduce((s, x) => s + x, 0));
      totals[order.map((r) => r.id).join(" > ")] = c;
    }
    // Overlapping groups with different floors are order-sensitive: the later floor
    // re-reads the lines the earlier one topped up.
    expect(totals).toEqual(OVERLAP_EXPECTED);
    // Seat floor alone: L1 1000 + L2 600 = 1600 -> 3000, shortfall 1400 split 1000:600.
    const only = priceChecked([seatFloor], ctxOf("USD", LINES));
    expect(centsById(only)).toEqual({ L1: 187500, L2: 112500, L3: 20000, L4: 500000, L5: 10000, L6: 7500 });
  });

  it("splits a total minimum equally when every selected line is free", () => {
    const rules = [
      rule("free", 1, { skuPrefix: "Seat-Pro" }, { type: "flat", flatPrice: { USD: 0 } }),
      rule("floor", 2, { skuPrefix: "Seat-Pro" }, { type: "minimum", scope: "total", amount: { USD: 100.01 } }),
    ];
    const result = priceChecked(rules, ctxOf("USD", LINES));
    expect(centsById(result)).toMatchObject({ L1: 5000, L2: 5001 });
  });
});
