import { describe, it, expect } from "vitest";
import {
  classifyDeal,
  classifyDealEffective,
  getEffectiveSegmentRules,
  getEffectiveObjectType,
  type SegmentDefinition,
} from "./segments";

const acvSegments: SegmentDefinition[] = [
  { id: "1", name: "SMB", type: "segment", field: "amount", operator: "lt", value: "20000", displayOrder: 0, color: "#22c55e" },
  { id: "2", name: "Mid-Market", type: "segment", field: "amount", operator: "between", value: "20000:100000", displayOrder: 1, color: "#3b82f6" },
  { id: "3", name: "Enterprise", type: "segment", field: "amount", operator: "gte", value: "100000", displayOrder: 2, color: "#8b5cf6" },
];

const territorySegments: SegmentDefinition[] = [
  { id: "4", name: "Americas", type: "territory", field: "territory", operator: "eq", value: "Americas", displayOrder: 0, color: "#22c55e" },
  { id: "5", name: "EMEA", type: "territory", field: "territory", operator: "eq", value: "EMEA", displayOrder: 1, color: "#3b82f6" },
  { id: "6", name: "APAC", type: "territory", field: "territory", operator: "eq", value: "APAC", displayOrder: 2, color: "#f59e0b" },
];

describe("classifyDeal", () => {
  describe("ACV-based segments", () => {
    it("classifies small deal as SMB", () => {
      expect(classifyDeal({ amount: "5000" }, acvSegments)).toBe("SMB");
    });

    it("classifies deal at $0 as SMB", () => {
      expect(classifyDeal({ amount: 0 }, acvSegments)).toBe("SMB");
    });

    it("classifies deal at $19,999 as SMB", () => {
      expect(classifyDeal({ amount: "19999" }, acvSegments)).toBe("SMB");
    });

    it("classifies deal at $20,000 as Mid-Market", () => {
      expect(classifyDeal({ amount: "20000" }, acvSegments)).toBe("Mid-Market");
    });

    it("classifies deal at $50,000 as Mid-Market", () => {
      expect(classifyDeal({ amount: 50000 }, acvSegments)).toBe("Mid-Market");
    });

    it("classifies deal at $99,999 as Mid-Market", () => {
      expect(classifyDeal({ amount: "99999" }, acvSegments)).toBe("Mid-Market");
    });

    it("classifies deal at $100,000 as Enterprise", () => {
      expect(classifyDeal({ amount: "100000" }, acvSegments)).toBe("Enterprise");
    });

    it("classifies deal at $500,000 as Enterprise", () => {
      expect(classifyDeal({ amount: 500000 }, acvSegments)).toBe("Enterprise");
    });

    it("returns null when field is missing", () => {
      expect(classifyDeal({}, acvSegments)).toBeNull();
    });

    it("returns null when field is empty string", () => {
      expect(classifyDeal({ amount: "" }, acvSegments)).toBeNull();
    });

    it("returns null when field is null", () => {
      expect(classifyDeal({ amount: null }, acvSegments)).toBeNull();
    });
  });

  describe("Territory-based segments (eq operator)", () => {
    it("matches Americas territory", () => {
      expect(classifyDeal({ territory: "Americas" }, territorySegments)).toBe("Americas");
    });

    it("matches case-insensitively", () => {
      expect(classifyDeal({ territory: "emea" }, territorySegments)).toBe("EMEA");
    });

    it("matches APAC", () => {
      expect(classifyDeal({ territory: "APAC" }, territorySegments)).toBe("APAC");
    });

    it("returns null for unknown territory", () => {
      expect(classifyDeal({ territory: "Antarctica" }, territorySegments)).toBeNull();
    });
  });

  describe("priority (displayOrder)", () => {
    it("returns first matching segment when definitions overlap", () => {
      // Both "lt 50000" and "between 0:100000" would match $30K
      const overlapping: SegmentDefinition[] = [
        { id: "a", name: "Small", type: "segment", field: "amount", operator: "lt", value: "50000", displayOrder: 0, color: "#aaa" },
        { id: "b", name: "AllBelow100K", type: "segment", field: "amount", operator: "between", value: "0:100000", displayOrder: 1, color: "#bbb" },
      ];
      expect(classifyDeal({ amount: "30000" }, overlapping)).toBe("Small");
    });
  });

  describe("edge cases", () => {
    it("handles non-numeric value for numeric operator gracefully", () => {
      expect(classifyDeal({ amount: "not-a-number" }, acvSegments)).toBeNull();
    });

    it("handles empty segment definitions", () => {
      expect(classifyDeal({ amount: "50000" }, [])).toBeNull();
    });

    it("between with malformed value returns null", () => {
      const bad: SegmentDefinition[] = [
        { id: "x", name: "Bad", type: "segment", field: "amount", operator: "between", value: "oops", displayOrder: 0, color: "#000" },
      ];
      expect(classifyDeal({ amount: "50000" }, bad)).toBeNull();
    });
  });
});

// ─── guard tests ──────────────────────────────

