/**
 * Data Quality Engine
 *
 * Runs quality checks against synced CRM data and produces per-check
 * results with scores, counts, and sample failing records.
 *
 * Two check types:
 * 1. Built-in: predefined SQL fail clauses (see built-in-checks.ts)
 * 2. Filter-based (custom): user-defined filters converted to SQL WHERE
 */

import { client } from "@/lib/db";
import { db, schema } from "@/lib/db";
import { eq, and, lte } from "drizzle-orm";
import { BUILT_IN_CHECKS, type BuiltInCheckDef } from "./built-in-checks";
import { filtersToSql, type FilterRule as RulesFilterRule } from "@/lib/rules";

// ─── Types ──────────────────────────────────────────────────────

export interface CheckConfig {
  type: "built_in" | "filter";
  /** For built_in: the check key from BUILT_IN_CHECKS */
  check?: string;
  /** For filter: user-defined filter rules */
  objectType?: string;
  filters?: FilterRule[];
  match?: "all" | "any";
}

export interface FilterRule {
  field: string;
  operator: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains" | "is_empty" | "is_not_empty";
  value?: string | number;
}

export interface CheckResult {
  checkId: string;
  name: string;
  description: string | null;
  category: string;
  objectType: string;
  severity: string;
  totalRecords: number;
  passed: number;
  failed: number;
  score: number;
  sampleRecords: { hubspotId: string; name: string }[];
  errorMessage?: string;
}

export interface RunResult {
  results: CheckResult[];
  overallScore: number;
  runAt: string;
}

// ─── Org-configurable scoring settings ────────────────

export interface CategoryConfig {
  enabled: boolean;
  severity: "error" | "warning" | "info";
  weight: number; // 0-100, should sum to ~100 across all categories
}

export interface DataQualitySettings {
  categories: Record<string, CategoryConfig>;
  /** Org-level alert channels for the overall score threshold (Settings > Data Quality). */
  alertChannels?: { email: boolean; slack: boolean; in_app: boolean };
  /** Score below which an org-level alert fires (0-100). */
  alertThreshold?: number;
}

// The settings UI (src/components/settings/data-quality-tab.tsx) uses "format" as the
// label for the built-in "validity" category — normalize so category-based overrides
// (enabled/severity/weight) actually apply to validity checks.
const CATEGORY_ALIASES: Record<string, string> = { format: "validity" };

export function normalizeCategoryKey(key: string): string {
  return CATEGORY_ALIASES[key] ?? key;
}

export function getCategoryConfig(
  settings: DataQualitySettings | null | undefined,
  category: string
): CategoryConfig | undefined {
  if (!settings?.categories) return undefined;
  for (const [key, config] of Object.entries(settings.categories)) {
    if (normalizeCategoryKey(key) === category) return config;
  }
  return undefined;
}

/** Whether a category's checks should run/display, per org settings. Defaults to enabled. */
export function isCategoryEnabled(
  settings: DataQualitySettings | null | undefined,
  category: string
): boolean {
  return getCategoryConfig(settings, category)?.enabled !== false;
}

// ─── Filter → SQL ───────────────────────────────────────────────
// Extracted to src/lib/rules/ — see rules.test.ts for
// the legacy-parity snapshot proving the emitted SQL is byte-for-byte
// unchanged. `FilterRule` here is structurally identical to the shared
// module's type; the cast keeps this file's public `FilterRule` export
// (used by the data-quality settings UI) as the source of truth.

function filtersToSqlForEngine(
  filters: FilterRule[],
  match: "all" | "any",
  startIdx: number
): { clause: string; params: unknown[]; nextIdx: number } {
  return filtersToSql(filters as RulesFilterRule[], match, startIdx);
}

// ─── Engine ─────────────────────────────────────────────────────

/**
 * Run a single built-in check.
 */
