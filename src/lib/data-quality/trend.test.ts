import { describe, it, expect } from "vitest";
import { buildScoreTrend } from "./trend";
import type { DataQualitySettings } from "./engine";

describe("Data Quality Trend", () => {
  describe("buildScoreTrend", () => {
    it("returns an empty array when there are no results", () => {
      expect(buildScoreTrend([])).toEqual([]);
    });

    it("buckets a single result into a single day", () => {
      const trend = buildScoreTrend([
        { runAt: new Date("2026-06-01T10:00:00Z"), score: 80, severity: "warning", category: "completeness" },
      ]);
      expect(trend).toEqual([{ date: "2026-06-01", score: 80 }]);
    });

    it("computes a severity-weighted average across same-day results", () => {
      // error weight 3, warning weight 2 => (60*3 + 90*2) / (3+2) = 72
      const trend = buildScoreTrend([
        { runAt: new Date("2026-06-01T09:00:00Z"), score: 60, severity: "error", category: "completeness" },
        { runAt: new Date("2026-06-01T15:00:00Z"), score: 90, severity: "warning", category: "consistency" },
      ]);
      expect(trend).toEqual([{ date: "2026-06-01", score: 72 }]);
    });

    it("produces one point per distinct day, sorted chronologically", () => {
      const trend = buildScoreTrend([
        { runAt: new Date("2026-06-02T09:00:00Z"), score: 100, severity: "info", category: "completeness" },
        { runAt: new Date("2026-06-01T09:00:00Z"), score: 50, severity: "info", category: "completeness" },
      ]);
      expect(trend).toEqual([
        { date: "2026-06-01", score: 50 },
        { date: "2026-06-02", score: 100 },
      ]);
    });

    it("falls back to weight 1 for an unknown severity", () => {
      const trend = buildScoreTrend([
        { runAt: new Date("2026-06-01T09:00:00Z"), score: 40, severity: "unknown", category: "completeness" },
      ]);
      expect(trend).toEqual([{ date: "2026-06-01", score: 40 }]);
    });

    // consistency fix: once an org customizes category weights, the trend must use
    // them too — not the fixed severity weights — or the sparkline diverges from the headline score.
    it("uses org-configured category weights instead of fixed severity weights when settings exist", () => {
      const settings: DataQualitySettings = {
        categories: {
          completeness: { enabled: true, severity: "warning", weight: 90 },
          consistency: { enabled: true, severity: "warning", weight: 10 },
        },
      };
      // Both rows are "warning" severity (equal fixed weight), but completeness is configured
      // to dominate at 90 vs consistency at 10: (60*90 + 90*10) / 100 = 63, not the
      // fixed-weight average of 75.
      const trend = buildScoreTrend(
        [
          { runAt: new Date("2026-06-01T09:00:00Z"), score: 60, severity: "warning", category: "completeness" },
          { runAt: new Date("2026-06-01T15:00:00Z"), score: 90, severity: "warning", category: "consistency" },
        ],
        settings
      );
      expect(trend).toEqual([{ date: "2026-06-01", score: 63 }]);
    });

    it("falls back to fixed severity weights when no settings exist", () => {
      const trend = buildScoreTrend(
        [
          { runAt: new Date("2026-06-01T09:00:00Z"), score: 60, severity: "error", category: "completeness" },
          { runAt: new Date("2026-06-01T15:00:00Z"), score: 90, severity: "warning", category: "consistency" },
        ],
        null
      );
      expect(trend).toEqual([{ date: "2026-06-01", score: 72 }]);
    });
  });
});
