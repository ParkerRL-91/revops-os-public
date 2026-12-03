/**
 * Audit Logging Service — RevOps OS
 *
 * Append-only audit trail for all mutating actions.
 * Every write operation should call logAuditEvent() for accountability.
 *
 * Usage:
 *   import { logAuditEvent } from "@/lib/audit";
 *   await logAuditEvent({
 *     orgId, userId, action: "settings.update",
 *     entityType: "settings", entityId: orgId,
 *     changes: { timezone: { before: "UTC", after: "US/Pacific" } },
 *     request,
 *   });
 */

import { db, schema } from "@/lib/db";
import { eq, and, gte, lte, desc, sql } from "drizzle-orm";

// ─── Types ──────────────────────────────────────────────────────

export interface AuditEventInput {
  orgId: string;
  userId?: string;
  action: string;
  entityType?: string;
  entityId?: string;
  changes?: Record<string, { before?: unknown; after?: unknown }>;
  request?: Request;
}

export interface AuditEntry {
  id: string;
  orgId: string;
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  changes: unknown;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
}

// ─── Logging ────────────────────────────────────────────────────

/**
 * Log an audit event. Non-blocking — errors are swallowed to avoid
 * affecting the primary operation.
 */
export async function logAuditEvent(input: AuditEventInput): Promise<void> {
  try {
    let ipAddress: string | null = null;
    let userAgent: string | null = null;

    if (input.request) {
      ipAddress =
        input.request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
        input.request.headers.get("x-real-ip") ??
        null;
      userAgent = input.request.headers.get("user-agent");
    }

    await db.insert(schema.auditLog).values({
      orgId: input.orgId,
      userId: input.userId ?? null,
      action: input.action,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      changes: input.changes ?? null,
      ipAddress,
      userAgent,
    });
  } catch (err) {
    console.error("Audit log write failed (non-fatal):", err);
  }
}

// ─── Query ──────────────────────────────────────────────────────

export interface AuditQueryParams {
  orgId: string;
  action?: string;
  entityType?: string;
  userId?: string;
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
}

/**
 * Query audit log with optional filters.
 * Resolves userId to the user's name/email via a left join so entries are
 * attributable to a person, not just a raw UUID.
 */
export async function queryAuditLog(params: AuditQueryParams): Promise<{
  entries: AuditEntry[];
  total: number;
}> {
  const conditions = [eq(schema.auditLog.orgId, params.orgId)];

  if (params.action) {
    conditions.push(eq(schema.auditLog.action, params.action));
  }
  if (params.entityType) {
    conditions.push(eq(schema.auditLog.entityType, params.entityType));
  }
  if (params.userId) {
    conditions.push(eq(schema.auditLog.userId, params.userId));
  }
  if (params.from) {
    conditions.push(gte(schema.auditLog.createdAt, params.from));
  }
  if (params.to) {
    conditions.push(lte(schema.auditLog.createdAt, params.to));
  }

  const where = and(...conditions);
  const limit = params.limit ?? 50;
  const offset = params.offset ?? 0;

  const rows = await db
    .select({
      id: schema.auditLog.id,
      orgId: schema.auditLog.orgId,
      userId: schema.auditLog.userId,
      userName: schema.users.name,
      userEmail: schema.users.email,
      action: schema.auditLog.action,
      entityType: schema.auditLog.entityType,
      entityId: schema.auditLog.entityId,
      changes: schema.auditLog.changes,
      ipAddress: schema.auditLog.ipAddress,
      userAgent: schema.auditLog.userAgent,
      createdAt: schema.auditLog.createdAt,
    })
    .from(schema.auditLog)
    .leftJoin(schema.users, eq(schema.auditLog.userId, schema.users.id))
    .where(where)
    .orderBy(desc(schema.auditLog.createdAt))
    .limit(limit)
    .offset(offset);

  // Count total (for pagination)
  const countResult = await db
    .select({ count: sql<number>`count(*)` })
    .from(schema.auditLog)
    .where(where);
  const total = Number(countResult[0]?.count ?? 0);

  return { entries: rows as AuditEntry[], total };
}

// ─── Action Constants ───────────────────────────────────────────

