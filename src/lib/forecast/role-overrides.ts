/**
 * Per-role ramp/cost overrides
 *
 * `forecast_roles.rampSchedule`/`monthlyCost` (see
 * src/lib/db/forecast-schema.ts) are nullable, per-org-per-role overrides
 * consumed by computeRampedHeadcount (forecasted.ts) and getRoleCost
 * (headcount.ts). Both engines already take the org-wide policy
 * (`hireRampFactors` / `roleCosts`) as an optional defaulted parameter
 * — this module adds a second, more specific lookup layer: a role
 * with no override (every pre-existing `forecast_roles` row) falls through
 * to that same org-wide policy value, so the resolution order is
 * role override -> org policy -> hardcoded literal, and an org that has
 * never touched either layer computes byte-identical output to before this
 * task existed.
 */

import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";

export interface RoleOverride {
  rampSchedule: number[] | null;
  monthlyCost: number | null;
}

/** roleKey -> override. A role absent from the map has no override at all. */
export type RoleOverrideMap = Map<string, RoleOverride>;

export const EMPTY_ROLE_OVERRIDES: RoleOverrideMap = new Map();

/**
 * Load every role's override for an org into a lookup map. A role with both
 * columns null still gets an entry (both fields null) — callers should
 * treat "no entry" and "entry with null fields" identically (both fall
 * through to the org policy), so an empty map is always a safe default.
 */
export async function loadRoleOverrides(orgId: string): Promise<RoleOverrideMap> {
  const rows = await db
    .select({
      key: schema.forecastRoles.key,
      rampSchedule: schema.forecastRoles.rampSchedule,
      monthlyCost: schema.forecastRoles.monthlyCost,
    })
    .from(schema.forecastRoles)
    .where(eq(schema.forecastRoles.orgId, orgId));

  const map: RoleOverrideMap = new Map();
  for (const row of rows) {
    map.set(row.key, { rampSchedule: row.rampSchedule ?? null, monthlyCost: row.monthlyCost ?? null });
  }
  return map;
}

/**
 * Resolve the ramp-factor array to use for a role: its own override if set,
 * else the org-wide `hireRampFactors` policy array passed in.
 */
export function resolveRampSchedule(
  roleKey: string,
  overrides: RoleOverrideMap,
  orgHireRampFactors: number[]
): number[] {
  const override = overrides.get(roleKey)?.rampSchedule;
  return override && override.length > 0 ? override : orgHireRampFactors;
}

/**
 * Resolve the monthly cost to use for a role: its own override if set, else
 * the org-wide `roleCosts` policy record passed in (itself falling back to
 * `roleCosts.default`, matching headcount.ts's pre-existing getRoleCost
 * fallback chain).
 */
export function resolveRoleCost(
  roleKey: string,
  overrides: RoleOverrideMap,
  orgRoleCosts: Record<string, number>
): number {
  const override = overrides.get(roleKey)?.monthlyCost;
  if (override != null) return override;
  return orgRoleCosts[roleKey] ?? orgRoleCosts.default ?? 0;
}

/**
 * Validate a `rampSchedule` value submitted to POST/PUT
 * /api/forecast/roles. `null`/`undefined` (clearing the override) is always
 * valid. A non-null value must be a non-empty array of finite numbers in
 * [0, 1] — the same shape/range as `hireRampFactors`
 * (src/lib/config/registry.ts) — so a malformed submission is rejected at
 * write time and can never reach computeRampedHeadcount/
 * computeMonthlyProjection.
 */
export function validateRampSchedule(value: unknown): { ok: true; value: number[] | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (!Array.isArray(value) || value.length === 0) {
    return { ok: false, error: "rampSchedule must be a non-empty array of numbers between 0 and 1" };
  }
  for (const entry of value) {
    if (typeof entry !== "number" || !Number.isFinite(entry) || entry < 0 || entry > 1) {
      return { ok: false, error: "rampSchedule must be a non-empty array of numbers between 0 and 1" };
    }
  }
  return { ok: true, value };
}

/**
 * Validate a `monthlyCost` value submitted to POST/PUT
 * /api/forecast/roles. `null`/`undefined` (clearing the override) is always
 * valid. A non-null value must be a finite, non-negative number.
 */
export function validateMonthlyCost(value: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return { ok: false, error: "monthlyCost must be a non-negative number" };
  }
  return { ok: true, value };
}
