/**
 * Quota Plan Resolver
 *
 * `quotas` rows carry nullable dimension columns (metricType, metricUnit,
 * currencyCode, planId, dimensionType/dimensionKey, effectiveFrom/To) added
 * additively alongside the pre-existing `quota_plans` table. This module is
 * the single place that interprets a raw `quotas` row: every NULL column
 * means "today's exact legacy semantics", not "unset". No existing row has
 * ever been written with any of these columns populated, and the legacy
 * PUT /api/quotas path continues to write only NULLs — so every pre-existing
 * quota resolves through here identically to how it behaved before this
 * module existed.
 *
 * The "Default" plan referenced by legacy (planId IS NULL) rows is never
 * materialized as a `quota_plans` row — it is synthesized in memory by
 * `resolveImplicitDefaultPlan` from `orgConfig.quotaConfig` and
 * `orgConfig.orgSettings`, exactly reproducing the org's existing attainment
 * basis and cadence. It only becomes "real" (a queryable plan a caller can
 * see in a list) once a second, explicit plan is created — until then a
 * quotas UI need not even be aware plans exist.
 */

import type { QuotaAttainmentConfig } from "@/lib/team/attainment";
import { DEFAULT_QUOTA_CONFIG } from "@/lib/config/registry";
import { DEFAULT_ORG_SETTINGS, type OrgSettings } from "@/lib/fiscal";

// ─── Types ──────────────────────────────────────────────────────

export type QuotaMetricType = "revenue" | "arr" | "units" | "logos" | "activity";
export type QuotaRollUpMode = "rep_to_team" | "none";

export interface QuotaPlanRow {
  id: string;
  orgId: string;
  name: string;
  metricType: string;
  metricUnit: string | null;
  attainmentBasis: string | null;
  cadence: string;
  fiscalYearStartMonth: number | null;
  rampSchedule: unknown;
  prorationEnabled: boolean;
  rollUpMode: string;
  status: string;
}

/** Fully-resolved plan: every field concrete, inheriting from org config where the plan itself left a field null. */
export interface ResolvedQuotaPlan {
  id: string; // "__default__" for the synthesized implicit Default plan
  name: string;
  metricType: QuotaMetricType;
  metricUnit: string; // currency code (metricType-dependent default) or unit label
  attainmentBasis: "closed_won" | "recognized_revenue";
  cadence: "yearly" | "quarterly" | "monthly";
  fiscalYearStartMonth: number;
  rampSchedule: unknown | null;
  prorationEnabled: boolean;
  rollUpMode: QuotaRollUpMode;
  isImplicitDefault: boolean;
}

export const IMPLICIT_DEFAULT_PLAN_ID = "__default__";

/** Minimal shape of a `quotas` row needed to resolve its dimension semantics. */
export interface QuotaDimensionRow {
  metricType: string | null;
  metricUnit: string | null;
  currencyCode: string | null;
  planId: string | null;
  dimensionType: string | null;
  dimensionKey: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
}

/** Fully-resolved dimensions for a single `quotas` row — every legacy NULL replaced with today's concrete default. */
export interface ResolvedQuotaDimensions {
  metricType: QuotaMetricType;
  metricUnit: string; // currency code when metricType is revenue/arr
  currencyCode: string;
  planId: string; // IMPLICIT_DEFAULT_PLAN_ID when the row's planId was NULL
  dimensionType: "team" | "rep" | string;
  dimensionKey: string | null;
  effectiveFrom: string | null; // null = full period (today's only behavior)
  effectiveTo: string | null;
}

// ─── Implicit Default plan ──────────────────────────────────────

/**
 * Synthesize the implicit "Default" plan from org config. Never persisted
 * `planId IS NULL` rows resolve through this rather than through a
 * materialized `quota_plans` row, so an org that never creates a second plan
 * never has one written to `quota_plans` at all.
 */
