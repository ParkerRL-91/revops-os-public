import { describe, expect, it } from "vitest";
import { resolveRunSize, searchCreditCeiling } from "./driver";

describe("searchCreditCeiling", () => {
  it("is one credit for any run of up to 100 accounts", () => {
    expect([1, 25, 100].map(searchCreditCeiling)).toEqual([1, 1, 1]);
  });

  it("adds a credit for each further page of 100", () => {
    expect([101, 200, 250].map(searchCreditCeiling)).toEqual([2, 2, 3]);
  });
});

describe("resolveRunSize", () => {
  it("defaults to 25 and never exceeds the play's own limit", () => {
    expect(resolveRunSize(undefined, 200)).toBe(25);
    expect(resolveRunSize(500, 200)).toBe(200);
    expect(resolveRunSize(0, 200)).toBe(1);
  });
});