export const AUDIT_ACTIONS = {
  // Settings
  SETTINGS_UPDATE: "settings.update",
  // Goals
  GOAL_CREATE: "goal.create",
  GOAL_UPDATE: "goal.update",
  GOAL_DELETE: "goal.delete",
  // Forecast
  FORECAST_SUBMISSION: "forecast.submission",
  FORECAST_OVERRIDE: "forecast.override",
  FORECAST_SUBMIT: "forecast.submit",
  REV_REC_GENERATE: "rev_rec.generate",
  REV_REC_PERIOD_CLOSE: "rev_rec_period.close",
  REV_REC_PERIOD_REOPEN: "rev_rec_period.reopen",
  BOOKINGS_PERIOD_FREEZE: "bookings_period.freeze",
  FORECAST_COMPUTE: "forecast.compute",
  FORECAST_SCENARIO_CREATE: "forecast_scenario.create",
  FORECAST_SCENARIO_UPDATE: "forecast_scenario.update",
  FORECAST_SCENARIO_ARCHIVE: "forecast_scenario.archive",
  FORECAST_SCENARIO_CLONE: "forecast_scenario.clone",
  FORECAST_SCENARIO_SNAPSHOT: "forecast_scenario.snapshot",
  FORECAST_ASSUMPTIONS_UPDATE: "forecast_assumptions.update",
  FORECAST_STAFFING_UPDATE: "forecast_staffing.update",
  FORECAST_PERFORMANCE_TARGETS_UPDATE: "forecast_performance_targets.update",
  FORECAST_SEGMENT_CREATE: "forecast_segment.create",
  FORECAST_SEGMENT_UPDATE: "forecast_segment.update",
  FORECAST_ROLE_CREATE: "forecast_role.create",
  FORECAST_ROLE_UPDATE: "forecast_role.update",
  FORECAST_FIELD_MAPPINGS_UPDATE: "forecast_field_mappings.update",
  FORECAST_CONTRACTED_NRR_UPDATE: "forecast_contracted_nrr.update",
  FORECAST_DRIVER_DEFINITION_UPDATE: "forecast_driver_definition.update",
  FORECAST_DRIVER_VALUES_UPDATE: "forecast_driver_values.update",
  // Renewals
  RENEWAL_CREATE: "renewal.create",
  // Data Quality
  DQ_REMEDIATE: "data_quality.remediate",
  DQ_SCHEDULE_UPDATE: "data_quality.schedule_update",
  DQ_CHECK_TOGGLE: "data_quality.check_toggle",
  DQ_CHECK_CREATE: "data_quality.check_create",
  DQ_CHECK_ALERT_UPDATE: "data_quality.check_alert_update",
  // Recipes
  RECIPE_CREATE: "recipe.create",
  RECIPE_UPDATE: "recipe.update",
  RECIPE_DELETE: "recipe.delete",
  RECIPE_BULK_UPDATE: "recipe.bulk_update",
  // Dashboards
  DASHBOARD_CREATE: "dashboard.create",
  DASHBOARD_UPDATE: "dashboard.update",
  DASHBOARD_DELETE: "dashboard.delete",
  DASHBOARD_SEED: "dashboard.seed",
  DASHBOARD_SCHEDULE_CREATE: "dashboard_schedule.create",
  DASHBOARD_SCHEDULE_UPDATE: "dashboard_schedule.update",
  DASHBOARD_SCHEDULE_DELETE: "dashboard_schedule.delete",
  // Alerts
  ALERT_CREATE: "alert.create",
  ALERT_UPDATE: "alert.update",
  ALERT_DELETE: "alert.delete",
  // Segments (org-level segment/territory definitions)
  SEGMENT_CREATE: "segment.create",
  SEGMENT_UPDATE: "segment.update",
  SEGMENT_DELETE: "segment.delete",
  // Quota plans
  QUOTA_PLAN_CREATE: "quota_plan.create",
  QUOTA_PLAN_UPDATE: "quota_plan.update",
  QUOTA_PLAN_ARCHIVE: "quota_plan.archive",
  // Metric definitions
  METRIC_DEFINITION_CREATE: "metric_definition.create",
  METRIC_DEFINITION_UPDATE: "metric_definition.update",
  METRIC_DEFINITION_ARCHIVE: "metric_definition.archive",
  // Saved filter sets
  FILTER_SET_CREATE: "filter_set.create",
  FILTER_SET_UPDATE: "filter_set.update",
  FILTER_SET_DELETE: "filter_set.delete",
  // Saved views
  VIEW_CREATE: "view.create",
  VIEW_UPDATE: "view.update",
  VIEW_DELETE: "view.delete",
  // Annotations
  ANNOTATION_CREATE: "annotation.create",
  ANNOTATION_DELETE: "annotation.delete",
  // Reports
  REPORT_CREATE: "report.create",
  REPORT_UPDATE: "report.update",
  // Cross-dashboard schedules (src/app/api/schedules)
  SCHEDULE_CREATE: "schedule.create",
  SCHEDULE_UPDATE: "schedule.update",
  SCHEDULE_DELETE: "schedule.delete",
  // Sync / setup
  SYNC_TRIGGER: "sync.trigger",
  // GTM hub
  GTM_PLAY_CREATE: "gtm_play.create",
  GTM_RUN_CONFIRM: "gtm_run.confirm",
  GTM_RUN_START: "gtm_run.start",
  GTM_RUN_CANCEL: "gtm_run.cancel",
  GTM_SOURCE_CONNECT: "gtm_source.connect",
  GTM_SOURCE_DISCONNECT: "gtm_source.disconnect",
  GTM_CREDIT_POLICY_UPDATE: "gtm_credit_policy.update",
  GTM_CREDIT_BUDGET_UPDATE: "gtm_credit_budget.update",
  GTM_LIST_CREATE: "gtm_list.create",
  GTM_LIST_DELETE: "gtm_list.delete",
  GTM_LIST_MEMBERS_ADD: "gtm_list.members_add",
  GTM_MONITOR_CREATE: "gtm_monitor.create",
  GTM_MONITOR_UPDATE: "gtm_monitor.update",
  GTM_SIGNAL_DISMISS: "gtm_signal.dismiss",
  GTM_SIGNAL_LIST_ADD: "gtm_signal.list_add",
  GTM_SIGNAL_REVEAL: "gtm_signal.reveal",
  GTM_SIGNAL_REASSIGN: "gtm_signal.reassign",
  GTM_ROUTING_UPDATE: "gtm_routing.update",
  SYNC_FIELDS_UPDATE: "sync_fields.update",
  PIPELINE_CONFIG_UPDATE: "pipeline_config.update",
  HUBSPOT_CREDENTIALS_CREATE: "hubspot_credentials.create",
  // Org metrics config
  ORG_METRICS_CONFIG_UPDATE: "org_metrics_config.update",
  // API Keys
  API_KEY_CREATE: "api_key.create",
  API_KEY_REVOKE: "api_key.revoke",
  // Auth
  SESSION_TERMINATE: "session.terminate",
  // Users
  USER_ROLE_UPDATE: "user.role_update",
} as const;
