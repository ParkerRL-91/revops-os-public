import { describe, it, expect } from "vitest";
import { probabilityFraction } from "./probability";

describe("probabilityFraction", () => {
  it("passes HubSpot's native 0-1 fractions through unchanged", () => {
    expect(probabilityFraction(0.2)).toBe(0.2);
    expect(probabilityFraction(0.8)).toBe(0.8);
    expect(probabilityFraction(1)).toBe(1);
  });

  it("converts 0-100 percent-scale values to fractions", () => {
    expect(probabilityFraction(20)).toBe(0.2);
    expect(probabilityFraction(80)).toBe(0.8);
    expect(probabilityFraction(100)).toBe(1);
  });

  it("returns 0 for missing, zero, negative, and NaN inputs", () => {
    expect(probabilityFraction(null)).toBe(0);
    expect(probabilityFraction(undefined)).toBe(0);
    expect(probabilityFraction(0)).toBe(0);
    expect(probabilityFraction(-5)).toBe(0);
    expect(probabilityFraction(Number.NaN)).toBe(0);
  });

  it("treats exactly 1 as a fraction (100%), matching resolver.ts's normalizeProbability", () => {
    // On a 0-100 scale, 1 would mean 1% — the convention resolves the
    // ambiguity in favor of HubSpot's native fraction scale.
    expect(probabilityFraction(1)).toBe(1);
  });
});
