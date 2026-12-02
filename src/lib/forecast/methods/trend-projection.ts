import { db, schema } from "@/lib/db";
import { and, eq } from "drizzle-orm";
import { getQuarterPeriod } from "../weekly-snapshot";
import type { MethodFn } from "./types";

/**
 * Trend projection: the most recent `forecast_weekly_snapshots.submittedTotal`
 * for the window's period, i.e. the latest trended submitted total rather
 * than a fresh live computation. Disabled by default in
 * `DEFAULT_MULTI_METHOD_CONFIG` — new method, not part
 * of the pre-registry route, so it never runs for an unconfigured org.
 */
export const trendProjectionMethod: MethodFn = async ({ orgId, window }) => {
  const period = window === "current_quarter" ? getQuarterPeriod() : null;

  if (!period) {
    return { name: "Trend Projection", value: 0 };
  }

  const rows = await db
    .select()
    .from(schema.forecastWeeklySnapshots)
    .where(and(eq(schema.forecastWeeklySnapshots.orgId, orgId), eq(schema.forecastWeeklySnapshots.period, period)))
    .orderBy(schema.forecastWeeklySnapshots.weekNumber);

  const latest = rows[rows.length - 1];

  return { name: "Trend Projection", value: latest?.submittedTotal ?? 0 };
};
