import { describe, it, expect } from "vitest";
import { buildDateRangeFilters } from "./date-range-filters";

describe("buildDateRangeFilters", () => {
  // Regression fixture for the Team page's createDateRange.to filter
  // was wired to field "closedate" instead of "createdate", so setting only
  // a create-date "to" bound silently filtered on close date instead. This
  // fixture fails against that bug.
  it("maps createDateRange.to to the createdate field, not closedate", () => {
    const filters = buildDateRangeFilters(null, { to: "2026-09-30" });
    expect(filters).toEqual([{ field: "createdate", op: "date_lte", value: "2026-09-30" }]);
  });

  it("maps createDateRange.from to the createdate field", () => {
    const filters = buildDateRangeFilters(null, { from: "2026-01-01" });
    expect(filters).toEqual([{ field: "createdate", op: "date_gte", value: "2026-01-01" }]);
  });

  it("maps closeDateRange.from/.to to the closedate field", () => {
    const filters = buildDateRangeFilters({ from: "2026-01-01", to: "2026-03-31" }, null);
    expect(filters).toEqual([
      { field: "closedate", op: "date_gte", value: "2026-01-01" },
      { field: "closedate", op: "date_lte", value: "2026-03-31" },
    ]);
  });

  it("combines both ranges in close-then-create order", () => {
    const filters = buildDateRangeFilters(
      { from: "2026-01-01", to: "2026-03-31" },
      { from: "2025-01-01", to: "2025-12-31" }
    );
    expect(filters).toEqual([
      { field: "closedate", op: "date_gte", value: "2026-01-01" },
      { field: "closedate", op: "date_lte", value: "2026-03-31" },
      { field: "createdate", op: "date_gte", value: "2025-01-01" },
      { field: "createdate", op: "date_lte", value: "2025-12-31" },
    ]);
  });

  it("returns an empty array when both ranges are null", () => {
    expect(buildDateRangeFilters(null, null)).toEqual([]);
  });

  it("returns an empty array when ranges are set but have no from/to", () => {
    expect(buildDateRangeFilters({}, {})).toEqual([]);
  });
});
