import { describe, it, expect } from "vitest";
import { USER_TYPES, isUserType, parseUserType, resolveNewUserType } from "./user-types";

describe("user types", () => {
  it("lists the five built-in types", () => {
    expect([...USER_TYPES]).toEqual(["rep", "sales_manager", "revops", "finance", "executive"]);
  });

  it("accepts every built-in type and rejects anything else", () => {
    for (const t of USER_TYPES) expect(isUserType(t)).toBe(true);
    for (const bad of ["admin", "Finance", "", " rep", null, undefined, 3, {}]) {
      expect(isUserType(bad)).toBe(false);
      expect(parseUserType(bad)).toBeNull();
    }
  });

  it("falls back to revops when the org default is missing or unknown", () => {
    expect(resolveNewUserType("finance")).toBe("finance");
    expect(resolveNewUserType(undefined)).toBe("revops");
    expect(resolveNewUserType("bogus")).toBe("revops");
  });
});
