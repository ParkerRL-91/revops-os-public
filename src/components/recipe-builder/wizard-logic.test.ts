import { describe, it, expect } from "vitest";
import {
  apiErrorMessages,
  columnsDroppedByAggregation,
  defaultFieldAlias,
  operatorsForType,
  resetValueForControl,
  validateFilterValue,
  valueControlFor,
} from "./wizard-logic";

describe("valueControlFor", () => {
  it("maps property type and operator to the input the analyst sees", () => {
    expect(valueControlFor("date", "gt")).toBe("date");
    expect(valueControlFor("date", "between")).toBe("date-range");
    expect(valueControlFor("date", "in_last_days")).toBe("days");
    expect(valueControlFor("date", "this_year")).toBe("none");
    expect(valueControlFor("enumeration", "eq")).toBe("enum");
    expect(valueControlFor("enumeration", "in")).toBe("enum-multi");
    expect(valueControlFor("number", "gte")).toBe("number");
    expect(valueControlFor("number", "between")).toBe("number-range");
    expect(valueControlFor("boolean", "eq")).toBe("boolean");
    expect(valueControlFor("string", "contains")).toBe("text");
    expect(valueControlFor("string", "in")).toBe("list-text");
    expect(valueControlFor(undefined, "is_null")).toBe("none");
  });

  it("offers only operators that fit the type", () => {
    expect(operatorsForType("boolean").map((o) => o.value)).toEqual(["eq", "is_null", "is_not_null"]);
    expect(operatorsForType("number").map((o) => o.value)).not.toContain("contains");
    expect(operatorsForType("date").map((o) => o.value)).toContain("in_last_days");
    expect(operatorsForType("unknown-type")).toBe(operatorsForType("string"));
  });
});

describe("validateFilterValue", () => {
  it("rejects values the engine would reject", () => {
    expect(validateFilterValue("number", "abc")).not.toBeNull();
    expect(validateFilterValue("number", "12.5")).toBeNull();
    expect(validateFilterValue("number-range", "1,x")).not.toBeNull();
    expect(validateFilterValue("number-range", "1,5")).toBeNull();
    expect(validateFilterValue("date", "2026-02-30")).not.toBeNull();
    expect(validateFilterValue("date", "2026-02-28")).toBeNull();
    expect(validateFilterValue("date-range", "2026-01-01,")).not.toBeNull();
    expect(validateFilterValue("days", "0")).not.toBeNull();
    expect(validateFilterValue("days", "30")).toBeNull();
    expect(validateFilterValue("enum", "")).not.toBeNull();
    expect(validateFilterValue("enum-multi", " , ")).not.toBeNull();
    expect(validateFilterValue("none", "")).toBeNull();
  });

  it("drops a value that no longer fits when the field or operator changes", () => {
    expect(resetValueForControl("date", "closedwon")).toBe("");
    expect(resetValueForControl("number", "42")).toBe("42");
    expect(resetValueForControl("none", "42")).toBe("");
  });
});

describe("defaultFieldAlias", () => {
  const base = { baseObject: "deals", taken: [] as string[] };

  it("uses the HubSpot label for base-object properties", () => {
    expect(defaultFieldAlias({ ...base, object: "deals", property: "closedate", label: "Close Date" })).toBe("Close Date");
  });

  it("prefixes joined-object labels with the object so they never collide with base columns", () => {
    expect(defaultFieldAlias({ ...base, object: "companies", property: "name", label: "Name" })).toBe("companies Name");
  });

  it("falls back to the property name when the schema has no label", () => {
    expect(defaultFieldAlias({ ...base, object: "deals", property: "amount", label: "" })).toBe("amount");
    expect(defaultFieldAlias({ ...base, object: "deals", property: "amount" })).toBe("amount");
  });

  it("strips characters the engine rejects in aliases", () => {
    expect(defaultFieldAlias({ ...base, object: "deals", property: "p", label: "Won/Lost: \"ARR\" & Plan?" })).toBe("Won/Lost ARR and Plan");
    expect(defaultFieldAlias({ ...base, object: "deals", property: "p", label: "???" })).toBe("p");
  });

  it("never reuses an alias already in use, including one the user typed", () => {
    expect(
      defaultFieldAlias({ ...base, object: "deals", property: "amount", label: "Amount", taken: ["amount"] })
    ).toBe("Amount 2");
    expect(
      defaultFieldAlias({ ...base, object: "deals", property: "amount", label: "Amount", taken: ["Amount", "Amount 2"] })
    ).toBe("Amount 3");
  });
});

describe("columnsDroppedByAggregation", () => {
  const fields = [
    { object: "deals", property: "dealname", alias: "Deal Name", sqlFunction: null },
    { object: "deals", property: "dealstage", alias: "Deal Stage", sqlFunction: null },
  ];

  it("lists selected columns that are not grouped", () => {
    expect(columnsDroppedByAggregation(fields, ["deals.dealstage"]).map((f) => f.property)).toEqual(["dealname"]);
  });

  it("lists everything when nothing is grouped, and nothing when all are", () => {
    expect(columnsDroppedByAggregation(fields, [])).toHaveLength(2);
    expect(columnsDroppedByAggregation(fields, ["deals.dealname", "deals.dealstage"])).toHaveLength(0);
  });
});

describe("apiErrorMessages", () => {
  it("returns the headline and every listed error", () => {
    expect(apiErrorMessages({ error: "Invalid recipe config", errors: ["a", "b"] }, "x")).toEqual([
      "Invalid recipe config",
      "a",
      "b",
    ]);
  });

  it("falls back when the body carries nothing usable", () => {
    expect(apiErrorMessages({}, "Failed to save recipe")).toEqual(["Failed to save recipe"]);
    expect(apiErrorMessages(null, "Failed")).toEqual(["Failed"]);
  });
});

describe("number and list values", () => {
  it("accepts exponent form and still rejects malformed numbers", () => {
    for (const ok of ["1e5", "-2.5E-3", "+4e+2", ".5e1", "3.e2"]) expect(validateFilterValue("number", ok)).toBeNull();
    for (const bad of ["e5", "1e", "1e+", "1e5.5", "--1", "1,5", "abc", ""]) expect(validateFilterValue("number", bad)).not.toBeNull();
    expect(validateFilterValue("number-range", "1e3,2.5E-1")).toBeNull();
  });

  it("keeps an array value intact for multi-select controls", () => {
    expect(resetValueForControl("enum-multi", ["A,B", "C"])).toEqual(["A,B", "C"]);
    expect(resetValueForControl("enum-multi", [])).toBe("");
    expect(validateFilterValue("enum-multi", ["A,B"])).toBeNull();
    expect(validateFilterValue("enum-multi", [])).not.toBeNull();
  });
});
