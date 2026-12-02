/**
 * Tier boundaries: quantities 0, 1, the edge, edge+1 and huge for every tier mode, with
 * block pricing on partial blocks. `upTo` is inclusive (a quantity equal to the bound stays in that
 * tier). Every case is also evaluated twice to prove determinism.
 */
import { describe, expect, it } from "vitest";
import { ctxOf, line, priceChecked, rule, toCents } from "./support";

const UNIT_TIERS = [
  { upTo: 10, unitPrice: { USD: 5 } },
  { upTo: 100, unitPrice: { USD: 4 } },
  { upTo: null, unitPrice: { USD: 3 } },
];
const BLOCK_TIERS = [
  { upTo: 10, flatPrice: { USD: 50 }, blockSize: 5 },
  { upTo: 100, flatPrice: { USD: 180 }, blockSize: 25 },
  { upTo: null, flatPrice: { USD: 1000 }, blockSize: 250 },
];

// [quantity, expected line total in dollars]
const CASES: Record<"graduated" | "volume" | "block", Array<[number, number]>> = {
  graduated: [
    [0, 0],
    [1, 5],
    [10, 50],
    [11, 54],
    [100, 410],
    [101, 413],
    [1_000_000, 3_000_110],
    [1_000_000_000, 3_000_000_110],
  ],
  volume: [
    [0, 0],
    [1, 5],
    [10, 50],
    [11, 44],
    [100, 400],
    [101, 303],
    [1_000_000, 3_000_000],
    [1_000_000_000, 3_000_000_000],
  ],
  block: [
    [0, 0],
    [1, 50],
    [5, 50],
    [6, 100],
    [10, 100],
    [11, 180],
    [26, 360],
    [100, 720],
    [101, 1000],
    [251, 2000],
    [1_000_000, 4_000_000],
  ],
};

describe("tier boundaries", () => {
  for (const mode of ["graduated", "volume", "block"] as const) {
    describe(mode, () => {
      const tiered = rule(mode, 1, { all: true }, { type: "tiered", mode, tiers: mode === "block" ? BLOCK_TIERS : UNIT_TIERS });
      it.each(CASES[mode])("quantity %d prices at %d", (quantity, expected) => {
        const result = priceChecked([tiered], ctxOf("USD", [line("L", "SKU", quantity, 7)]));
        const l = result.lines[0];
        expect(toCents(l.computedAmount)).toBe(Math.round(expected * 100));
        // The evaluator's unit price is amount / quantity, unrounded (priceDeal rounds it; see rounding.test.ts).
        expect(l.computedUnitPrice).toBeCloseTo(quantity > 0 ? expected / quantity : 0, 9);
        expect(result.unmatchedLines).toEqual([]);
      });
    });
  }

  it("rounds a graduated quote once, after summing sub-cent bands", () => {
    const r = rule("g", 1, { all: true }, {
      type: "tiered",
      mode: "graduated",
      tiers: [{ upTo: 3, unitPrice: { USD: 0.0049 } }, { upTo: null, unitPrice: { USD: 0.0026 } }],
    });
    const result = priceChecked([r], ctxOf("USD", [line("L", "METER", 4, 1)]));
    // 3 x 0.49c + 1 x 0.26c = 1.73c -> 2c. Rounding each band first would give 1c + 0c = 1c.
    expect(toCents(result.lines[0].computedAmount)).toBe(2);
    const big = priceChecked([r], ctxOf("USD", [line("L", "METER", 100_003, 1)]));
    // 3 x 0.49 + 100000 x 0.26 = 26001.47c -> 26001c.
    expect(toCents(big.lines[0].computedAmount)).toBe(26001);
  });

  it("prices a fractional quantity on the bracket that contains it", () => {
    const vol = rule("v", 1, { all: true }, { type: "tiered", mode: "volume", tiers: UNIT_TIERS });
    const blk = rule("b", 1, { all: true }, { type: "tiered", mode: "block", tiers: BLOCK_TIERS });
    for (const [r, qty, expected] of [
      [vol, 10.5, 42],
      [blk, 10.5, 180],
      [blk, 5.01, 100],
    ] as const) {
      const result = priceChecked([r], ctxOf("USD", [line("L", "SKU", qty, 7)]));
      expect(result.lines[0].computedAmount).toBe(expected);
    }
  });

  it("treats a missing quantity as 1 and a non-numeric quantity as 0", () => {
    const vol = rule("v", 1, { all: true }, { type: "tiered", mode: "volume", tiers: UNIT_TIERS });
    const missing = { ...line("L", "SKU", 1, 7), quantity: undefined as unknown as number };
    const junk = { ...line("M", "SKU", 1, 7), quantity: "lots" as unknown as number };
    const result = priceChecked([vol], ctxOf("USD", [missing, junk]));
    expect(result.lines.map((l) => [l.quantity, l.computedAmount])).toEqual([
      [1, 5],
      [0, 0],
    ]);
  });
});
