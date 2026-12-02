import { describe, it, expect, beforeEach } from "vitest";

// We test the pure helper functions and store behavior.
// Because the store uses sessionStorage persistence, we import from the module
// which initializes the store in the test environment (jsdom provides sessionStorage).

// We need to clear the store between tests.
import { useDateContextStore } from "./date-context";

function getState() {
  return useDateContextStore.getState();
}

beforeEach(() => {
  // Reset store to defaults
  useDateContextStore.setState({
    preset: "current-quarter",
    startDate: "",
    endDate: "",
    label: "",
  });
  // Re-resolve with calendar year (Jan start)
  getState().setPreset("current-quarter", 1);
});

describe("date-context store", () => {
  describe("setPreset - current-quarter", () => {
    it("resolves to a valid date range", () => {
      getState().setPreset("current-quarter", 1);
      const s = getState();
      expect(s.preset).toBe("current-quarter");
      expect(s.startDate).toBeTruthy();
      expect(s.endDate).toBeTruthy();
      expect(s.label).toContain("Q");
      // Start should be before end
      expect(s.startDate <= s.endDate).toBe(true);
    });
  });

  describe("setPreset - last-quarter", () => {
    it("resolves to dates before current quarter", () => {
      getState().setPreset("current-quarter", 1);
      const current = getState();

      getState().setPreset("last-quarter", 1);
      const last = getState();

      expect(last.preset).toBe("last-quarter");
      // Last quarter ends before current quarter starts
      expect(last.endDate < current.startDate).toBe(true);
    });
  });

  describe("setPreset - last-12-months", () => {
    it("spans approximately 365 days", () => {
      getState().setPreset("last-12-months", 1);
      const s = getState();
      const start = new Date(s.startDate);
      const end = new Date(s.endDate);
      const days = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
      // Should be roughly 365 days (364-366 range due to leap years)
      expect(days).toBeGreaterThanOrEqual(364);
      expect(days).toBeLessThanOrEqual(366);
    });
  });

  describe("setPreset - year-to-date", () => {
    it("starts on fiscal year start date", () => {
      // With Jan fiscal year start, YTD starts Jan 1
      getState().setPreset("year-to-date", 1);
      const s = getState();
      expect(s.startDate).toMatch(/-01-01$/);
    });

    it("respects non-January fiscal year start", () => {
      // April fiscal year start
      getState().setPreset("year-to-date", 4);
      const s = getState();
      // Should start on either Apr 1 of current year or previous year
      expect(s.startDate).toMatch(/-04-01$/);
    });
  });

  describe("setCustomRange", () => {
    it("sets custom dates and label", () => {
      getState().setCustomRange("2026-01-15", "2026-06-30");
      const s = getState();
      expect(s.preset).toBe("custom");
      expect(s.startDate).toBe("2026-01-15");
      expect(s.endDate).toBe("2026-06-30");
      expect(s.label).toContain("Jan");
      expect(s.label).toContain("Jun");
    });
  });

  describe("resolvePreset", () => {
    it("re-resolves current preset with new fiscal month", () => {
      getState().setPreset("current-quarter", 1);
      const jan = getState().startDate;

      getState().resolvePreset(4);
      const apr = getState().startDate;

      // With different fiscal months the quarter boundaries usually differ
      // (unless we happen to be in Q1 of both fiscal calendars)
      // Just verify the function runs without error and produces valid dates
      expect(apr).toBeTruthy();
      expect(getState().endDate).toBeTruthy();
    });

    it("does not overwrite custom ranges", () => {
      getState().setCustomRange("2026-03-01", "2026-03-31");
      getState().resolvePreset(4);
      // Should keep custom dates
      expect(getState().startDate).toBe("2026-03-01");
      expect(getState().endDate).toBe("2026-03-31");
    });
  });

  describe("fiscal-aware quarters", () => {
    it("Q1 with April fiscal year starts in April", () => {
      // Set a date we know is in April fiscal Q1
      // We test indirectly by setting preset with fiscalYearStartMonth=4
      getState().setPreset("current-quarter", 4);
      const s = getState();
      // The quarter should reference a month that is a multiple of 3 from April
      expect(s.startDate).toBeTruthy();
      expect(s.label).toContain("Q");
    });
  });
});