export function resolveImplicitDefaultPlan(
  orgSettings: OrgSettings = DEFAULT_ORG_SETTINGS,
  quotaConfig: QuotaAttainmentConfig = DEFAULT_QUOTA_CONFIG
): ResolvedQuotaPlan {
  return {
    id: IMPLICIT_DEFAULT_PLAN_ID,
    name: "Default",
    metricType: "revenue",
    metricUnit: orgSettings.defaultCurrency ?? DEFAULT_ORG_SETTINGS.defaultCurrency,
    attainmentBasis: quotaConfig.attainmentBasis ?? DEFAULT_QUOTA_CONFIG.attainmentBasis,
    cadence: orgSettings.quotaCadence ?? DEFAULT_ORG_SETTINGS.quotaCadence,
    fiscalYearStartMonth: orgSettings.fiscalYearStartMonth ?? DEFAULT_ORG_SETTINGS.fiscalYearStartMonth,
    rampSchedule: null,
    prorationEnabled: false,
    rollUpMode: "rep_to_team",
    isImplicitDefault: true,
  };
}

/**
 * Resolve a stored `quota_plans` row into its fully-concrete form, inheriting
 * any field the plan itself left null from org config (mirrors the
 * getEffectiveFieldMappings / getCategoryConfig "explicit row overrides,
 * unset falls back to default" pattern used elsewhere in the registry).
 */
export function resolveQuotaPlan(
  plan: QuotaPlanRow,
  orgSettings: OrgSettings = DEFAULT_ORG_SETTINGS,
  quotaConfig: QuotaAttainmentConfig = DEFAULT_QUOTA_CONFIG
): ResolvedQuotaPlan {
  const metricType = (plan.metricType || "revenue") as QuotaMetricType;
  return {
    id: plan.id,
    name: plan.name,
    metricType,
    metricUnit: plan.metricUnit ?? (orgSettings.defaultCurrency ?? DEFAULT_ORG_SETTINGS.defaultCurrency),
    attainmentBasis:
      (plan.attainmentBasis as "closed_won" | "recognized_revenue" | null) ??
      quotaConfig.attainmentBasis ??
      DEFAULT_QUOTA_CONFIG.attainmentBasis,
    cadence: (plan.cadence as "yearly" | "quarterly" | "monthly") || (orgSettings.quotaCadence ?? DEFAULT_ORG_SETTINGS.quotaCadence),
    fiscalYearStartMonth: plan.fiscalYearStartMonth ?? (orgSettings.fiscalYearStartMonth ?? DEFAULT_ORG_SETTINGS.fiscalYearStartMonth),
    rampSchedule: plan.rampSchedule ?? null,
    prorationEnabled: plan.prorationEnabled ?? false,
    rollUpMode: (plan.rollUpMode as QuotaRollUpMode) || "rep_to_team",
    isImplicitDefault: false,
  };
}

// ─── Quota row dimension resolution ─────────────────────────────

/**
 * Resolve a `quotas` row's dimension columns. Every NULL column resolves to
 * today's exact legacy semantics:
 *  - metricType NULL -> "revenue" (the only metric quotas have ever tracked)
 *  - metricUnit NULL -> org default currency (home-currency revenue, today's
 *    only unit)
 *  - currencyCode NULL -> org default currency
 *  - planId NULL -> the implicit Default plan (IMPLICIT_DEFAULT_PLAN_ID)
 *  - dimensionType NULL -> "team" when ownerId === "team", else "rep" (the
 *    only two dimensions quotas have ever had, both already carried by the
 *    pre-existing ownerId column)
 *  - dimensionKey NULL -> null (no sub-dimension)
 *  - effectiveFrom/To NULL -> null (the full period — today's only behavior)
 */
export function resolveQuotaDimensions(
  row: QuotaDimensionRow,
  ownerId: string,
  orgSettings: OrgSettings = DEFAULT_ORG_SETTINGS
): ResolvedQuotaDimensions {
  return {
    metricType: (row.metricType || "revenue") as QuotaMetricType,
    metricUnit: row.metricUnit ?? (orgSettings.defaultCurrency ?? DEFAULT_ORG_SETTINGS.defaultCurrency),
    currencyCode: row.currencyCode ?? (orgSettings.defaultCurrency ?? DEFAULT_ORG_SETTINGS.defaultCurrency),
    planId: row.planId ?? IMPLICIT_DEFAULT_PLAN_ID,
    dimensionType: row.dimensionType ?? (ownerId === "team" ? "team" : "rep"),
    dimensionKey: row.dimensionKey ?? null,
    effectiveFrom: row.effectiveFrom ?? null,
    effectiveTo: row.effectiveTo ?? null,
  };
}

/** True when a `quotas` row is a legacy row (planId NULL, resolved to the implicit Default plan). */
export function isLegacyQuotaRow(row: Pick<QuotaDimensionRow, "planId">): boolean {
  return row.planId === null;
}
