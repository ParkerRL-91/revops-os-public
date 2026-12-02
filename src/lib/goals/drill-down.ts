import type { CrmFilterSpec } from "@/hooks/use-crm-query";
import type { DrillDownEvent } from "@/lib/dashboard/drill-down";

export interface GoalForDrillDown {
  id: string;
  name: string;
  type: string;
  periodStart: string | null;
  periodEnd: string | null;
  ownerId: string | null;
}

export const GOAL_DRILL_DOWN_LABELS: Record<string, string> = {
  revenue: "Closed-won deals in the goal period",
  pipeline: "Open deals with a close date in the goal period",
  activity: "Deals created in the goal period",
  meetings: "Contacts created in the goal period",
};

/**
 * Build the drill-down event for a goal's progress row.
 *
 * The filters mirror the per-type SQL in src/app/api/goals/progress/route.ts
 * (same status predicate, same date field, same period defaults, same owner
 * scoping) so the drill-down lists exactly the records that drive the goal's
 * computed currentValue. If the progress queries change, this must change
 * with them.
 */
export function buildGoalDrillDownEvent(goal: GoalForDrillDown): DrillDownEvent {
  const periodStart = goal.periodStart
    ? new Date(goal.periodStart).toISOString()
    : new Date(0).toISOString();
  const periodEnd = goal.periodEnd
    ? new Date(goal.periodEnd).toISOString()
    : new Date().toISOString();

  const objectType = goal.type === "meetings" ? "contacts" : "deals";
  const dateField =
    goal.type === "revenue" || goal.type === "pipeline" ? "closedate" : "createdate";

  const filters: CrmFilterSpec[] = [];
  if (goal.type === "revenue") {
    filters.push({ field: "hs_is_closed_won", op: "eq", value: "true" });
  } else if (goal.type === "pipeline") {
    // operatorToSql maps neq to (!= OR IS NULL) — the same predicate the
    // progress route uses: (hs_is_closed IS NULL OR hs_is_closed != 'true')
    filters.push({ field: "hs_is_closed", op: "neq", value: "true" });
  }
  filters.push(
    { field: dateField, op: "date_gte", value: periodStart },
    { field: dateField, op: "date_lte", value: periodEnd }
  );
  if (goal.ownerId) {
    filters.push({ field: "hubspot_owner_id", op: "eq", value: goal.ownerId });
  }

  return {
    widgetId: goal.id,
    widgetTitle: goal.name,
    // Empty groupByField makes buildDrillDownQuery pass existingFilters
    // through without adding a segment filter.
    groupByField: "",
    groupByValue: "",
    groupByLabel: GOAL_DRILL_DOWN_LABELS[goal.type] ?? "Records in the goal period",
    dataSource: "builtin",
    objectType,
    existingFilters: filters,
  };
}
