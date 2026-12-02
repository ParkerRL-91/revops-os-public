import { describe, it, expect } from "vitest";
import {
  validateSubmission,
  validateOverride,
  getEffectiveAmount,
  FORECAST_CATEGORIES,
} from "./submissions";

describe("validateSubmission", () => {
  it("accepts valid submission", () => {
    const result = validateSubmission({
      scenarioId: "abc-123",
      period: "2026-Q1",
      forecastCategory: "COMMIT",
      submittedAmount: 100000,
    });
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  it("rejects missing scenarioId", () => {
    const result = validateSubmission({
      period: "2026-Q1",
      forecastCategory: "COMMIT",
      submittedAmount: 100000,
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain("scenarioId is required");
  });

  it("rejects missing period", () => {
    const result = validateSubmission({
      scenarioId: "abc",
      forecastCategory: "COMMIT",
      submittedAmount: 100000,
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain("period is required");
  });

  it("rejects invalid forecastCategory", () => {
    const result = validateSubmission({
      scenarioId: "abc",
      period: "2026-Q1",
      forecastCategory: "INVALID" as "COMMIT",
      submittedAmount: 100000,
    });
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("forecastCategory must be one of");
  });

  it("rejects negative submittedAmount", () => {
    const result = validateSubmission({
      scenarioId: "abc",
      period: "2026-Q1",
      forecastCategory: "COMMIT",
      submittedAmount: -1000,
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain("submittedAmount must be a non-negative number");
  });

  it("accepts zero submittedAmount", () => {
    const result = validateSubmission({
      scenarioId: "abc",
      period: "2026-Q1",
      forecastCategory: "PIPELINE",
      submittedAmount: 0,
    });
    expect(result.valid).toBe(true);
  });

  // ── Guard 1: backward-compat (forecastCategories) ──
  it("with no validCategories argument, validates against FORECAST_CATEGORIES exactly as before", () => {
    const withDefault = validateSubmission({
      scenarioId: "abc",
      period: "2026-Q1",
      forecastCategory: "COMMIT",
      submittedAmount: 100,
    });
    const explicit = validateSubmission(
      { scenarioId: "abc", period: "2026-Q1", forecastCategory: "COMMIT", submittedAmount: 100 },
      FORECAST_CATEGORIES
    );
    expect(withDefault).toEqual(explicit);
  });

  it("rejects a category not in FORECAST_CATEGORIES when no org override list is passed", () => {
    const result = validateSubmission({
      scenarioId: "abc",
      period: "2026-Q1",
      forecastCategory: "MOST_LIKELY",
      submittedAmount: 100,
    });
    expect(result.valid).toBe(false);
  });

  // ── Guard 3: validation against an org-editable category list ─────────
  it("accepts an org-defined category id not in the default FORECAST_CATEGORIES", () => {
    const result = validateSubmission(
      { scenarioId: "abc", period: "2026-Q1", forecastCategory: "MOST_LIKELY", submittedAmount: 100 },
      ["COMMIT", "MOST_LIKELY", "PIPELINE"]
    );
    expect(result.valid).toBe(true);
  });

  it("rejects a category id that has been removed from the org's list (e.g. archived)", () => {
    const result = validateSubmission(
      { scenarioId: "abc", period: "2026-Q1", forecastCategory: "BEST_CASE", submittedAmount: 100 },
      ["COMMIT", "PIPELINE"]
    );
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("COMMIT, PIPELINE");
  });
});

describe("validateOverride", () => {
  it("accepts valid override", () => {
    const result = validateOverride({
      submissionId: "sub-123",
      overrideAmount: 150000,
      overrideReason: "Manager adjustment for deal slippage",
    });
    expect(result.valid).toBe(true);
  });

  it("rejects missing submissionId", () => {
    const result = validateOverride({
      overrideAmount: 150000,
      overrideReason: "reason",
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain("submissionId is required");
  });

  it("rejects empty overrideReason", () => {
    const result = validateOverride({
      submissionId: "sub-123",
      overrideAmount: 150000,
      overrideReason: "   ",
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain("overrideReason is required");
  });
});

describe("getEffectiveAmount", () => {
  it("returns override when present", () => {
    expect(getEffectiveAmount({ submittedAmount: 100000, overrideAmount: 120000 })).toBe(120000);
  });

  it("returns submitted when no override", () => {
    expect(getEffectiveAmount({ submittedAmount: 100000, overrideAmount: null })).toBe(100000);
  });
});

describe("FORECAST_CATEGORIES", () => {
  it("has 3 categories", () => {
    expect(FORECAST_CATEGORIES).toHaveLength(3);
  });

  it("includes COMMIT, BEST_CASE, PIPELINE", () => {
    expect(FORECAST_CATEGORIES).toContain("COMMIT");
    expect(FORECAST_CATEGORIES).toContain("BEST_CASE");
    expect(FORECAST_CATEGORIES).toContain("PIPELINE");
  });
});
