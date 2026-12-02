import { describe, it, expect } from "vitest";
import { formatDateAxisLabel, formatDateTooltipLabel } from "../date-formatters";

describe("formatDateAxisLabel", () => {
  it("year: returns 4-digit year only", () => {
    expect(formatDateAxisLabel("2026-01-01", "year")).toBe("2026");
    expect(formatDateAxisLabel("2024-07-01", "year")).toBe("2024");
  });

  it("quarter: returns Q1 2026 for Jan 1", () => {
    expect(formatDateAxisLabel("2026-01-01", "quarter")).toBe("Q1 2026");
  });

  it("quarter: returns Q2 2026 for Apr 1", () => {
    expect(formatDateAxisLabel("2026-04-01", "quarter")).toBe("Q2 2026");
  });

  it("quarter: returns Q3 for July", () => {
    expect(formatDateAxisLabel("2026-07-01", "quarter")).toBe("Q3 2026");
  });

  it("quarter: returns Q4 for October", () => {
    expect(formatDateAxisLabel("2026-10-01", "quarter")).toBe("Q4 2026");
  });

  it("month: returns 3-letter abbrev + year", () => {
    expect(formatDateAxisLabel("2026-03-01", "month")).toBe("Mar 2026");
    expect(formatDateAxisLabel("2026-12-01", "month")).toBe("Dec 2026");
    expect(formatDateAxisLabel("2026-01-01", "month")).toBe("Jan 2026");
  });

  it("week: returns Mon DD format (no year within same year)", () => {
    expect(formatDateAxisLabel("2026-03-23", "week")).toBe("Mar 23");
  });

  it("week: includes year when crossing year boundary", () => {
    expect(formatDateAxisLabel("2026-01-05", "week", "2025-12-29")).toBe("Jan 5, 2026");
  });

  it("week: no year when staying in same year", () => {
    expect(formatDateAxisLabel("2026-03-23", "week", "2026-03-16")).toBe("Mar 23");
  });

  it("day: returns Mon DD format", () => {
    expect(formatDateAxisLabel("2026-03-24", "day")).toBe("Mar 24");
  });

  it("day: includes year when crossing year boundary", () => {
    expect(formatDateAxisLabel("2026-01-01", "day", "2025-12-31")).toBe("Jan 1, 2026");
  });
});

describe("formatDateTooltipLabel", () => {
  it("year tooltip returns 4-digit year", () => {
    expect(formatDateTooltipLabel("2026-01-01", "year")).toBe("2026");
  });

  it("quarter Q1 tooltip includes Jan-Mar range", () => {
    expect(formatDateTooltipLabel("2026-01-01", "quarter")).toBe("Q1 2026 (Jan–Mar)");
  });

  it("quarter Q2 tooltip includes Apr-Jun range", () => {
    expect(formatDateTooltipLabel("2026-04-01", "quarter")).toBe("Q2 2026 (Apr–Jun)");
  });

  it("quarter Q3 tooltip includes Jul-Sep range", () => {
    expect(formatDateTooltipLabel("2026-07-01", "quarter")).toBe("Q3 2026 (Jul–Sep)");
  });

  it("quarter Q4 tooltip includes Oct-Dec range", () => {
    expect(formatDateTooltipLabel("2026-10-01", "quarter")).toBe("Q4 2026 (Oct–Dec)");
  });

  it("month tooltip uses full month name", () => {
    expect(formatDateTooltipLabel("2026-03-01", "month")).toBe("March 2026");
    expect(formatDateTooltipLabel("2026-12-01", "month")).toBe("December 2026");
  });

  it("week tooltip includes full date range", () => {
    const result = formatDateTooltipLabel("2026-03-23", "week");
    expect(result).toContain("Week of Mar 23, 2026");
    expect(result).toContain("Mon–Sun");
    expect(result).toContain("Mar 29");
  });

  it("day tooltip includes full weekday and date", () => {
    // 2026-03-24 is a Tuesday
    const result = formatDateTooltipLabel("2026-03-24", "day");
    expect(result).toContain("2026");
    expect(result).toContain("March");
    expect(result).toContain("24");
  });
});
