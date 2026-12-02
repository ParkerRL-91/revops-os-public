import { describe, it, expect } from "vitest";
import { humanizeEnumValue } from "./humanize";

describe("humanizeEnumValue", () => {
  it("humanizes multi-word CONSTANT_CASE enums", () => {
    expect(humanizeEnumValue("COMPUTER_SOFTWARE")).toBe("Computer Software");
    expect(humanizeEnumValue("INFORMATION_TECHNOLOGY_AND_SERVICES")).toBe(
      "Information Technology And Services",
    );
  });

  it("humanizes a single all-caps word", () => {
    expect(humanizeEnumValue("SOFTWARE")).toBe("Software");
    expect(humanizeEnumValue("BIOTECHNOLOGY")).toBe("Biotechnology");
  });

  it("handles digits inside a CONSTANT_CASE value", () => {
    expect(humanizeEnumValue("TIER_1_ACCOUNT")).toBe("Tier 1 Account");
  });

  it("leaves already-readable / mixed-case strings untouched", () => {
    expect(humanizeEnumValue("Computer Software")).toBe("Computer Software");
    expect(humanizeEnumValue("Acme Corp")).toBe("Acme Corp");
    expect(humanizeEnumValue("closed won")).toBe("closed won");
  });

  it("leaves numbers, dates, and ids untouched", () => {
    expect(humanizeEnumValue("1000001")).toBe("1000001");
    expect(humanizeEnumValue("1234567.89")).toBe("1234567.89");
    expect(humanizeEnumValue("2026-07-03")).toBe("2026-07-03");
  });

  it("does not mangle a single short token", () => {
    expect(humanizeEnumValue("US")).toBe("Us");
    expect(humanizeEnumValue("A")).toBe("A");
  });

  it("coerces non-strings to a string without throwing", () => {
    expect(humanizeEnumValue(null)).toBe("");
    expect(humanizeEnumValue(undefined)).toBe("");
    expect(humanizeEnumValue(42)).toBe("42");
  });
});