async function runBuiltInCheck(
  orgId: string,
  checkId: string,
  def: BuiltInCheckDef
): Promise<CheckResult> {
  // Count total records of this type
  const totalRows = await client.unsafe(
    `SELECT COUNT(*)::int AS cnt FROM crm_objects WHERE org_id = $1 AND object_type = $2`,
    [orgId, def.objectType]
  );
  const totalRecords = Number(totalRows[0]?.cnt ?? 0);

  if (totalRecords === 0) {
    return {
      checkId,
      name: def.name,
      description: def.description,
      category: def.category,
      objectType: def.objectType,
      severity: def.severity,
      totalRecords: 0,
      passed: 0,
      failed: 0,
      score: 100,
      sampleRecords: [],
    };
  }

  // Count failing records
  const failRows = await client.unsafe(
    `SELECT COUNT(*)::int AS cnt FROM crm_objects WHERE org_id = $1 AND object_type = $2 AND (${def.failClause})`,
    [orgId, def.objectType]
  );
  const failed = Number(failRows[0]?.cnt ?? 0);

  // Get sample failing records (up to 10)
  const sampleRows = await client.unsafe(
    `SELECT hubspot_id, COALESCE(properties->>'dealname', properties->>'name', properties->>'email', properties->>'firstname', hubspot_id) AS record_name
     FROM crm_objects WHERE org_id = $1 AND object_type = $2 AND (${def.failClause})
     LIMIT 10`,
    [orgId, def.objectType]
  );

  const passed = totalRecords - failed;
  const score = totalRecords > 0 ? Math.round((passed / totalRecords) * 100) : 100;

  return {
    checkId,
    name: def.name,
    description: def.description,
    category: def.category,
    objectType: def.objectType,
    severity: def.severity,
    totalRecords,
    passed,
    failed,
    score,
    sampleRecords: sampleRows.map((r: Record<string, unknown>) => ({
      hubspotId: String(r.hubspot_id ?? ""),
      name: String(r.record_name ?? "Unknown"),
    })),
  };
}

/**
 * Run a filter-based (custom) check.
 */
async function runFilterCheck(
  orgId: string,
  checkId: string,
  name: string,
  description: string | null,
  category: string,
  severity: string,
  config: CheckConfig
): Promise<CheckResult> {
  const objectType = config.objectType ?? "deals";

  // Count total records
  const totalRows = await client.unsafe(
    `SELECT COUNT(*)::int AS cnt FROM crm_objects WHERE org_id = $1 AND object_type = $2`,
    [orgId, objectType]
  );
  const totalRecords = Number(totalRows[0]?.cnt ?? 0);

  if (totalRecords === 0 || !config.filters?.length) {
    return {
      checkId,
      name,
      description,
      category,
      objectType,
      severity,
      totalRecords,
      passed: totalRecords,
      failed: 0,
      score: 100,
      sampleRecords: [],
    };
  }

  // Build filter SQL
  const { clause, params, nextIdx: _nextIdx } = filtersToSqlForEngine(
    config.filters,
    config.match ?? "all",
    3 // $1=orgId, $2=objectType, so filters start at $3
  );

  // Count failing records
  const sqlParams = [orgId, objectType, ...params] as (string | number | boolean | null)[];
  const failRows = await client.unsafe(
    `SELECT COUNT(*)::int AS cnt FROM crm_objects WHERE org_id = $1 AND object_type = $2 AND ${clause}`,
    sqlParams
  );
  const failed = Number(failRows[0]?.cnt ?? 0);

  // Get sample failing records
  const sampleRows = await client.unsafe(
    `SELECT hubspot_id, COALESCE(properties->>'dealname', properties->>'name', properties->>'email', properties->>'firstname', hubspot_id) AS record_name
     FROM crm_objects WHERE org_id = $1 AND object_type = $2 AND ${clause}
     LIMIT 10`,
    sqlParams
  );

  const passed = totalRecords - failed;
  const score = totalRecords > 0 ? Math.round((passed / totalRecords) * 100) : 100;

  return {
    checkId,
    name,
    description,
    category,
    objectType,
    severity,
    totalRecords,
    passed,
    failed,
    score,
    sampleRecords: sampleRows.map((r: Record<string, unknown>) => ({
      hubspotId: String(r.hubspot_id ?? ""),
      name: String(r.record_name ?? "Unknown"),
    })),
  };
}

export const DEFAULT_SEVERITY_WEIGHTS: Record<string, number> = { error: 3, warning: 2, info: 1 };

/**
 * Resolve the weight to use for a single result: the org-configured category weight
 * if settings exist for that category, otherwise the fixed severity weight. Shared by
 * `computeOverallScore` here, `buildScoreTrend` in trend.ts, and the client-side score
 * computation in page.tsx so the score and trend line stay consistent with each other.
 */
export function resolveResultWeight(
  result: { category: string; severity: string },
  settings?: DataQualitySettings | null
): number {
  const categoryConfig = getCategoryConfig(settings, result.category);
  return categoryConfig ? categoryConfig.weight : DEFAULT_SEVERITY_WEIGHTS[result.severity] ?? 1;
}

