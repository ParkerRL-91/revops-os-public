import { describe, expect, it } from "vitest";
import { isValidDealId } from "./deal-id";

describe("isValidDealId", () => {
  it("accepts HubSpot numeric ids up to 20 characters", () => {
    expect(isValidDealId("8001")).toBe(true);
    expect(isValidDealId("12345678901234567890")).toBe(true);
  });

  it("rejects ids that could steer a HubSpot path or query", () => {
    for (const bad of ["", "123/../../x", "12 3", "1;2", "8001?archived=true", "8001#x", "8001%2F..", "..", "a.b", "123456789012345678901"]) {
      expect(isValidDealId(bad), bad).toBe(false);
    }
  });

  it("rejects non-strings", () => {
    for (const bad of [undefined, null, 8001, {}, ["8001"]]) expect(isValidDealId(bad)).toBe(false);
  });
});
