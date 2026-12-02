import { describe, it, expect } from "vitest";
import {
  operatorToSql,
  getOperatorsForType,
  OPERATORS_BY_TYPE,
  DEAL_FIELD_DEFINITIONS,
} from "./operators";

describe("operatorToSql", () => {
  // ── String equality ────────────────────────────────────────────────
  describe("eq", () => {
    it("generates equality clause with parameterized value", () => {
      const r = operatorToSql("dealstage", "eq", "closedwon", 1);
      expect(r.clause).toBe("properties->>'dealstage' = $1");
      expect(r.params).toEqual(["closedwon"]);
      expect(r.nextParamIndex).toBe(2);
    });

    it("stringifies non-string values", () => {
      const r = operatorToSql("amount", "eq", "500", 3);
      expect(r.clause).toBe("properties->>'amount' = $3");
      expect(r.params).toEqual(["500"]);
      expect(r.nextParamIndex).toBe(4);
    });
  });

  describe("neq", () => {
    it("generates NOT-equal with NULL fallback", () => {
      const r = operatorToSql("hs_is_closed", "neq", "true", 1);
      expect(r.clause).toBe(
        "(properties->>'hs_is_closed' != $1 OR properties->>'hs_is_closed' IS NULL)",
      );
      expect(r.params).toEqual(["true"]);
      expect(r.nextParamIndex).toBe(2);
    });
  });

  // ── Boolean eq ─────────────────────────────────────────────────────
  describe("boolean eq", () => {
    it("works for hs_is_closed = true", () => {
      const r = operatorToSql("hs_is_closed", "eq", "true", 1);
      expect(r.clause).toBe("properties->>'hs_is_closed' = $1");
      expect(r.params).toEqual(["true"]);
    });

    it("works for hs_is_closed_won = false", () => {
      const r = operatorToSql("hs_is_closed_won", "eq", "false", 2);
      expect(r.clause).toBe("properties->>'hs_is_closed_won' = $2");
      expect(r.params).toEqual(["false"]);
    });
  });

  // ── String pattern operators ───────────────────────────────────────
  describe("contains", () => {
    it("generates ILIKE with % wrappers", () => {
      const r = operatorToSql("dealname", "contains", "enterprise", 1);
      expect(r.clause).toBe("properties->>'dealname' ILIKE $1");
      expect(r.params).toEqual(["%enterprise%"]);
    });
  });

  describe("not_contains", () => {
    it("generates NOT ILIKE with NULL fallback", () => {
      const r = operatorToSql("dealname", "not_contains", "test", 1);
      expect(r.clause).toBe(
        "(properties->>'dealname' NOT ILIKE $1 OR properties->>'dealname' IS NULL)",
      );
      expect(r.params).toEqual(["%test%"]);
    });
  });

  describe("starts_with", () => {
    it("generates ILIKE with trailing %", () => {
      const r = operatorToSql("dealname", "starts_with", "Acme", 1);
      expect(r.clause).toBe("properties->>'dealname' ILIKE $1");
      expect(r.params).toEqual(["Acme%"]);
    });
  });

  // ── Numeric comparisons ────────────────────────────────────────────
  describe("gt", () => {
    it("casts to numeric for greater-than", () => {
      const r = operatorToSql("amount", "gt", "10000", 1);
      expect(r.clause).toBe(
        "NULLIF(properties->>'amount', '')::numeric > $1::numeric",
      );
      expect(r.params).toEqual(["10000"]);
    });
  });

  describe("gte", () => {
    it("casts to numeric for greater-or-equal", () => {
      const r = operatorToSql("amount", "gte", "5000", 2);
      expect(r.clause).toBe(
        "NULLIF(properties->>'amount', '')::numeric >= $2::numeric",
      );
      expect(r.params).toEqual(["5000"]);
    });
  });

  describe("lt", () => {
    it("casts to numeric for less-than", () => {
      const r = operatorToSql("amount", "lt", "100", 1);
      expect(r.clause).toBe(
        "NULLIF(properties->>'amount', '')::numeric < $1::numeric",
      );
      expect(r.params).toEqual(["100"]);
    });
  });

  describe("lte", () => {
    it("casts to numeric for less-or-equal", () => {
      const r = operatorToSql("amount", "lte", "200", 1);
      expect(r.clause).toBe(
        "NULLIF(properties->>'amount', '')::numeric <= $1::numeric",
      );
      expect(r.params).toEqual(["200"]);
    });
  });

  // ── IN / NOT IN ────────────────────────────────────────────────────
  describe("in", () => {
    it("generates IN clause with multiple placeholders from array", () => {
      const r = operatorToSql("dealstage", "in", ["stage1", "stage2", "stage3"], 1);
      expect(r.clause).toBe("properties->>'dealstage' IN ($1,$2,$3)");
      expect(r.params).toEqual(["stage1", "stage2", "stage3"]);
      expect(r.nextParamIndex).toBe(4);
    });

    it("handles comma-separated string", () => {
      const r = operatorToSql("pipeline", "in", "default, enterprise", 5);
      expect(r.clause).toBe("properties->>'pipeline' IN ($5,$6)");
      expect(r.params).toEqual(["default", "enterprise"]);
      expect(r.nextParamIndex).toBe(7);
    });
  });

  describe("not_in", () => {
    it("generates NOT IN with NULL fallback from array", () => {
      const r = operatorToSql("dealstage", "not_in", ["lost", "abandoned"], 1);
      expect(r.clause).toBe(
        "(properties->>'dealstage' NOT IN ($1,$2) OR properties->>'dealstage' IS NULL)",
      );
      expect(r.params).toEqual(["lost", "abandoned"]);
      expect(r.nextParamIndex).toBe(3);
    });
  });

  // ── NULL checks ────────────────────────────────────────────────────
  describe("is_null", () => {
    it("generates IS NULL OR empty-string check with no params", () => {
      const r = operatorToSql("hubspot_owner_id", "is_null", "", 1);
      expect(r.clause).toBe(
        "(properties->>'hubspot_owner_id' IS NULL OR properties->>'hubspot_owner_id' = '')",
      );
      expect(r.params).toEqual([]);
      expect(r.nextParamIndex).toBe(1);
    });
  });

  describe("is_not_null", () => {
    it("generates IS NOT NULL AND not-empty check with no params", () => {
      const r = operatorToSql("email", "is_not_null", "", 1);
      expect(r.clause).toBe(
        "(properties->>'email' IS NOT NULL AND properties->>'email' != '')",
      );
      expect(r.params).toEqual([]);
      expect(r.nextParamIndex).toBe(1);
    });
  });

  // ── Date operators ─────────────────────────────────────────────────
  describe("date_gte", () => {
    it("casts to timestamptz for date comparison", () => {
      const r = operatorToSql("closedate", "date_gte", "2026-01-01", 1);
      expect(r.clause).toBe(
        "NULLIF(properties->>'closedate', '')::timestamptz >= $1::timestamptz",
      );
      expect(r.params).toEqual(["2026-01-01"]);
      expect(r.nextParamIndex).toBe(2);
    });
  });

  describe("date_lte", () => {
    it("casts to timestamptz for date comparison", () => {
      const r = operatorToSql("closedate", "date_lte", "2026-12-31", 2);
      expect(r.clause).toBe(
        "NULLIF(properties->>'closedate', '')::timestamptz <= $2::timestamptz",
      );
      expect(r.params).toEqual(["2026-12-31"]);
      expect(r.nextParamIndex).toBe(3);
    });
  });

  // ── Field name sanitization ────────────────────────────────────────
  describe("field sanitization", () => {
    it("strips non-alphanumeric/underscore chars from field names", () => {
      const r = operatorToSql("deal'; DROP TABLE --", "eq", "test", 1);
      expect(r.clause).toBe("properties->>'dealDROPTABLE' = $1");
      expect(r.params).toEqual(["test"]);
    });

    it("preserves underscores in field names", () => {
      const r = operatorToSql("hs_deal_stage_probability", "eq", "0.5", 1);
      expect(r.clause).toBe("properties->>'hs_deal_stage_probability' = $1");
    });
  });

  // ── Default/unknown operator ───────────────────────────────────────
  describe("unknown operator", () => {
    it("falls back to equality", () => {
      const r = operatorToSql("amount", "some_unknown_op", "42", 1);
      expect(r.clause).toBe("properties->>'amount' = $1");
      expect(r.params).toEqual(["42"]);
    });
  });

  // ── Param index chaining ───────────────────────────────────────────
  describe("param index chaining", () => {
    it("allows chaining multiple filters with correct param indices", () => {
      const r1 = operatorToSql("closedate", "date_gte", "2026-01-01", 1);
      const r2 = operatorToSql("closedate", "date_lte", "2026-12-31", r1.nextParamIndex);
      const r3 = operatorToSql("hs_is_closed", "neq", "true", r2.nextParamIndex);

      expect(r1.nextParamIndex).toBe(2);
      expect(r2.nextParamIndex).toBe(3);
      expect(r3.nextParamIndex).toBe(4);

      // Combined clause would use $1, $2, $3 — no collisions
      expect(r1.clause).toContain("$1");
      expect(r2.clause).toContain("$2");
      expect(r3.clause).toContain("$3");
    });
  });
});