/**
 * Overall score: weighted average of per-check scores.
 *
 * Without settings, weighting is fixed by severity (errors 3x, warnings 2x, info 1x)
 * this is also the scheme `trend.ts` uses, so the live score and the trend line agree.
 * With settings, each check is weighted by its category's configured `weight` instead,
 * so an org-configured category weight actually changes the resulting score.
 */
function computeOverallScore(results: CheckResult[], settings?: DataQualitySettings | null): number {
  let weightedSum = 0;
  let totalWeight = 0;

  for (const r of results) {
    const w = resolveResultWeight(r, settings);
    weightedSum += r.score * w;
    totalWeight += w;
  }

  return totalWeight > 0 ? Math.round(weightedSum / totalWeight) : 100;
}

/**
 * Main entry point: run all enabled checks for an org.
 *
 * `settings` (org.orgConfig.dataQuality) lets an org override, per category:
 * - enabled: skip running checks in a disabled category entirely
 * - severity: override the effective severity used for weighting
 * - weight: override the fixed error/warning/info weighting with a per-category weight
 * When omitted, behavior is unchanged (fixed severity weights, all checks run).
 */
export async function runDataQualityChecks(
  orgId: string,
  checks: {
    id: string;
    name: string;
    description: string | null;
    category: string;
    objectType: string;
    severity: string;
    checkConfig: CheckConfig;
    builtIn: boolean;
  }[],
  settings?: DataQualitySettings | null
): Promise<RunResult> {
  const results: CheckResult[] = [];

  const runnableChecks = checks.filter((check) => isCategoryEnabled(settings, check.category));

  for (const check of runnableChecks) {
    const categoryConfig = getCategoryConfig(settings, check.category);
    const effectiveSeverity = categoryConfig?.severity ?? check.severity;

    try {
      if (check.checkConfig.type === "built_in" && check.checkConfig.check) {
        const def = BUILT_IN_CHECKS.find((b) => b.key === check.checkConfig.check);
        if (def) {
          const result = await runBuiltInCheck(orgId, check.id, def);
          results.push({ ...result, severity: effectiveSeverity });
        }
      } else if (check.checkConfig.type === "filter") {
        const result = await runFilterCheck(
          orgId,
          check.id,
          check.name,
          check.description,
          check.category,
          effectiveSeverity,
          check.checkConfig
        );
        results.push(result);
      }
    } catch (e) {
      console.error(`Data quality check ${check.id} (${check.name}) failed:`, e);
      // Return a zero-score error result so the dashboard still renders and shows the failure
      results.push({
        checkId: check.id,
        name: check.name,
        description: check.description,
        category: check.category,
        objectType: check.objectType,
        severity: effectiveSeverity,
        totalRecords: 0,
        passed: 0,
        failed: 0,
        score: 0,
        sampleRecords: [],
        errorMessage: e instanceof Error ? e.message : "Unknown error during check execution",
      });
    }
  }

  const overallScore = computeOverallScore(results, settings);

  return {
    results,
    overallScore,
    runAt: new Date().toISOString(),
  };
}

/**
 * Load an org's Data Quality scoring settings (weights/severity/enabled per category)
 * from `organizations.orgConfig.dataQuality`. Returns null if unset.
 */
export async function loadDataQualitySettings(orgId: string): Promise<DataQualitySettings | null> {
  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, orgId),
  });
  const orgConfig = (org?.orgConfig ?? {}) as Record<string, unknown>;
  return (orgConfig.dataQuality as DataQualitySettings | undefined) ?? null;
}

// ─── Scheduling ────────────────────────────────────────────────

/**
 * Compute the next run time from a cron expression and a reference date.
 * Returns null if the expression is invalid.
 */
export function computeNextRun(cronExpression: string, from: Date = new Date()): Date | null {
  if (!cronExpression || !cronExpression.trim()) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { CronExpressionParser } = require("cron-parser");
    const interval = CronExpressionParser.parse(cronExpression, { currentDate: from });
    return interval.next().toDate();
  } catch {
    return null;
  }
}

/** Preset cron schedules for the UI. */
export const SCHEDULE_PRESETS: { label: string; value: string }[] = [
  { label: "Every hour", value: "0 * * * *" },
  { label: "Daily at 6 AM", value: "0 6 * * *" },
  { label: "Daily at midnight", value: "0 0 * * *" },
  { label: "Weekly (Monday 6 AM)", value: "0 6 * * 1" },
];

export interface ScheduledCheckResult {
  checksRun: number;
  passed: number;
  failed: number;
  errors: number;
  details: { checkId: string; name: string; status: "pass" | "fail" | "error"; score: number }[];
}

