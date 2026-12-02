import { describe, it, expect } from "vitest";
import { buildOwnerFilter, calculateGoalPercentage } from "./progress";

describe("buildOwnerFilter", () => {
  it("returns an empty clause when ownerId is null (org-wide)", () => {
    const result = buildOwnerFilter(null, 4);
    expect(result.clause).toBe("");
    expect(result.params).toEqual([]);
  });

  it("returns an empty clause when ownerId is undefined", () => {
    const result = buildOwnerFilter(undefined, 4);
    expect(result.clause).toBe("");
    expect(result.params).toEqual([]);
  });

  it("returns a parameterized owner clause when ownerId is set", () => {
    const result = buildOwnerFilter("12345", 4);
    expect(result.clause).toBe(" AND properties->>'hubspot_owner_id' = $4");
    expect(result.params).toEqual(["12345"]);
  });

  it("uses the provided param index so it composes with existing params", () => {
    const result = buildOwnerFilter("12345", 7);
    expect(result.clause).toContain("$7");
  });
});

describe("calculateGoalPercentage", () => {
  it("computes percentage of target reached", () => {
    expect(calculateGoalPercentage(50, 200)).toBe(25);
  });

  it("returns 0 when target is 0", () => {
    expect(calculateGoalPercentage(50, 0)).toBe(0);
  });

  it("returns 0 when target is negative", () => {
    expect(calculateGoalPercentage(50, -10)).toBe(0);
  });

  it("rounds to the nearest integer", () => {
    expect(calculateGoalPercentage(1, 3)).toBe(33);
  });

  it("can exceed 100 when current exceeds target", () => {
    expect(calculateGoalPercentage(150, 100)).toBe(150);
  });
});
