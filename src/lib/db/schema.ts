import {
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
  integer,
  boolean,
  jsonb,
  bigint,
  real,
  date,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ─── App-Level Config ─────────────────────────────────────────────

export const appConfig = pgTable("app_config", {
  key: varchar("key", { length: 100 }).primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// One row per cron job. A tick owns the job while expires_at is in the future;
// an expired row is taken over, so a frozen tick stops blocking after its TTL
// (src/lib/cron/lease.ts).
export const cronLeases = pgTable("cron_leases", {
  jobKey: varchar("job_key", { length: 100 }).primaryKey(),
  holder: text("holder").notNull(),
  acquiredAt: timestamp("acquired_at").notNull().defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
});

export const orgMetricConfig = pgTable("org_metric_config", {
  orgId: uuid("org_id")
    .primaryKey()
    .references(() => organizations.id),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// ─── Tenant & Auth Tables ────────────────────────────────────────

export const organizations = pgTable("organizations", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  hubId: varchar("hub_id", { length: 50 }).notNull().unique(),
  plan: varchar("plan", { length: 20 }).notNull().default("free"),
  accessTokenEncrypted: text("access_token_encrypted").notNull(),
  refreshTokenEncrypted: text("refresh_token_encrypted").notNull(),
  tokenExpiresAt: timestamp("token_expires_at").notNull(),
  schemaSnapshot: jsonb("schema_snapshot"),
  propertyMappings: jsonb("property_mappings"),
  orgConfig: jsonb("org_config"),
  syncConfig: jsonb("sync_config"),
  onboardingCompleted: boolean("onboarding_completed").notNull().default(false),
  // Set once when the default recipes are seeded (or the org already had
  // recipes), so deleting them never brings them back.
  recipesSeededAt: timestamp("recipes_seeded_at"),
  // Persona new users start with; separate from the permission role.
  defaultUserType: varchar("default_user_type", { length: 32 }).notNull().default("revops"),
  // OAuth scopes HubSpot granted at the last connect; null until recorded (408).
  hubspotGrantedScopes: text("hubspot_granted_scopes").array(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    email: varchar("email", { length: 255 }).notNull(),
    name: varchar("name", { length: 255 }),
    role: varchar("role", { length: 20 }).notNull().default("viewer"),
    userType: varchar("user_type", { length: 32 }).notNull().default("revops"),
    hubspotOwnerId: varchar("hubspot_owner_id", { length: 50 }),
    lastLoginAt: timestamp("last_login_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_users_org_email").on(table.orgId, table.email),
  ]
);

export const invitations = pgTable("invitations", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  email: varchar("email", { length: 255 }).notNull(),
  role: varchar("role", { length: 20 }).notNull().default("viewer"),
  invitedBy: uuid("invited_by")
    .notNull()
    .references(() => users.id),
  token: varchar("token", { length: 255 }).notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  acceptedAt: timestamp("accepted_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// ─── CRM Data Tables ─────────────────────────────────────────────

export const crmObjects = pgTable(
  "crm_objects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    objectType: varchar("object_type", { length: 50 }).notNull(),
    hubspotId: varchar("hubspot_id", { length: 50 }).notNull(),
    properties: jsonb("properties").notNull().default({}),
    associations: jsonb("associations").default({}),
    firstSyncedAt: timestamp("first_synced_at").notNull().defaultNow(),
    lastModifiedAt: timestamp("last_modified_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_crm_objects_unique").on(
      table.orgId,
      table.objectType,
      table.hubspotId
    ),
    index("idx_crm_objects_org_type").on(table.orgId, table.objectType),
    index("idx_crm_objects_org_type_updated").on(
      table.orgId,
      table.objectType,
      table.lastModifiedAt
    ),
  ]
);

// ─── History Tracking Tables ─────────────────────────────────────

export const dealStageHistory = pgTable(
  "deal_stage_history",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    dealHubspotId: varchar("deal_hubspot_id", { length: 50 }).notNull(),
    pipelineId: varchar("pipeline_id", { length: 50 }).notNull(),
    fromStageId: varchar("from_stage_id", { length: 50 }),
    fromStageLabel: varchar("from_stage_label", { length: 255 }),
    toStageId: varchar("to_stage_id", { length: 50 }).notNull(),
    toStageLabel: varchar("to_stage_label", { length: 255 }).notNull(),
    daysInPreviousStage: real("days_in_previous_stage"),
    changedAt: timestamp("changed_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_deal_stage_history_org_deal").on(
      table.orgId,
      table.dealHubspotId
    ),
  ]
);

export const lifecycleHistory = pgTable("lifecycle_history", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  contactHubspotId: varchar("contact_hubspot_id", { length: 50 }).notNull(),
  fromStage: varchar("from_stage", { length: 100 }),
  toStage: varchar("to_stage", { length: 100 }).notNull(),
  changedAt: timestamp("changed_at").notNull().defaultNow(),
});

export const propertyChangeLog = pgTable("property_change_log", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  objectType: varchar("object_type", { length: 50 }).notNull(),
  hubspotId: varchar("hubspot_id", { length: 50 }).notNull(),
  propertyName: varchar("property_name", { length: 255 }).notNull(),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  changedAt: timestamp("changed_at").notNull().defaultNow(),
});

// ─── App-Native Tables ───────────────────────────────────────────

export const goals = pgTable("goals", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  name: varchar("name", { length: 255 }).notNull(),
  type: varchar("type", { length: 50 }).notNull(), // revenue, pipeline, activity, meetings
  targetValue: bigint("target_value", { mode: "number" }).notNull(),
  periodType: varchar("period_type", { length: 20 }).notNull(), // monthly, quarterly, annual
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  ownerId: varchar("owner_id", { length: 50 }), // HubSpot owner ID, null = team goal
  pipelineId: varchar("pipeline_id", { length: 50 }),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const recipes = pgTable("recipes", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  config: jsonb("config").notNull(), // RecipeConfig
  schedule: varchar("schedule", { length: 100 }), // cron expression
  scheduleEnabled: boolean("schedule_enabled").notNull().default(false),
  nextRunAt: timestamp("next_run_at"),
  resultTtlDays: integer("result_ttl_days").notNull().default(30),
  lastRunAt: timestamp("last_run_at"),
  lastRunStatus: varchar("last_run_status", { length: 20 }),
  lastRunDurationMs: integer("last_run_duration_ms"),
  lastRunError: text("last_run_error"),
  changeAlertThreshold: integer("change_alert_threshold"),
  // Governance metadata — see segmentDefinitions.verified
  // comment above for the identical NULL-resolves-to-inactive/not-deprecated
  // semantics. A deprecated recipe still runs and renders, badge-only.
  verified: boolean("verified"),
  deprecated: boolean("deprecated"),
  // Additive client-side-only tag list — see segmentDefinitions.tags comment.
  tags: jsonb("tags"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const recipeResults = pgTable(
  "recipe_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id),
    data: jsonb("data").$type<Record<string, unknown>[]>().notNull(),
    rowCount: integer("row_count").notNull(),
    // true when the recipe run hit its row LIMIT — the stored data is the first
    // N rows, not the full result set (research D-F7). Widgets and the
    // dataset detail surface this so partial results aren't read as complete.
    truncated: boolean("truncated").notNull().default(false),
    executedAt: timestamp("executed_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    // One stable dataset row per recipe — backstops the check-then-write race
    // (D-F15) and enables the atomic INSERT ... ON CONFLICT upsert.
    uniqueIndex("idx_recipe_results_recipe_org").on(table.recipeId, table.orgId),
  ]
);

// ─── Recipe Runs (Run Isolation) ──────────────────────
// Run history only: result rows live in recipe_results.
export const recipeRuns = pgTable(
  "recipe_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    recipeId: uuid("recipe_id")
      .notNull()
      .references(() => recipes.id),
    status: varchar("status", { length: 20 }).notNull().default("running"), // running, success, error
    rowCount: integer("row_count"),
    durationMs: integer("duration_ms"),
    error: text("error"),
    trigger: varchar("trigger", { length: 20 }).notNull().default("manual"), // manual, cron
    truncated: boolean("truncated").notNull().default(false),
    startedAt: timestamp("started_at").notNull().defaultNow(),
    completedAt: timestamp("completed_at"),
  },
  (table) => [
    index("idx_recipe_runs_recipe_started").on(table.recipeId, table.startedAt),
    index("idx_recipe_runs_status_started").on(table.status, table.startedAt),
    // At most one running run per recipe: a second start fails with 23505
    // and is reported as a conflict (startRecipeRun).
    uniqueIndex("idx_recipe_runs_one_running")
      .on(table.recipeId)
      .where(sql`${table.status} = 'running'`),
  ]
);

export const dashboards = pgTable("dashboards", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  config: jsonb("config").notNull(), // DashboardConfig
  isDefault: boolean("is_default").notNull().default(false),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const dashboardSchedules = pgTable("dashboard_schedules", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  dashboardId: uuid("dashboard_id")
    .notNull()
    .references(() => dashboards.id),
  name: varchar("name", { length: 255 }).notNull(),
  frequency: varchar("frequency", { length: 20 }).notNull(), // daily | weekly | monthly
  dayOfWeek: integer("day_of_week"), // 0-6 for weekly (0=Sunday)
  dayOfMonth: integer("day_of_month"), // 1-31 for monthly
  deliveryHour: integer("delivery_hour").notNull().default(8), // 0-23 UTC
  timezone: varchar("timezone", { length: 50 }).notNull().default("UTC"),
  recipients: jsonb("recipients").notNull(), // string[] of email addresses
  slackWebhookUrl: text("slack_webhook_url"),
  format: varchar("format", { length: 20 }).notNull().default("summary"), // summary | full
  enabled: boolean("enabled").notNull().default(true),
  lastDeliveredAt: timestamp("last_delivered_at"),
  lastStatus: varchar("last_status", { length: 20 }), // success | failed
  lastError: text("last_error"),
  nextDeliveryAt: timestamp("next_delivery_at"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const alerts = pgTable("alerts", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  name: varchar("name", { length: 255 }).notNull(),
  type: varchar("type", { length: 50 }).notNull(),
  config: jsonb("config").notNull(),
  channels: jsonb("channels").notNull().default([]),
  enabled: boolean("enabled").notNull().default(true),
  lastTriggeredAt: timestamp("last_triggered_at"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const forecastSnapshots = pgTable("forecast_snapshots", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  method: varchar("method", { length: 50 }).notNull(),
  periodType: varchar("period_type", { length: 20 }).notNull(),
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  forecastValue: bigint("forecast_value", { mode: "number" }).notNull(),
  actualValue: bigint("actual_value", { mode: "number" }),
  accuracy: real("accuracy"),
  details: jsonb("details"),
  snapshotAt: timestamp("snapshot_at").notNull().defaultNow(),
});

export const syncCursors = pgTable(
  "sync_cursors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    objectType: varchar("object_type", { length: 50 }).notNull(),
    lastModifiedCursor: timestamp("last_modified_cursor"),
    lastSyncStarted: timestamp("last_sync_started"),
    lastSyncCompleted: timestamp("last_sync_completed"),
    status: varchar("status", { length: 20 }).notNull().default("idle"),
    recordCount: integer("record_count").notNull().default(0),
    errorMessage: text("error_message"),
  },
  (table) => [
    uniqueIndex("idx_sync_cursors_org_type").on(table.orgId, table.objectType),
  ]
);

// ─── CRM Associations ───────────────────────────────────────────

export const crmAssociations = pgTable(
  "crm_associations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    fromObjectType: varchar("from_object_type", { length: 50 }).notNull(),
    fromObjectId: varchar("from_object_id", { length: 50 }).notNull(),
    toObjectType: varchar("to_object_type", { length: 50 }).notNull(),
    toObjectId: varchar("to_object_id", { length: 50 }).notNull(),
    associationTypeId: integer("association_type_id"),
    syncedAt: timestamp("synced_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_crm_assoc_unique").on(
      table.orgId,
      table.fromObjectType,
      table.fromObjectId,
      table.toObjectType,
      table.toObjectId
    ),
    index("idx_crm_assoc_from").on(
      table.orgId,
      table.fromObjectType,
      table.fromObjectId
    ),
    index("idx_crm_assoc_to").on(
      table.orgId,
      table.toObjectType,
      table.toObjectId
    ),
  ]
);

// Quota plans — named, versioned, concurrent quota
// plans a rep can carry (e.g. "Revenue Plan FY26", "Logo Plan FY26"). A
// `quotas` row with `plan_id IS NULL` is legacy/implicit: it belongs to no
// materialized plan and is resolved as the implicit "Default" plan by
// src/lib/team/quota-resolver.ts — never written here. Cadence lives on the
// plan (versioned, effectively immutable once rows reference it) per the
// Salesforce ForecastingQuota immutability model: once quota rows exist against a plan, its cadence should not
// be silently reinterpreted.
export const quotaPlans = pgTable("quota_plans", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organizations.id),
  name: varchar("name", { length: 255 }).notNull(),
  metricType: varchar("metric_type", { length: 30 }).notNull().default("revenue"), // revenue | arr | units | logos | activity
  metricUnit: varchar("metric_unit", { length: 30 }), // null = currency (metricType-dependent default)
  attainmentBasis: varchar("attainment_basis", { length: 30 }), // null = inherit orgConfig.quotaConfig.attainmentBasis
  cadence: varchar("cadence", { length: 20 }).notNull().default("quarterly"), // quarterly | monthly | yearly
  fiscalYearStartMonth: integer("fiscal_year_start_month"), // null = inherit orgConfig.orgSettings.fiscalYearStartMonth
  rampSchedule: jsonb("ramp_schedule"), // null = legacy linear ramp (rampMonths/rampCurrentMonth on quotas row)
  prorationEnabled: boolean("proration_enabled").notNull().default(false),
  rollUpMode: varchar("roll_up_mode", { length: 20 }).notNull().default("rep_to_team"), // rep_to_team | none
  status: varchar("status", { length: 20 }).notNull().default("active"), // active | archived (never deleted)
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => [
  index("idx_quota_plans_org").on(table.orgId),
  index("idx_quota_plans_org_status").on(table.orgId, table.status),
]);

// Quota management — team and per-rep quotas by period, version-controlled
// ownerId: 'team' for the team-level quota row, HubSpot owner ID for per-rep rows
//
// adds nullable dimension columns so a plan can carry
// quotas by metric, currency, product/territory/segment dimension, and an
// effectivity window, alongside multiple concurrent plans per rep. Every
// column is NULL on every pre-existing row and stays NULL on every write
// through the legacy PUT /api/quotas path — NULL means "today's exact
// semantics" everywhere these columns are read (see quota-resolver.ts):
// metricType=revenue, metricUnit=home currency, currencyCode=org default,
// planId=implicit Default plan, dimensionType/Key=rep/team (the existing
// ownerId column), effectiveFrom/To=the full period.
export const quotas = pgTable("quotas", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organizations.id),
  period: varchar("period", { length: 20 }).notNull(), // "Q2-2026"
  totalQuota: bigint("total_quota", { mode: "number" }).notNull(),
  ownerId: varchar("owner_id", { length: 50 }).notNull().default("team"), // 'team' = team quota
  rampMonths: integer("ramp_months"), // total ramp period in months
  rampCurrentMonth: integer("ramp_current_month"), // which month of ramp the rep is in
  version: integer("version").notNull().default(1),
  adjustedAt: timestamp("adjusted_at"),
  adjustmentReason: text("adjustment_reason"),
  // ─── additive dimension columns (all nullable) ───
  metricType: varchar("metric_type", { length: 30 }), // null = "revenue" (today's only metric)
  metricUnit: varchar("metric_unit", { length: 30 }), // null = home currency (today's only unit)
  currencyCode: varchar("currency_code", { length: 3 }), // null = org default currency
  planId: uuid("plan_id").references(() => quotaPlans.id), // null = legacy row, resolved to the implicit Default plan
  dimensionType: varchar("dimension_type", { length: 30 }), // null = "rep" (or "team" when ownerId='team') — today's only dimension
  dimensionKey: varchar("dimension_key", { length: 100 }), // null = no sub-dimension (product/territory/segment id when dimensionType is set)
  effectiveFrom: varchar("effective_from", { length: 10 }), // null = full period start (ISO date, "YYYY-MM-DD")
  effectiveTo: varchar("effective_to", { length: 10 }), // null = full period end (ISO date, "YYYY-MM-DD")
  // ─── additive ramp/proration columns (both nullable) ───
  // Declarative step-curve ramp schedule: an ordered array of
  // { month: number, percentOfQuota: number } (1-indexed month-of-ramp,
  // 0-100 percent), e.g. [{month:1,percentOfQuota:25},{month:2,percentOfQuota:60},
  // {month:3,percentOfQuota:100}]. NULL = today's only ramp behavior, the
  // linear formula driven by rampMonths/rampCurrentMonth above — see
  // src/lib/team/attainment.ts effectiveQuota. A non-null rampSchedule is
  // read only when repStartDate is also set (the schedule needs a clock to
  // derive "month N of ramp" from), otherwise the linear branch still
  // applies even if a schedule happens to be stored.
  rampSchedule: jsonb("ramp_schedule"),
  // Rep's hire/start date (ISO date, "YYYY-MM-DD"), used only to derive the
  // ramp month for rampSchedule lookups. NULL preserves today's behavior
  // (ramp month is the manually-maintained rampCurrentMonth counter).
  repStartDate: varchar("rep_start_date", { length: 10 }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => [
  index("idx_quotas_org_period").on(table.orgId, table.period),
  index("idx_quotas_plan").on(table.planId),
  // Legacy uniqueness contract, preserved EXACTLY but scoped to plan_id IS
  // NULL rows (the only rows the legacy PUT /api/quotas path ever writes)
  // this is the partial index the backward-compatibility guarantee depends
  // on: a legacy write can never collide with, or be blocked by, a
  // plan-scoped row.
  uniqueIndex("idx_quotas_org_period_owner")
    .on(table.orgId, table.period, table.ownerId)
    .where(sql`${table.planId} IS NULL`),
  // Plan-scoped uniqueness: one row per plan/period/owner/dimension. Coalesced
  // dimension columns so two NULL dimensions collide (matching Postgres unique
  // index semantics where NULL never collides) as "no sub-dimension" rather
  // than as distinct rows.
  uniqueIndex("idx_quotas_plan_period_owner_dimension")
    .on(
      table.planId,
      table.period,
      table.ownerId,
      sql`COALESCE(${table.dimensionType}, '')`,
      sql`COALESCE(${table.dimensionKey}, '')`
    )
    .where(sql`${table.planId} IS NOT NULL`),
]);

// ─── Saved Filter Sets ──────────────────────────────────────────
export const savedFilterSets = pgTable("saved_filter_sets", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  name: varchar("name", { length: 255 }).notNull(),
  filters: jsonb("filters").notNull().default([]), // Array of { field, op, value }
  scope: varchar("scope", { length: 30 }).notNull().default("global"), // "global" | "dashboard-specific"
  dashboardId: uuid("dashboard_id"),
  isShared: boolean("is_shared").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => [
  index("idx_filter_sets_org").on(table.orgId),
  index("idx_filter_sets_org_user").on(table.orgId, table.createdBy),
]);

// ─── Saved Views ────────────────────────────
// Module-scoped saved filter/column/sort presets, reusable across pages
// distinct from `savedFilterSets` above (which is filters-only, dashboard-
// scoped, no columns/sort/module concept). `filters` is the shared
// `FilterGroup` (src/lib/rules), the same condition-tree type used by
// segments/bookings/revenue-category classification, so a saved view's
// filter and a classification rule are literally the same shape. `visibility`
// is a private -> team -> org ladder; "private" (a saved view's only
// necessary default) is visible to its creator alone. `isDefault` marks at
// most one view per (org, module, createdBy) as the module's default
// enforced by the API layer, not a DB constraint, so a race merely leaves
// two defaults rather than failing a write. This table is purely additive:
// no existing page reads from it, so a zero-row org's pages behave exactly
// as before this table existed (see src/app/api/views/route.ts).
export const savedViews = pgTable("saved_views", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  module: varchar("module", { length: 100 }).notNull(), // e.g. "pipeline", "deals", "forecast"
  name: varchar("name", { length: 255 }).notNull(),
  filters: jsonb("filters").notNull().default({ match: "all", rules: [] }), // shared rules FilterGroup
  columns: jsonb("columns").notNull().default([]), // string[] of column keys, module-defined
  sort: jsonb("sort"), // { field: string, direction: "asc" | "desc" } | null
  visibility: varchar("visibility", { length: 20 }).notNull().default("private"), // "private" | "team" | "org"
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => [
  index("idx_saved_views_org_module").on(table.orgId, table.module),
  index("idx_saved_views_org_creator").on(table.orgId, table.createdBy),
]);

// ─── Segment Definitions ───────────────────────────────────────
// adds four nullable columns: objectType, rules, description,
// status. Every existing row has all four NULL and continues to classify via
// the legacy single field/operator/value fast path (see
// src/lib/analytics/segments.ts getEffectiveSegmentRules) — objectType NULL
// means "deals" (today's only object), rules NULL means "synthesize a
// FilterGroup from field/operator/value", status NULL means "active". `rules`
// reuses the shared rules module's `FilterGroup` (see src/lib/rules) so a
// compound-rule dimension is evaluated by the exact same engine as bookings/
// revenue-category classification rules, not a hand-rolled second tree.
export const segmentDefinitions = pgTable("segment_definitions", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  name: varchar("name", { length: 255 }).notNull(),
  type: varchar("type", { length: 20 }).notNull(), // "segment" | "territory" | org-defined dimension key
  field: varchar("field", { length: 255 }).notNull(), // legacy: HubSpot property to match
  operator: varchar("operator", { length: 20 }).notNull(), // legacy: "lt" | "gte" | "eq" | "between"
  value: varchar("value", { length: 255 }).notNull(), // legacy: threshold or match value; for "between" use "min:max"
  displayOrder: integer("display_order").notNull().default(0),
  color: varchar("color", { length: 20 }).notNull().default("#6366f1"),
  // NULL = "deals", matching every pre-existing row's only supported object.
  objectType: varchar("object_type", { length: 50 }),
  // NULL = synthesize from field/operator/value (legacy fast path). When set,
  // this FilterGroup is authoritative and field/operator/value are ignored.
  rules: jsonb("rules"),
  description: text("description"),
  // NULL = "active", matching every pre-existing row's implicit status.
  status: varchar("status", { length: 20 }),
  // Governance metadata. NULL `verified` = not verified
  // (today's implicit state for every row — no UI ever showed a "verified"
  // badge before this column existed). NULL `deprecated` = active/not
  // deprecated; a deprecated definition still classifies/executes/renders
  // identically, only gaining a UI badge — never filtered out of any query.
  verified: boolean("verified"),
  deprecated: boolean("deprecated"),
  // Additive client-side-only tag list. NULL/absent
  // resolves to `[]` at read time; tags never enter generated SQL or affect
  // classification — filtering by tag is a client-side list filter only.
  tags: jsonb("tags"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => [
  index("idx_segment_defs_org").on(table.orgId),
  index("idx_segment_defs_org_type").on(table.orgId, table.type),
]);

// ─── Metric Definitions ────────────────────
// Org-level KPI registry. `BUILTIN_METRICS` (src/lib/metrics/registry.ts)
// ships revenue/win_rate/weighted_pipeline for zero-row orgs; org rows here
// are merged UNDER those built-ins by `getEffectiveMetrics` (an org row with
// a built-in's key overrides it; any other key is additive). `definition` is
// a `{ objectType, aggregation: {field, function, alias}, filters }` shape
// executed through the existing recipe engine's `buildRecipeQuery` (see
// src/lib/metrics/registry.ts) rather than a hand-rolled aggregator.
// Archiving is soft (`status`), never a delete, so a metric referenced by an
// existing pipeline card or dashboard widget's `metricKey` never disappears.
export const metricDefinitions = pgTable("metric_definitions", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id),
  key: varchar("key", { length: 100 }).notNull(), // stable identifier, e.g. "revenue" | "my_custom_metric"
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  format: varchar("format", { length: 20 }).notNull().default("number"), // "number" | "currency" | "percent"
  objectType: varchar("object_type", { length: 50 }).notNull().default("deals"),
  definition: jsonb("definition").notNull(), // { aggregation: {field, function, alias}, filters: RecipeFilterGroup }
  status: varchar("status", { length: 20 }).notNull().default("active"), // "active" | "archived"
  // Governance metadata — see segmentDefinitions.verified
  // comment above for the identical NULL-resolves-to-inactive/not-deprecated
  // semantics. A deprecated metric still computes and renders, badge-only.
  verified: boolean("verified"),
  deprecated: boolean("deprecated"),
  // Additive client-side-only tag list — see segmentDefinitions.tags comment.
  tags: jsonb("tags"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => [
  index("idx_metric_defs_org").on(table.orgId),
  uniqueIndex("idx_metric_defs_org_key").on(table.orgId, table.key),
]);

// Re-export reports schema so it's included in the drizzle query builder
export { reports, reportSnapshots } from "./reports-schema";

// Re-export rev-rec schema
export { revRecSchedules, revRecPeriodLocks } from "./rev-rec-schema";

// Re-export forecast schema
export {
  forecastSegments,
  forecastRoles,
  forecastFieldMappings,
  forecastScenarios,
  forecastAssumptions,
  forecastPerformanceTargets,
  forecastStaffingPlans,
  forecastOutputs,
  forecastScenarioSnapshots,
  forecastSubmissions,
  forecastWeeklySnapshots,
  bookingsPeriodSnapshots,
  forecastDriverDefinitions,
  forecastDriverValues,
} from "./forecast-schema";

// Re-export renewals schema
export { dealRenewals } from "./renewals-schema";

// Re-export data quality schema
export { dataQualityChecks, dataQualityResults, automationAlerts, notifications, notificationEvents, notificationPreferences } from "./data-quality-schema";

// Re-export audit/security schema
export { auditLog, apiKeys } from "./audit-schema";

// ─── Org Config Revisions ─────────────────
// Append-only revision history for organizations.orgConfig sections, written
// inside the generic settings PUT (src/app/api/settings/section/[key]/route.ts)
// alongside logAuditEvent. The audit log remains the compliance record;
// revisions are the recovery mechanism (revert = a new validated revision,
// never a destructive rewrite of this table).
export const orgConfigRevisions = pgTable(
  "org_config_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    sectionKey: varchar("section_key", { length: 100 }).notNull(),
    config: jsonb("config").notNull(),
    version: integer("version").notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_org_config_revisions_org_section").on(table.orgId, table.sectionKey),
    index("idx_org_config_revisions_org_section_version").on(
      table.orgId,
      table.sectionKey,
      table.version
    ),
  ]
);

// Chart annotations — user-placed notes pinned to a date on a specific chart
// (page_slug + chart_key), rendered as markers. Read/written by
// /api/annotations. Scoped per org.
export const chartAnnotations = pgTable(
  "chart_annotations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    pageSlug: varchar("page_slug", { length: 100 }).notNull(),
    chartKey: varchar("chart_key", { length: 100 }).notNull(),
    annotationDate: date("annotation_date").notNull(),
    label: varchar("label", { length: 200 }).notNull(),
    description: text("description"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_chart_annotations_org_page_chart").on(
      table.orgId,
      table.pageSlug,
      table.chartKey
    ),
  ]
);

export const userPreferences = pgTable(
  "user_preferences",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    key: varchar("key", { length: 100 }).notNull(),
    value: jsonb("value"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_user_preferences_org_user_key").on(table.orgId, table.userId, table.key),
  ]
);