/**
 * Dispatch the org-level alert (Settings > Data Quality > Alert Configuration) when the
 * overall score crosses `settings.alertThreshold`. Uses the org-configured `alertChannels`
 * rather than any per-check `alertConfig`, and dispatches with no `sourceId` (it's not tied
 * to one check) so its cooldown tracking is independent of individual check alerts.
 */
async function dispatchOrgLevelAlert(
  orgId: string,
  overallScore: number,
  settings: DataQualitySettings | null | undefined
): Promise<void> {
  const threshold = settings?.alertThreshold;
  if (threshold === undefined || overallScore >= threshold) return;

  const channelConfig = settings?.alertChannels;
  const channels = (["email", "slack", "in_app"] as const).filter((ch) => channelConfig?.[ch]);
  if (channels.length === 0) return;

  const { dispatchAlert } = await import("@/lib/automation/alert-dispatcher");
  const { loadOrgTransportConfig } = await import("@/lib/automation/org-transport-config");

  const transportConfig = await loadOrgTransportConfig(orgId);
  const alertPayload = {
    orgId,
    title: `Data Quality: overall score dropped to ${overallScore}%`,
    message: `Overall data quality score is ${overallScore}%, below the configured alert threshold of ${threshold}%.`,
    severity: "warning" as const,
    sourceType: "data_quality",
  };

  try {
    await dispatchAlert(alertPayload, { channels, severity: "all" }, transportConfig);
  } catch (dispatchErr) {
    console.error(`Org-level data quality alert dispatch failed for org ${orgId}:`, dispatchErr);
    await db.insert(schema.automationAlerts).values({
      orgId,
      sourceType: "data_quality",
      severity: "warning",
      channel: "system",
      title: "Org-level alert dispatch failed",
      message: dispatchErr instanceof Error ? dispatchErr.message : "Unknown dispatch error",
      status: "failed",
    }).catch(() => {});
  }
}

/**
 * Dispatch alerts for any failing check that has `alertConfig` set, plus the org-level
 * overall-score alert (Settings > Data Quality > Alert Configuration) when `settings` and
 * `overallScore` are provided. Shared by both the scheduled-check runner and the manual
 * "Run Checks" route so alerting works regardless of whether a check has a schedule configured.
 */
export async function dispatchAlertsForResults(
  orgId: string,
  results: CheckResult[],
  checks: { id: string; alertConfig?: unknown }[],
  settings?: DataQualitySettings | null,
  overallScore?: number
): Promise<void> {
  if (settings && overallScore !== undefined) {
    await dispatchOrgLevelAlert(orgId, overallScore, settings);
  }

  try {
    const { dispatchAlert, buildDataQualityAlertPayload } = await import("@/lib/automation/alert-dispatcher");
    const { loadOrgTransportConfig } = await import("@/lib/automation/org-transport-config");
    const failingChecks = results.filter((r) => r.failed > 0 && checks.find((c) => c.id === r.checkId)?.alertConfig);
    if (failingChecks.length === 0) return;

    const transportConfig = await loadOrgTransportConfig(orgId);

    for (const r of failingChecks) {
      const check = checks.find((c) => c.id === r.checkId);
      const alertConfig = check?.alertConfig as import("@/lib/automation/alert-dispatcher").AlertConfig | null | undefined;
      if (!alertConfig) continue;

      const alertPayload = buildDataQualityAlertPayload(
        orgId, r.checkId, r.name, r.severity, r.score, r.failed, r.totalRecords
      );
      try {
        await dispatchAlert(alertPayload, alertConfig, transportConfig);
      } catch (dispatchErr) {
        // Record the failed dispatch in automation_alerts so the error is visible
        console.error(`Alert dispatch failed for check ${r.checkId}:`, dispatchErr);
        await db.insert(schema.automationAlerts).values({
          orgId,
          sourceType: "data_quality",
          sourceId: r.checkId,
          severity: r.severity,
          channel: "system",
          title: `Alert dispatch failed: ${r.name}`,
          message: dispatchErr instanceof Error ? dispatchErr.message : "Unknown dispatch error",
          status: "failed",
        }).catch(() => {}); // last-resort: don't crash if even logging fails
      }
    }
  } catch (e) {
    console.error("Alert dispatch module load failed (non-fatal):", e);
  }
}

/**
 * Execute all scheduled checks that are due for a given org (or all orgs).
 * Called by the cron endpoint.
 */
