/**
 * Weekly Forecast Snapshot — RevOps OS
 *
 * Captures a point-in-time snapshot of forecast submissions for trending analysis.
 * Called by the weekly cron endpoint.
 */

import { db, schema } from "@/lib/db";
import { eq, and, inArray } from "drizzle-orm";

/**
 * Get the current ISO week number (1-52) and the Monday of that week.
 */
export function getCurrentWeekInfo(date: Date = new Date()): {
  weekNumber: number;
  weekStartDate: string;
} {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  // ISO week: Thursday determines the week
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const yearStart = new Date(d.getFullYear(), 0, 4);
  const weekNumber = Math.ceil(
    ((d.getTime() - yearStart.getTime()) / 86400000 + yearStart.getDay() + 1) / 7
  );

  // Monday of this week
  const monday = new Date(date);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const weekStartDate = monday.toISOString().slice(0, 10);

  return { weekNumber, weekStartDate };
}

/**
 * Determine the quarter period string for a date, e.g. "2026-Q1".
 */
export function getQuarterPeriod(date: Date = new Date()): string {
  const year = date.getFullYear();
  const q = Math.ceil((date.getMonth() + 1) / 3);
  return `${year}-Q${q}`;
}

/**
 * Convert a quarter period string (e.g. "2026-Q1") to its three constituent
 * "yyyy-MM" months, matching the periodMonth format used in forecastOutputs.
 */
export function getQuarterMonthRange(period: string): string[] {
  const [yearStr, qStr] = period.split("-Q");
  const year = parseInt(yearStr, 10);
  const q = parseInt(qStr, 10);
  const startMonth = (q - 1) * 3; // 0-indexed: Q1=0, Q2=3, Q3=6, Q4=9
  return [0, 1, 2].map((i) => {
    const monthIndex = startMonth + i;
    return `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
  });
}

/**
 * Sum the probability-weighted pipeline (bookingsTotal) from forecastOutputs
 * rows for the "_total" segment across the given months.
 */
export function sumWeightedPipeline(
  outputs: Array<{ periodMonth: string; segmentKey: string; bookingsTotal: number }>,
  months: string[]
): number {
  const monthSet = new Set(months);
  let total = 0;
  for (const o of outputs) {
    if (o.segmentKey === "_total" && monthSet.has(o.periodMonth)) {
      total += o.bookingsTotal;
    }
  }
  return total;
}

/**
 * Capture a weekly forecast snapshot.
 * Idempotent: updates existing snapshot for the same week if it exists.
 */
export async function captureWeeklySnapshot(
  orgId: string,
  scenarioId: string,
  period: string
): Promise<{ weekNumber: number; created: boolean }> {
  const { weekNumber, weekStartDate } = getCurrentWeekInfo();

  // Aggregate current submissions for this period
  const submissions = await db.query.forecastSubmissions.findMany({
    where: and(
      eq(schema.forecastSubmissions.scenarioId, scenarioId),
      eq(schema.forecastSubmissions.period, period)
    ),
  });

  let submittedTotal = 0;
  let overriddenTotal = 0;
  const categoryBreakdown: Record<string, number> = {};

  for (const s of submissions) {
    submittedTotal += s.submittedAmount;
    const effective = s.overrideAmount ?? s.submittedAmount;
    overriddenTotal += effective;
    categoryBreakdown[s.forecastCategory] =
      (categoryBreakdown[s.forecastCategory] ?? 0) + effective;
  }

  // Compute weighted pipeline from the pipeline engine's persisted outputs
  // for the months that make up this quarter period.
  const periodMonths = getQuarterMonthRange(period);
  const outputRows = await db.query.forecastOutputs.findMany({
    where: and(
      eq(schema.forecastOutputs.scenarioId, scenarioId),
      inArray(schema.forecastOutputs.periodMonth, periodMonths)
    ),
  });
  const weightedPipelineTotal = sumWeightedPipeline(outputRows, periodMonths);

  // Check if snapshot exists for this week
  const existing = await db.query.forecastWeeklySnapshots.findFirst({
    where: and(
      eq(schema.forecastWeeklySnapshots.scenarioId, scenarioId),
      eq(schema.forecastWeeklySnapshots.period, period),
      eq(schema.forecastWeeklySnapshots.weekNumber, weekNumber)
    ),
  });

  if (existing) {
    await db
      .update(schema.forecastWeeklySnapshots)
      .set({
        submittedTotal,
        overriddenTotal,
        weightedPipelineTotal,
        categoryBreakdown,
      })
      .where(eq(schema.forecastWeeklySnapshots.id, existing.id));
    return { weekNumber, created: false };
  }

  await db.insert(schema.forecastWeeklySnapshots).values({
    orgId,
    scenarioId,
    period,
    weekNumber,
    weekStartDate,
    submittedTotal,
    overriddenTotal,
    weightedPipelineTotal,
    categoryBreakdown,
  });

  return { weekNumber, created: true };
}
