import { describe, it, expect } from "vitest";
import { buildGoalDrillDownEvent } from "./drill-down";
import { buildDrillDownQuery } from "@/lib/dashboard/drill-down";

const baseGoal = {
  id: "goal-1",
  name: "Q3 Revenue Target",
  type: "revenue",
  periodStart: "2026-07-01",
  periodEnd: "2026-09-30",
  ownerId: null,
};

describe("buildGoalDrillDownEvent", () => {
  // Each goal type's filters must mirror the SQL in
  // src/app/api/goals/progress/route.ts — same object type, same status
  // predicate, same date field, same period bounds.

  it("revenue goal filters closed-won deals by closedate within the period", () => {
    const event = buildGoalDrillDownEvent(baseGoal);

    expect(event.objectType).toBe("deals");
    expect(event.existingFilters).toEqual([
      { field: "hs_is_closed_won", op: "eq", value: "true" },
      { field: "closedate", op: "date_gte", value: new Date("2026-07-01").toISOString() },
      { field: "closedate", op: "date_lte", value: new Date("2026-09-30").toISOString() },
    ]);
  });

  it("pipeline goal filters open deals with the NULL-inclusive neq predicate", () => {
    const event = buildGoalDrillDownEvent({ ...baseGoal, type: "pipeline" });
    const filters = event.existingFilters ?? [];

    expect(event.objectType).toBe("deals");
    // neq compiles to (!= OR IS NULL) in operatorToSql, matching the progress
    // route's (hs_is_closed IS NULL OR hs_is_closed != 'true')
    expect(filters[0]).toEqual({
      field: "hs_is_closed",
      op: "neq",
      value: "true",
    });
    expect(filters.map((f) => f.field)).toEqual([
      "hs_is_closed",
      "closedate",
      "closedate",
    ]);
  });

  it("activity goal counts deals by createdate with no closed-status filter", () => {
    const event = buildGoalDrillDownEvent({ ...baseGoal, type: "activity" });

    expect(event.objectType).toBe("deals");
    expect(event.existingFilters).toEqual([
      { field: "createdate", op: "date_gte", value: new Date("2026-07-01").toISOString() },
      { field: "createdate", op: "date_lte", value: new Date("2026-09-30").toISOString() },
    ]);
  });

  it("meetings goal counts contacts by createdate", () => {
    const event = buildGoalDrillDownEvent({ ...baseGoal, type: "meetings" });

    expect(event.objectType).toBe("contacts");
    expect((event.existingFilters ?? []).map((f) => f.field)).toEqual([
      "createdate",
      "createdate",
    ]);
  });

  it("owner-scoped goal appends the hubspot_owner_id filter", () => {
    const event = buildGoalDrillDownEvent({ ...baseGoal, ownerId: "owner-42" });

    expect(event.existingFilters).toContainEqual({
      field: "hubspot_owner_id",
      op: "eq",
      value: "owner-42",
    });
  });

  it("team goal (null owner) has no owner filter", () => {
    const event = buildGoalDrillDownEvent(baseGoal);

    expect(
      (event.existingFilters ?? []).some((f) => f.field === "hubspot_owner_id")
    ).toBe(false);
  });

  it("defaults a missing periodStart to epoch and a missing periodEnd to now, like the progress route", () => {
    const before = Date.now();
    const event = buildGoalDrillDownEvent({
      ...baseGoal,
      periodStart: null,
      periodEnd: null,
    });
    const after = Date.now();

    const gte = (event.existingFilters ?? []).find((f) => f.op === "date_gte");
    const lte = (event.existingFilters ?? []).find((f) => f.op === "date_lte");
    expect(gte?.value).toBe(new Date(0).toISOString());
    const lteMs = new Date(String(lte?.value)).getTime();
    expect(lteMs).toBeGreaterThanOrEqual(before);
    expect(lteMs).toBeLessThanOrEqual(after);
  });

  it("produces an event that buildDrillDownQuery passes through without a segment filter", () => {
    const event = buildGoalDrillDownEvent({ ...baseGoal, ownerId: "owner-42" });
    const query = buildDrillDownQuery(event);

    expect(query.objectType).toBe("deals");
    expect(query.filters).toEqual(event.existingFilters);
  });
});
