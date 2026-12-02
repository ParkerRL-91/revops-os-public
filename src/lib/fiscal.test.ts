import { describe, it, expect } from "vitest";
import { getFiscalYear, getFiscalQuarter, resolvePeriod, DEFAULT_ORG_SETTINGS } from "./fiscal";

// Legacy parsers, reproduced verbatim here (not imported) so the
// parity guard below fails if resolvePeriod's Q{N}-{YYYY} output ever
// diverges from what team/attainment.ts and pipeline/coverage.ts produced
// before this change — the backward-compatibility test for this file.
function legacyQuarterToDateRange(period: string): { start: string; end: string } {
  const match = period.match(/^Q(\d)-(\d{4})$/)!;
  const q = Number(match[1]);
  const year = Number(match[2]);
  const startMonth = (q - 1) * 3;
  const start = new Date(year, startMonth, 1);
  const end = new Date(year, startMonth + 3, 0);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

describe("Fiscal Utilities", () => {
  describe("getFiscalYear", () => {
    it("returns calendar year boundaries when fiscal starts in January", () => {
      const { from, to } = getFiscalYear(new Date(2026, 5, 15), 1); // June 15, 2026
      expect(from.getFullYear()).toBe(2026);
      expect(from.getMonth()).toBe(0); // January
      expect(from.getDate()).toBe(1);
      expect(to.getFullYear()).toBe(2026);
      expect(to.getMonth()).toBe(11); // December
      expect(to.getDate()).toBe(31);
    });

    it("returns April-March fiscal year for April start", () => {
      // Date in June 2026 — fiscal year 2026 starts April 2026
      const { from, to } = getFiscalYear(new Date(2026, 5, 15), 4);
      expect(from.getFullYear()).toBe(2026);
      expect(from.getMonth()).toBe(3); // April
      expect(from.getDate()).toBe(1);
      expect(to.getFullYear()).toBe(2027);
      expect(to.getMonth()).toBe(2); // March
      expect(to.getDate()).toBe(31);
    });

    it("returns previous fiscal year for date before start month", () => {
      // Date in February 2026, fiscal starts April → FY 2025 (Apr 2025 - Mar 2026)
      const { from, to } = getFiscalYear(new Date(2026, 1, 10), 4);
      expect(from.getFullYear()).toBe(2025);
      expect(from.getMonth()).toBe(3); // April
      expect(to.getFullYear()).toBe(2026);
      expect(to.getMonth()).toBe(2); // March
    });

    it("includes the start month in the current fiscal year", () => {
      // Date on April 1, fiscal starts April → should be current FY
      const { from } = getFiscalYear(new Date(2026, 3, 1), 4);
      expect(from.getFullYear()).toBe(2026);
      expect(from.getMonth()).toBe(3);
    });

    it("handles July fiscal year (common US government)", () => {
      // October 2025, fiscal starts July → FY 2025 (Jul 2025 - Jun 2026)
      const { from, to } = getFiscalYear(new Date(2025, 9, 15), 7);
      expect(from.getFullYear()).toBe(2025);
      expect(from.getMonth()).toBe(6); // July
      expect(to.getFullYear()).toBe(2026);
      expect(to.getMonth()).toBe(5); // June
    });

    it("handles October fiscal year (US federal)", () => {
      // December 2025, fiscal starts October → FY 2025 (Oct 2025 - Sep 2026)
      const { from, to } = getFiscalYear(new Date(2025, 11, 1), 10);
      expect(from.getFullYear()).toBe(2025);
      expect(from.getMonth()).toBe(9); // October
      expect(to.getFullYear()).toBe(2026);
      expect(to.getMonth()).toBe(8); // September
    });
  });

  describe("getFiscalQuarter", () => {
    it("returns Q1 for first quarter of calendar year (Jan start)", () => {
      const { quarter, from, to } = getFiscalQuarter(new Date(2026, 1, 15), 1); // Feb
      expect(quarter).toBe(1);
      expect(from.getMonth()).toBe(0); // January
      expect(to.getMonth()).toBe(2); // March
    });

    it("returns Q2 for April-June (Jan start)", () => {
      const { quarter } = getFiscalQuarter(new Date(2026, 4, 15), 1); // May
      expect(quarter).toBe(2);
    });

    it("returns Q3 for July-September (Jan start)", () => {
      const { quarter } = getFiscalQuarter(new Date(2026, 7, 1), 1); // August
      expect(quarter).toBe(3);
    });

    it("returns Q4 for October-December (Jan start)", () => {
      const { quarter } = getFiscalQuarter(new Date(2026, 10, 30), 1); // November
      expect(quarter).toBe(4);
    });

    it("returns Q1 for April-June when fiscal starts April", () => {
      const { quarter, from, to } = getFiscalQuarter(new Date(2026, 4, 15), 4); // May
      expect(quarter).toBe(1);
      expect(from.getMonth()).toBe(3); // April
      expect(to.getMonth()).toBe(5); // June (last day)
    });

    it("returns Q4 for January-March when fiscal starts April", () => {
      // Feb 2026, fiscal starts April → Q4 of FY 2025
      const { quarter } = getFiscalQuarter(new Date(2026, 1, 15), 4);
      expect(quarter).toBe(4);
    });

    it("returns correct quarter boundaries for fiscal start July", () => {
      // September, fiscal starts July → Q1 (Jul-Sep)
      const { quarter, from, to } = getFiscalQuarter(new Date(2026, 8, 10), 7);
      expect(quarter).toBe(1);
      expect(from.getMonth()).toBe(6); // July
    });

    it("handles first day of a quarter", () => {
      const { quarter } = getFiscalQuarter(new Date(2026, 0, 1), 1); // Jan 1
      expect(quarter).toBe(1);
    });

    it("handles last day of a quarter", () => {
      const { quarter } = getFiscalQuarter(new Date(2026, 2, 31), 1); // Mar 31
      expect(quarter).toBe(1);
    });
  });

  describe("DEFAULT_ORG_SETTINGS", () => {
    it("has expected defaults", () => {
      expect(DEFAULT_ORG_SETTINGS.fiscalYearStartMonth).toBe(1);
      expect(DEFAULT_ORG_SETTINGS.defaultCurrency).toBe("USD");
      expect(DEFAULT_ORG_SETTINGS.orgName).toBe("");
      expect(DEFAULT_ORG_SETTINGS.defaultPipeline).toBe("");
    });
  });

  // ─── resolvePeriod ──────────────────────────

  describe("resolvePeriod — backward-compat / parity guard", () => {
    it("matches the legacy Q{N}-{YYYY} parser exactly for every quarter, 2020-2030", () => {
      for (let year = 2020; year <= 2030; year++) {
        for (let q = 1; q <= 4; q++) {
          const period = `Q${q}-${year}`;
          const expected = legacyQuarterToDateRange(period);
          const resolved = resolvePeriod(period, DEFAULT_ORG_SETTINGS);
          expect(resolved).toEqual(expected);
        }
      }
    });

    it("fiscalYearStartMonth=1 makes fiscal parsing identical to calendar parsing", () => {
      const period = "Q3-2026";
      const calendar = resolvePeriod(period, { ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 1 });
      expect(calendar).toEqual({ start: "2026-07-01", end: "2026-09-30" });
    });

    it("defaults to fiscalYearStartMonth=1 (calendar quarters) when no orgSettings is passed", () => {
      expect(resolvePeriod("Q2-2026")).toEqual({ start: "2026-04-01", end: "2026-06-30" });
    });
  });

  describe("resolvePeriod — fiscal-aware quarter parsing", () => {
    it("shifts Q1 to the fiscal start month (April fiscal year)", () => {
      const resolved = resolvePeriod("Q1-2026", { ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 4 });
      expect(resolved).toEqual({ start: "2026-04-01", end: "2026-06-30" });
    });

    it("shifts Q4 to the fiscal start month (April fiscal year) — Jan-Mar of the following calendar year", () => {
      const resolved = resolvePeriod("Q4-2026", { ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 4 });
      expect(resolved).toEqual({ start: "2027-01-01", end: "2027-03-31" });
    });

    it("handles a July fiscal year start", () => {
      const resolved = resolvePeriod("Q1-2025", { ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 7 });
      expect(resolved).toEqual({ start: "2025-07-01", end: "2025-09-30" });
    });
  });

  describe("resolvePeriod — monthly and yearly cadences (cadence mismatch fix)", () => {
    it("parses a monthly period label regardless of fiscalYearStartMonth", () => {
      expect(resolvePeriod("Jun-2026", DEFAULT_ORG_SETTINGS)).toEqual({ start: "2026-06-01", end: "2026-06-30" });
      expect(resolvePeriod("Jun-2026", { ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 4 })).toEqual({
        start: "2026-06-01",
        end: "2026-06-30",
      });
    });

    it("parses a February monthly period across a leap year correctly", () => {
      expect(resolvePeriod("Feb-2028", DEFAULT_ORG_SETTINGS)).toEqual({ start: "2028-02-01", end: "2028-02-29" });
      expect(resolvePeriod("Feb-2026", DEFAULT_ORG_SETTINGS)).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    });

    it("is case-insensitive on the month abbreviation", () => {
      expect(resolvePeriod("dec-2026", DEFAULT_ORG_SETTINGS)).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    });

    it("parses a yearly period label regardless of fiscalYearStartMonth", () => {
      expect(resolvePeriod("2026", DEFAULT_ORG_SETTINGS)).toEqual({ start: "2026-01-01", end: "2026-12-31" });
      expect(resolvePeriod("2026", { ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 10 })).toEqual({
        start: "2026-01-01",
        end: "2026-12-31",
      });
    });
  });

  describe("resolvePeriod — unparseable input", () => {
    it("returns null for a garbage string", () => {
      expect(resolvePeriod("not-a-period", DEFAULT_ORG_SETTINGS)).toBeNull();
    });

    it("returns null for an out-of-range quarter number", () => {
      expect(resolvePeriod("Q5-2026", DEFAULT_ORG_SETTINGS)).toBeNull();
    });

    it("returns null for an unrecognized month abbreviation", () => {
      expect(resolvePeriod("Xyz-2026", DEFAULT_ORG_SETTINGS)).toBeNull();
    });
  });
});
