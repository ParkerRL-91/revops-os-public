import { describe, expect, it } from "vitest";
import { regionHintFromDealName } from "./deal-name-region";

describe("regionHintFromDealName", () => {
  it("takes the code closest to the descriptive name from a multi-code prefix", () => {
    expect(regionHintFromDealName("EMEA - DE - Acme Renewal")).toBe("DE");
  });

  it("takes a single leading code", () => {
    expect(regionHintFromDealName("NA - Acme")).toBe("NA");
  });

  it("stops at the first segment that is not a short uppercase code", () => {
    expect(regionHintFromDealName("EMEA - Acme - DE")).toBe("EMEA");
  });

  it("returns null when the deal name has no code prefix", () => {
    expect(regionHintFromDealName("Acme Corp — Support")).toBeNull();
    expect(regionHintFromDealName("Acme - Expansion")).toBeNull();
    expect(regionHintFromDealName("")).toBeNull();
  });

  it("never treats the descriptive name itself as a code", () => {
    expect(regionHintFromDealName("ACME")).toBeNull();
  });
});