describe("classifyDealEffective — backward-compat guard", () => {
  it("classifies identically to classifyDeal for ACV segments with rules absent", () => {
    const fixtures = [
      { amount: "5000" },
      { amount: 0 },
      { amount: "19999" },
      { amount: "20000" },
      { amount: 50000 },
      { amount: "99999" },
      { amount: "100000" },
      { amount: 500000 },
      {},
      { amount: "" },
      { amount: null },
    ];
    for (const props of fixtures) {
      expect(classifyDealEffective(props, acvSegments)).toBe(classifyDeal(props, acvSegments));
    }
  });

  it("classifies identically to classifyDeal for territory segments with rules absent", () => {
    const fixtures = [
      { territory: "Americas" },
      { territory: "emea" },
      { territory: "APAC" },
      { territory: "Antarctica" },
    ];
    for (const props of fixtures) {
      expect(classifyDealEffective(props, territorySegments)).toBe(classifyDeal(props, territorySegments));
    }
  });

  it("getEffectiveObjectType defaults to deals when objectType is undefined/null", () => {
    expect(getEffectiveObjectType({})).toBe("deals");
    expect(getEffectiveObjectType({ objectType: null })).toBe("deals");
    expect(getEffectiveObjectType({ objectType: "companies" })).toBe("companies");
  });
});

describe("classifyDealEffective — compound rules dimension", () => {
  it("classifies via an explicit FilterGroup over a non-amount field", () => {
    const defs: SegmentDefinition[] = [
      {
        id: "1",
        name: "Enterprise SaaS",
        type: "product_line",
        field: "unused",
        operator: "eq",
        value: "unused",
        displayOrder: 0,
        color: "#000",
        objectType: "companies",
        rules: {
          match: "all",
          rules: [
            { field: "industry", operator: "eq", value: "Software" },
            { field: "employees", operator: "gte", value: 500 },
          ],
        },
      },
    ];
    expect(classifyDealEffective({ industry: "Software", employees: "1000" }, defs)).toBe("Enterprise SaaS");
    expect(classifyDealEffective({ industry: "Software", employees: "10" }, defs)).toBeNull();
    expect(classifyDealEffective({ industry: "Retail", employees: "1000" }, defs)).toBeNull();
  });

  it("supports OR match across compound rules", () => {
    const defs: SegmentDefinition[] = [
      {
        id: "1",
        name: "West or East Coast",
        type: "territory_v2",
        field: "unused",
        operator: "eq",
        value: "unused",
        displayOrder: 0,
        color: "#000",
        rules: {
          match: "any",
          rules: [
            { field: "state", operator: "eq", value: "CA" },
            { field: "state", operator: "eq", value: "NY" },
          ],
        },
      },
    ];
    expect(classifyDealEffective({ state: "CA" }, defs)).toBe("West or East Coast");
    expect(classifyDealEffective({ state: "NY" }, defs)).toBe("West or East Coast");
    expect(classifyDealEffective({ state: "TX" }, defs)).toBeNull();
  });

  it("mixes legacy (rules absent) and compound (rules present) definitions, priority by order", () => {
    const defs: SegmentDefinition[] = [
      { id: "1", name: "SMB", type: "segment", field: "amount", operator: "lt", value: "20000", displayOrder: 0, color: "#22c55e" },
      {
        id: "2",
        name: "Named Account",
        type: "segment",
        field: "unused",
        operator: "eq",
        value: "unused",
        displayOrder: 1,
        color: "#3b82f6",
        rules: { match: "all", rules: [{ field: "is_named_account", operator: "eq", value: "true" }] },
      },
    ];
    expect(classifyDealEffective({ amount: "5000" }, defs)).toBe("SMB");
    expect(classifyDealEffective({ amount: "500000", is_named_account: "true" }, defs)).toBe("Named Account");
    expect(classifyDealEffective({ amount: "500000" }, defs)).toBeNull();
  });
});

describe("getEffectiveSegmentRules — validation/degrade-safety guard", () => {
  it("returns the explicit rules verbatim when present", () => {
    const rules = { match: "any" as const, rules: [{ field: "x", operator: "eq" as const, value: "1" }] };
    expect(getEffectiveSegmentRules({ id: "1", name: "n", type: "segment", field: "f", operator: "eq", value: "v", displayOrder: 0, color: "#000", rules })).toEqual(rules);
  });

  it("synthesizes a single-leaf group for eq/gte/lt", () => {
    const eqDef: SegmentDefinition = { id: "1", name: "n", type: "segment", field: "territory", operator: "eq", value: "Americas", displayOrder: 0, color: "#000" };
    expect(getEffectiveSegmentRules(eqDef)).toEqual({ match: "all", rules: [{ field: "territory", operator: "eq", value: "Americas" }] });
  });

  it("synthesizes a two-leaf AND group for the legacy between operator", () => {
    const betweenDef: SegmentDefinition = { id: "1", name: "n", type: "segment", field: "amount", operator: "between", value: "20000:100000", displayOrder: 0, color: "#000" };
    expect(getEffectiveSegmentRules(betweenDef)).toEqual({
      match: "all",
      rules: [
        { field: "amount", operator: "gte", value: "20000" },
        { field: "amount", operator: "lt", value: "100000" },
      ],
    });
  });

  it("never throws on a malformed between value", () => {
    const bad: SegmentDefinition = { id: "1", name: "n", type: "segment", field: "amount", operator: "between", value: "garbage", displayOrder: 0, color: "#000" };
    expect(() => getEffectiveSegmentRules(bad)).not.toThrow();
  });
});