export async function executeScheduledChecks(orgId?: string): Promise<ScheduledCheckResult> {
  const now = new Date();

  // Find all due checks. `enabled` is a backstop here — the schedule PUT route
  // already refuses to re-arm nextRunAt on a disabled check, and PATCH clears
  // nextRunAt on disable — but this filter keeps cron correct even if nextRunAt
  // ever ends up set on a disabled check some other way.
  const conditions = [
    eq(schema.dataQualityChecks.enabled, true),
    eq(schema.dataQualityChecks.scheduleEnabled, true),
    lte(schema.dataQualityChecks.nextRunAt, now),
  ];
  if (orgId) {
    conditions.push(eq(schema.dataQualityChecks.orgId, orgId));
  }

  const dueChecks = await db.query.dataQualityChecks.findMany({
    where: and(...conditions),
  });

  if (dueChecks.length === 0) {
    return { checksRun: 0, passed: 0, failed: 0, errors: 0, details: [] };
  }

  // Group checks by org
  const byOrg = new Map<string, typeof dueChecks>();
  for (const check of dueChecks) {
    const list = byOrg.get(check.orgId) ?? [];
    list.push(check);
    byOrg.set(check.orgId, list);
  }

  const result: ScheduledCheckResult = { checksRun: 0, passed: 0, failed: 0, errors: 0, details: [] };

  for (const [checkOrgId, checks] of byOrg) {
    const mappedChecks = checks.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      category: c.category,
      objectType: c.objectType,
      severity: c.severity,
      checkConfig: c.checkConfig as CheckConfig,
      builtIn: c.builtIn,
    }));

    const orgSettings = await loadDataQualitySettings(checkOrgId);
    const runResult = await runDataQualityChecks(checkOrgId, mappedChecks, orgSettings);

    // Store results
    if (runResult.results.length > 0) {
      await db.insert(schema.dataQualityResults).values(
        runResult.results.map((r) => ({
          orgId: checkOrgId,
          checkId: r.checkId,
          totalRecords: r.totalRecords,
          passed: r.passed,
          failed: r.failed,
          score: r.score,
          sampleRecords: r.sampleRecords,
        }))
      );
    }

    // Update lastRunAt/lastRunStatus/lastRunError and nextRunAt for each check.
    // A check whose category is disabled is filtered out of runResult.results entirely
    // by runDataQualityChecks — it never ran, so it must not be stamped lastRunAt/"success".
    // It still gets nextRunAt advanced so it doesn't spin retrying every cron tick.
    const resultByCheckId = new Map(runResult.results.map((r) => [r.checkId, r]));
    for (const check of checks) {
      const nextRun = check.schedule ? computeNextRun(check.schedule, now) : null;
      const checkResult = resultByCheckId.get(check.id);

      if (!checkResult) {
        await db
          .update(schema.dataQualityChecks)
          .set({
            lastRunStatus: "skipped",
            lastRunError: "Skipped: category is disabled",
            nextRunAt: nextRun,
            updatedAt: now,
          })
          .where(eq(schema.dataQualityChecks.id, check.id));
        continue;
      }

      await db
        .update(schema.dataQualityChecks)
        .set({
          lastRunAt: now,
          lastRunStatus: checkResult.errorMessage ? "error" : "success",
          lastRunError: checkResult.errorMessage ?? null,
          nextRunAt: nextRun,
          updatedAt: now,
        })
        .where(eq(schema.dataQualityChecks.id, check.id));
    }

    // Dispatch alerts for failed checks, plus the org-level overall-score alert
    await dispatchAlertsForResults(checkOrgId, runResult.results, checks, orgSettings, runResult.overallScore);

    // Tally results
    for (const r of runResult.results) {
      result.checksRun++;
      const status = r.score === 0 && r.totalRecords === 0 ? "error" : r.failed > 0 ? "fail" : "pass";
      if (status === "pass") result.passed++;
      else if (status === "fail") result.failed++;
      else result.errors++;
      result.details.push({ checkId: r.checkId, name: r.name, status, score: r.score });
    }
  }

  return result;
}

/**
 * Get the default built-in check seed data for a new org.
 */
export function getBuiltInCheckSeeds(orgId: string) {
  return BUILT_IN_CHECKS.map((def) => ({
    orgId,
    name: def.name,
    description: def.description,
    category: def.category,
    objectType: def.objectType,
    severity: def.severity,
    checkConfig: { type: "built_in" as const, check: def.key },
    builtIn: true,
    enabled: true,
  }));
}
