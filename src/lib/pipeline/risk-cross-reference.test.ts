import { describe, it, expect } from "vitest";
import { otherPanelsFlagging, crossFlagLabel, type RiskPanelFlaggedIds } from "./risk-cross-reference";

describe("otherPanelsFlagging", () => {
  it("returns other panels that flag the same deal, excluding the current panel", () => {
    const flagged: RiskPanelFlaggedIds = {
      risks: new Set(["deal-1"]),
      dealHealth: new Set(["deal-1"]),
      slipping: new Set(["deal-2"]),
    };
    expect(otherPanelsFlagging("deal-1", "risks", flagged)).toEqual(["dealHealth"]);
  });

  it("returns an empty array when no other panel flags the deal", () => {
    const flagged: RiskPanelFlaggedIds = {
      risks: new Set(["deal-1"]),
    };
    expect(otherPanelsFlagging("deal-1", "risks", flagged)).toEqual([]);
  });

  it("returns an empty array when the panel data hasn't loaded yet", () => {
    expect(otherPanelsFlagging("deal-1", "risks", {})).toEqual([]);
  });

  it("returns all three other panels in stable order when all flag the deal", () => {
    const flagged: RiskPanelFlaggedIds = {
      risks: new Set(["deal-1"]),
      dealHealth: new Set(["deal-1"]),
      slipping: new Set(["deal-1"]),
      aiInsights: new Set(["deal-1"]),
    };
    expect(otherPanelsFlagging("deal-1", "risks", flagged)).toEqual([
      "dealHealth",
      "slipping",
      "aiInsights",
    ]);
  });
});

describe("crossFlagLabel", () => {
  it("returns null when there are no cross-flags", () => {
    expect(crossFlagLabel("deal-1", "risks", {})).toBeNull();
  });

  it("formats a single cross-flag", () => {
    const flagged: RiskPanelFlaggedIds = { dealHealth: new Set(["deal-1"]) };
    expect(crossFlagLabel("deal-1", "risks", flagged)).toBe("Also flagged by Deal Health");
  });

  it("formats multiple cross-flags joined by commas", () => {
    const flagged: RiskPanelFlaggedIds = {
      dealHealth: new Set(["deal-1"]),
      aiInsights: new Set(["deal-1"]),
    };
    expect(crossFlagLabel("deal-1", "risks", flagged)).toBe("Also flagged by Deal Health, AI Insights");
  });
});
