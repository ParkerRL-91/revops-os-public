import { describe, expect, it } from "vitest";
import { QUOTING_PAGE_KEYS, visibleQuotingPages } from "./nav";

const keys = (state: Parameters<typeof visibleQuotingPages>[0]) => visibleQuotingPages(state).map((p) => p.key);

describe("visibleQuotingPages", () => {
  it("hides the whole group while the module is off or still loading", () => {
    expect(keys({ status: "off" })).toEqual([]);
    expect(keys({ status: "loading" })).toEqual([]);
  });

  it("lists every page but pricing and the price book when only the module is on", () => {
    const shown = keys({ status: "on", pricingEnabled: false });
    expect(shown).toEqual(QUOTING_PAGE_KEYS.filter((k) => k !== "quoting-pricing" && k !== "quoting-products"));
  });

  it("adds the pricing page when the pricing sub-capability is on", () => {
    expect(keys({ status: "on", pricingEnabled: true })).toEqual([...QUOTING_PAGE_KEYS]);
  });

  it("keeps the group visible when the capability check failed, so the error shows instead of a missing menu", () => {
    expect(keys({ status: "error" })).toContain("quoting");
  });

  it("keeps the pricing page listed when the capability check failed, so it is not silently dropped", () => {
    expect(keys({ status: "error" })).toEqual([...QUOTING_PAGE_KEYS]);
  });

  it("prefixes every hash key with quoting so no existing settings deep link is shadowed", () => {
    expect(QUOTING_PAGE_KEYS.every((k) => k === "quoting" || k.startsWith("quoting-"))).toBe(true);
  });
});
