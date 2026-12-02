import { db, schema } from "@/lib/db";
import { and, eq, inArray } from "drizzle-orm";
import { getQuarterPeriod } from "../weekly-snapshot";
import type { MethodFn } from "./types";

/**
 * Submissions rollup: sum of rep forecast submissions (override amount when
 * present, else the submitted amount) for the window's period(s), across
 * every forecast category. Disabled by default in
 * `DEFAULT_MULTI_METHOD_CONFIG` — new method, not part
 * of the pre-registry route, so it never runs for an unconfigured org.
 */
export const submissionsRollupMethod: MethodFn = async ({ orgId, window }) => {
  const periods = window === "current_quarter" ? [getQuarterPeriod()] : [];

  if (periods.length === 0) {
    return { name: "Submissions Rollup", value: 0 };
  }

  const rows = await db
    .select()
    .from(schema.forecastSubmissions)
    .where(and(eq(schema.forecastSubmissions.orgId, orgId), inArray(schema.forecastSubmissions.period, periods)));

  const value = rows.reduce((sum, r) => sum + (r.overrideAmount ?? r.submittedAmount), 0);

  return { name: "Submissions Rollup", value, dealCount: rows.length };
};
