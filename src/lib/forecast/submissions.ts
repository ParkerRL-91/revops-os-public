/**
 * Forecast Submissions — RevOps OS
 *
 * Pure functions for rep forecast submissions and manager overrides.
 * Extracted for testability (tests call these directly).
 */

import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { logAuditEvent, AUDIT_ACTIONS } from "@/lib/audit";

// ─── Types ──────────────────────────────────────────────────────

// Today's hardcoded default categories. makes these
// org-editable via orgConfig.forecastCategories (src/lib/config/registry.ts)
// — this tuple remains the schema's `.default()` and the fallback allowlist
// `validateSubmission` uses when a caller doesn't pass a resolved org list,
// so an org with no forecastCategories config validates identically to
// today. `forecast_submissions.forecast_category` stays a plain varchar
// org-editable categories are validated against config at the API layer,
// not enforced by a DB enum.
export const FORECAST_CATEGORIES = ["COMMIT", "BEST_CASE", "PIPELINE"] as const;
export type ForecastCategory = (typeof FORECAST_CATEGORIES)[number];

export interface SubmissionInput {
  scenarioId: string;
  period: string;
  forecastCategory: string;
  submittedAmount: number;
}

export interface OverrideInput {
  submissionId: string;
  overrideAmount: number;
  overrideReason: string;
}

// ─── Validation ─────────────────────────────────────────────────

/**
 * `validCategories` defaults to FORECAST_CATEGORIES (today's hardcoded
 * behavior) — pass the org's resolved `forecastCategories.categories`
 * (non-archived ids) to validate against the org-editable list instead.
 */
export function validateSubmission(
  data: Partial<SubmissionInput>,
  validCategories: readonly string[] = FORECAST_CATEGORIES
): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  if (!data.scenarioId) errors.push("scenarioId is required");
  if (!data.period) errors.push("period is required");
  if (!data.forecastCategory || !validCategories.includes(data.forecastCategory)) {
    errors.push(`forecastCategory must be one of: ${validCategories.join(", ")}`);
  }
  if (data.submittedAmount === undefined || data.submittedAmount === null) {
    errors.push("submittedAmount is required");
  } else if (typeof data.submittedAmount !== "number" || data.submittedAmount < 0) {
    errors.push("submittedAmount must be a non-negative number");
  }

  return { valid: errors.length === 0, errors };
}

export function validateOverride(data: Partial<OverrideInput>): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  if (!data.submissionId) errors.push("submissionId is required");
  if (data.overrideAmount === undefined || data.overrideAmount === null) {
    errors.push("overrideAmount is required");
  } else if (typeof data.overrideAmount !== "number" || data.overrideAmount < 0) {
    errors.push("overrideAmount must be a non-negative number");
  }
  if (!data.overrideReason?.trim()) errors.push("overrideReason is required");

  return { valid: errors.length === 0, errors };
}

// ─── Database Operations ────────────────────────────────────────

/**
 * Create or update a submission for (scenarioId, userId, period, category).
 * If a row exists, updates submittedAmount and submittedAt.
 */
export async function upsertSubmission(
  orgId: string,
  userId: string,
  input: SubmissionInput
) {
  const now = new Date();

  const existing = await db.query.forecastSubmissions.findFirst({
    where: and(
      eq(schema.forecastSubmissions.scenarioId, input.scenarioId),
      eq(schema.forecastSubmissions.userId, userId),
      eq(schema.forecastSubmissions.period, input.period),
      eq(schema.forecastSubmissions.forecastCategory, input.forecastCategory)
    ),
  });

  if (existing) {
    const [updated] = await db
      .update(schema.forecastSubmissions)
      .set({
        submittedAmount: input.submittedAmount,
        submittedAt: now,
        updatedAt: now,
      })
      .where(eq(schema.forecastSubmissions.id, existing.id))
      .returning();
    return updated;
  }

  const [created] = await db
    .insert(schema.forecastSubmissions)
    .values({
      orgId,
      scenarioId: input.scenarioId,
      userId,
      period: input.period,
      forecastCategory: input.forecastCategory,
      submittedAmount: input.submittedAmount,
      submittedAt: now,
    })
    .returning();
  return created;
}

/**
 * Apply a manager override to a submission.
 * Preserves original submittedAmount and submittedAt.
 * Logs an audit event with the before/after override amount.
 */
export async function applyOverride(
  orgId: string,
  overrideByUserId: string,
  input: OverrideInput,
  request?: Request
) {
  const now = new Date();

  const existing = await db.query.forecastSubmissions.findFirst({
    where: eq(schema.forecastSubmissions.id, input.submissionId),
  });

  if (!existing) return undefined;

  const [updated] = await db
    .update(schema.forecastSubmissions)
    .set({
      overrideAmount: input.overrideAmount,
      overrideBy: overrideByUserId,
      overrideReason: input.overrideReason,
      overriddenAt: now,
      updatedAt: now,
    })
    .where(eq(schema.forecastSubmissions.id, input.submissionId))
    .returning();

  await logAuditEvent({
    orgId,
    userId: overrideByUserId,
    action: AUDIT_ACTIONS.FORECAST_OVERRIDE,
    entityType: "forecast_submission",
    entityId: input.submissionId,
    changes: {
      overrideAmount: { before: existing.overrideAmount, after: input.overrideAmount },
      overrideReason: { before: existing.overrideReason, after: input.overrideReason },
    },
    request,
  });

  return updated;
}

/**
 * Get submissions for a scenario + period, optionally filtered by userId.
 */
export async function getSubmissionsByPeriod(
  scenarioId: string,
  period: string,
  userId?: string
) {
  const conditions = [
    eq(schema.forecastSubmissions.scenarioId, scenarioId),
    eq(schema.forecastSubmissions.period, period),
  ];
  if (userId) {
    conditions.push(eq(schema.forecastSubmissions.userId, userId));
  }

  return db.query.forecastSubmissions.findMany({
    where: and(...conditions),
    orderBy: (s, { asc }) => [asc(s.forecastCategory)],
  });
}

/**
 * Get the effective forecast amount (override if exists, else submission).
 */
export function getEffectiveAmount(submission: {
  submittedAmount: number;
  overrideAmount: number | null;
}): number {
  return submission.overrideAmount ?? submission.submittedAmount;
}