// ── getOperatorsForType ──────────────────────────────────────────────
describe("getOperatorsForType", () => {
  it("returns correct operators for each known type", () => {
    expect(getOperatorsForType("string")).toBe(OPERATORS_BY_TYPE.string);
    expect(getOperatorsForType("number")).toBe(OPERATORS_BY_TYPE.number);
    expect(getOperatorsForType("date")).toBe(OPERATORS_BY_TYPE.date);
    expect(getOperatorsForType("enumeration")).toBe(OPERATORS_BY_TYPE.enumeration);
    expect(getOperatorsForType("boolean")).toBe(OPERATORS_BY_TYPE.boolean);
  });

  it("defaults to string operators for unknown types", () => {
    expect(getOperatorsForType("foobar")).toBe(OPERATORS_BY_TYPE.string);
  });
});

// ── DEAL_FIELD_DEFINITIONS completeness ──────────────────────────────
describe("DEAL_FIELD_DEFINITIONS", () => {
  it("has definitions for critical pipeline fields", () => {
    const names = DEAL_FIELD_DEFINITIONS.map((d) => d.name);
    expect(names).toContain("amount");
    expect(names).toContain("closedate");
    expect(names).toContain("dealstage");
    expect(names).toContain("pipeline");
    expect(names).toContain("hubspot_owner_id");
    expect(names).toContain("hs_is_closed");
    expect(names).toContain("hs_is_closed_won");
    expect(names).toContain("hs_deal_stage_probability");
  });

  it("each definition has valid type", () => {
    const validTypes = ["string", "number", "date", "enumeration", "boolean"];
    for (const field of DEAL_FIELD_DEFINITIONS) {
      expect(validTypes).toContain(field.type);
    }
  });
});
