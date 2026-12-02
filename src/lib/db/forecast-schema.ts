import {
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
  integer,
  boolean,
  jsonb,
  real,
  uniqueIndex,
  index,
  foreignKey,
} from "drizzle-orm/pg-core";
import { organizations, users } from "./schema";

// ─── Market Segments ────────────────────────────────────────────

export const forecastSegments = pgTable(
  "forecast_segments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    key: varchar("key", { length: 50 }).notNull(),
    displayName: varchar("display_name", { length: 100 }).notNull(),
    color: varchar("color", { length: 20 }).default("#6366f1"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_forecast_segments_org_key").on(table.orgId, table.key),
    index("idx_forecast_segments_org").on(table.orgId),
  ]
);

// ─── Sales Role Definitions ────────────────────────────────────

export const forecastRoles = pgTable(
  "forecast_roles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    key: varchar("key", { length: 50 }).notNull(),
    displayName: varchar("display_name", { length: 100 }).notNull(),
    roleType: varchar("role_type", { length: 20 }).notNull().default("seller"), // seller, support, other
    sortOrder: integer("sort_order").notNull().default(0),
    // Per-role ramp/cost overrides. Nullable — null (every
    // pre-existing row) means "use the org policy default": rampSchedule falls
    // back to `orgConfig.forecast.policy.staffing.hireRampFactors` (today's
    // [0, 0.5, 1.0] = 0/50/100%), monthlyCost falls back to
    // `orgConfig.forecast.policy.headcount.roleCosts[key ?? "default"]` (today's
    // DEFAULT_ROLE_COSTS). A non-null rampSchedule is a JSON array of 0-1 ramp
    // factors indexed by months-since-hire (same shape/semantics as
    // hireRampFactors — see computeRampedHeadcount in forecasted.ts and
    // computeMonthlyProjection in headcount.ts, both of which now resolve a
    // per-role override before falling back to the org policy array).
    rampSchedule: jsonb("ramp_schedule").$type<number[] | null>(),
    monthlyCost: real("monthly_cost"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_forecast_roles_org_key").on(table.orgId, table.key),
    index("idx_forecast_roles_org").on(table.orgId),
  ]
);

// ─── Field Mappings ─────────────────────────────────────────────

export const forecastFieldMappings = pgTable(
  "forecast_field_mappings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    modelField: varchar("model_field", { length: 50 }).notNull(),
    crmObjectType: varchar("crm_object_type", { length: 50 }).notNull(), // deals, line_items, companies
    crmPropertyName: varchar("crm_property_name", { length: 255 }).notNull(),
    transformExpression: text("transform_expression"), // e.g. "Number(value) / 12"
    isRequired: boolean("is_required").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_forecast_field_mappings_org_field").on(
      table.orgId,
      table.modelField
    ),
    index("idx_forecast_field_mappings_org").on(table.orgId),
  ]
);

// ─── Scenarios ──────────────────────────────────────────────────

export const forecastScenarios = pgTable(
  "forecast_scenarios",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    status: varchar("status", { length: 20 }).notNull().default("draft"), // draft, active, archived
    isBaseline: boolean("is_baseline").notNull().default(false),
    // Per-scenario contracted-NRR override. Nullable
    // null (the default for every existing row) means "no override", so the
    // orchestrator falls through to orgConfig.forecast.contractedNrr, then
    // the legacy global app_config.contracted_nrr row, then 1.0. See
    // src/lib/forecast/policy.ts's getEffectiveContractedNrr.
    contractedNrr: real("contracted_nrr"),
    // Named seasonality curve key, looked up in
    // orgConfig.forecast.seasonalityCurves. Nullable — null (every existing
    // row) means flat weights, i.e. today's unphased arithmetic, applied by
    // no consumer at all (the forecasted/pipeline engines only apply a curve
    // when this column resolves to a known, non-flat curve). See
    // src/lib/forecast/drivers.ts's resolveSeasonalityWeights.
    seasonalityCurve: varchar("seasonality_curve", { length: 50 }),
    lastComputedAt: timestamp("last_computed_at"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_forecast_scenarios_org").on(table.orgId),
    index("idx_forecast_scenarios_org_baseline").on(
      table.orgId,
      table.isBaseline
    ),
  ]
);

// ─── Assumptions (per-scenario, per-segment) ────────────────────

export const forecastAssumptions = pgTable(
  "forecast_assumptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scenarioId: uuid("scenario_id")
      .notNull()
      .references(() => forecastScenarios.id, { onDelete: "cascade" }),
    segmentKey: varchar("segment_key", { length: 50 }).notNull(),
    winRate: real("win_rate").notNull().default(0.3),
    avgDealSize: real("avg_deal_size").notNull().default(90000),
    avgARR: real("avg_arr").notNull().default(75000),
    avgServiceRevenue: real("avg_service_revenue").notNull().default(15000),
    timeToClose: integer("time_to_close").notNull().default(12), // months
    timeToCloseAdjusted: integer("time_to_close_adjusted").notNull().default(14),
    nrr: real("nrr").notNull().default(1.0), // 1.0 = 100% retention
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_forecast_assumptions_scenario_segment").on(
      table.scenarioId,
      table.segmentKey
    ),
    index("idx_forecast_assumptions_scenario").on(table.scenarioId),
  ]
);

// ─── Performance Targets (per-scenario, per-role × segment) ────

export const forecastPerformanceTargets = pgTable(
  "forecast_performance_targets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // FK named explicitly (not inline .references) — the auto-generated name
    // exceeds Postgres's 63-char identifier limit, so Postgres silently
    // truncated it and `drizzle-kit push` saw perpetual drift.
    scenarioId: uuid("scenario_id").notNull(),
    roleKey: varchar("role_key", { length: 50 }).notNull(),
    segmentKey: varchar("segment_key", { length: 50 }).notNull(),
    dealsPerMonth: real("deals_per_month").notNull().default(1),
    customersManaged: integer("customers_managed"), // for CS roles
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.scenarioId],
      foreignColumns: [forecastScenarios.id],
      name: "fpt_scenario_id_fk",
    }).onDelete("cascade"),
    uniqueIndex("idx_forecast_perf_targets_scenario_role_segment").on(
      table.scenarioId,
      table.roleKey,
      table.segmentKey
    ),
    index("idx_forecast_perf_targets_scenario").on(table.scenarioId),
  ]
);

// ─── Staffing Plans (per-scenario, per-role × segment) ──────────

export const forecastStaffingPlans = pgTable(
  "forecast_staffing_plans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scenarioId: uuid("scenario_id")
      .notNull()
      .references(() => forecastScenarios.id, { onDelete: "cascade" }),
    roleKey: varchar("role_key", { length: 50 }).notNull(),
    segmentKey: varchar("segment_key", { length: 50 }).notNull(),
    headcountByMonth: jsonb("headcount_by_month").notNull().default({}), // { "2026-01": 2, "2026-02": 3, ... }
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_forecast_staffing_scenario_role_segment").on(
      table.scenarioId,
      table.roleKey,
      table.segmentKey
    ),
    index("idx_forecast_staffing_scenario").on(table.scenarioId),
  ]
);

// ─── Computed Outputs (per-scenario, per-month) ─────────────────

export const forecastOutputs = pgTable(
  "forecast_outputs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scenarioId: uuid("scenario_id")
      .notNull()
      .references(() => forecastScenarios.id, { onDelete: "cascade" }),
    periodMonth: varchar("period_month", { length: 7 }).notNull(), // "2026-01"
    segmentKey: varchar("segment_key", { length: 50 }).notNull(), // market or "_total"
    // Revenue
    revenueSoftware: real("revenue_software").notNull().default(0),
    revenueServices: real("revenue_services").notNull().default(0),
    revenueContracted: real("revenue_contracted").notNull().default(0),
    revenuePipeline: real("revenue_pipeline").notNull().default(0),
    revenueForecasted: real("revenue_forecasted").notNull().default(0),
    revenueTotal: real("revenue_total").notNull().default(0),
    // ARR
    arrContracted: real("arr_contracted").notNull().default(0),
    arrPipelineNew: real("arr_pipeline_new").notNull().default(0),
    arrPipelineCumulative: real("arr_pipeline_cumulative").notNull().default(0),
    arrForecasted: real("arr_forecasted").notNull().default(0),
    arrNrrChange: real("arr_nrr_change").notNull().default(0),
    arrTotal: real("arr_total").notNull().default(0),
    // Bookings
    bookingsSoftware: real("bookings_software").notNull().default(0),
    bookingsServices: real("bookings_services").notNull().default(0),
    bookingsTotal: real("bookings_total").notNull().default(0),
    // Pipeline
    pipelineSoftware: real("pipeline_software").notNull().default(0),
    pipelineServices: real("pipeline_services").notNull().default(0),
    pipelineTotal: real("pipeline_total").notNull().default(0),
    // Cash
    cashContracted: real("cash_contracted").notNull().default(0),
    cashPipelineRenewal: real("cash_pipeline_renewal").notNull().default(0),
    cashPipelineNewBusiness: real("cash_pipeline_new_business").notNull().default(0),
    cashForecasted: real("cash_forecasted").notNull().default(0),
    cashTotal: real("cash_total").notNull().default(0),
    // Customers
    totalCustomers: integer("total_customers").notNull().default(0),
    newCustomers: integer("new_customers").notNull().default(0),
    // Deals
    dealCount: integer("deal_count").notNull().default(0),
    // Meta
    computedAt: timestamp("computed_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_forecast_outputs_scenario_month_segment").on(
      table.scenarioId,
      table.periodMonth,
      table.segmentKey
    ),
    index("idx_forecast_outputs_scenario").on(table.scenarioId),
    index("idx_forecast_outputs_scenario_month").on(
      table.scenarioId,
      table.periodMonth
    ),
  ]
);

// ─── Forecast Submissions (rep + manager overrides) ────────────

export const forecastSubmissions = pgTable(
  "forecast_submissions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    scenarioId: uuid("scenario_id")
      .notNull()
      .references(() => forecastScenarios.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    period: varchar("period", { length: 10 }).notNull(), // "2026-Q1" or "2026-03"
    forecastCategory: varchar("forecast_category", { length: 20 }).notNull(), // COMMIT | BEST_CASE | PIPELINE
    submittedAmount: real("submitted_amount").notNull(),
    overrideAmount: real("override_amount"),
    overrideBy: uuid("override_by").references(() => users.id),
    overrideReason: text("override_reason"),
    submittedAt: timestamp("submitted_at").notNull().defaultNow(),
    overriddenAt: timestamp("overridden_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_forecast_submissions_unique").on(
      table.scenarioId,
      table.userId,
      table.period,
      table.forecastCategory
    ),
    index("idx_forecast_submissions_scenario_period").on(
      table.scenarioId,
      table.period
    ),
    index("idx_forecast_submissions_org").on(table.orgId),
  ]
);

// ─── Weekly Forecast Snapshots (trending) ──────────────────────

export const forecastWeeklySnapshots = pgTable(
  "forecast_weekly_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    scenarioId: uuid("scenario_id")
      .notNull()
      .references(() => forecastScenarios.id, { onDelete: "cascade" }),
    period: varchar("period", { length: 10 }).notNull(), // "2026-Q1"
    weekNumber: integer("week_number").notNull(), // 1-13
    weekStartDate: varchar("week_start_date", { length: 10 }).notNull(), // "2026-01-06"
    submittedTotal: real("submitted_total").notNull().default(0),
    overriddenTotal: real("overridden_total").notNull().default(0),
    weightedPipelineTotal: real("weighted_pipeline_total").notNull().default(0),
    categoryBreakdown: jsonb("category_breakdown").notNull().default({}),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_forecast_weekly_snapshots_unique").on(
      table.scenarioId,
      table.period,
      table.weekNumber
    ),
    index("idx_forecast_weekly_snapshots_scenario_period").on(
      table.scenarioId,
      table.period
    ),
  ]
);

// ─── Scenario Snapshots (versioning) ────────────────────────────

export const forecastScenarioSnapshots = pgTable(
  "forecast_scenario_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    // FK named explicitly — auto name exceeds Postgres's 63-char limit.
    scenarioId: uuid("scenario_id").notNull(),
    label: varchar("label", { length: 255 }),
    assumptions: jsonb("assumptions").notNull(), // full snapshot of assumptions
    staffingPlans: jsonb("staffing_plans").notNull(), // full snapshot of staffing
    performanceTargets: jsonb("performance_targets").notNull(),
    outputs: jsonb("outputs").notNull(), // full snapshot of computed outputs
    // Custom driver values + the scenario's selected seasonality curve at
    // snapshot time, as { driverValues: [...],
    // seasonalityCurve: string | null }. Nullable — every pre-existing
    // snapshot row has this as null and reads fine (see
    // snapshot-compare.ts, which never assumes this key is present).
    driversAndCurve: jsonb("drivers_and_curve"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.scenarioId],
      foreignColumns: [forecastScenarios.id],
      name: "fss_scenario_id_fk",
    }).onDelete("cascade"),
    index("idx_forecast_snapshots_scenario").on(table.scenarioId),
  ]
);

// ─── Custom Driver Definitions ─────────────
// An org-defined lever (e.g. "expansion_rate", "partner_sourced_pct") that a
// custom metric formula can reference by `key`, alongside the 7 system
// drivers (winRate, avgDealSize, avgARR, avgServiceRevenue, timeToClose,
// timeToCloseAdjusted, nrr) that continue to read/write
// `forecast_assumptions` completely unchanged — see src/lib/forecast/
// drivers.ts's resolver, which merges system + custom drivers into one map
// without touching forecast_assumptions at all. Archived (never deleted) so
// a formula or historical value referencing a since-removed driver keeps
// resolving. `defaultValue` is what a scenario/segment gets when no
// forecast_driver_values row exists for it yet.
export const forecastDriverDefinitions = pgTable(
  "forecast_driver_definitions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    key: varchar("key", { length: 50 }).notNull(),
    label: varchar("label", { length: 255 }).notNull(),
    defaultValue: real("default_value").notNull().default(0),
    archived: boolean("archived").notNull().default(false),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("idx_forecast_driver_definitions_org_key").on(table.orgId, table.key),
    index("idx_forecast_driver_definitions_org").on(table.orgId),
  ]
);

// ─── Custom Driver Values (per-scenario, per-segment) ───────────
// One row per (scenario, driver, segment); `segmentKey` "_all" scopes a
// value to every segment of the scenario when no segment-specific row
// exists, mirroring forecastStaffingPlans' "_all" convention. Absent a row,
// the resolver falls back to the driver definition's `defaultValue`.
export const forecastDriverValues = pgTable(
  "forecast_driver_values",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    scenarioId: uuid("scenario_id")
      .notNull()
      .references(() => forecastScenarios.id, { onDelete: "cascade" }),
    // FK named explicitly — auto name exceeds Postgres's 63-char limit.
    // (scenarioId's auto name is 59 chars, under the limit, so it stays inline.)
    driverId: uuid("driver_id").notNull(),
    segmentKey: varchar("segment_key", { length: 50 }).notNull().default("_all"),
    value: real("value").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.driverId],
      foreignColumns: [forecastDriverDefinitions.id],
      name: "fdv_driver_id_fk",
    }).onDelete("cascade"),
    uniqueIndex("idx_forecast_driver_values_scenario_driver_segment").on(
      table.scenarioId,
      table.driverId,
      table.segmentKey
    ),
    index("idx_forecast_driver_values_scenario").on(table.scenarioId),
  ]
);

// ─── Bookings Period Snapshots (freeze) ─────────────────────────
// An admin "freeze" action for a period ("2026-01")
// captures the org's bookings totals (by booking type / market segment, per
// orgConfig.bookingsConfig) and the contributing deal IDs at that instant.
// Purely additive: a period with no frozen snapshot has zero rows here and
// every existing bookings surface computes live exactly as before this
// table existed. Freezing is append-only and versioned (never an UPDATE)
// re-freezing the same period inserts a new, higher `version` row rather
// than overwriting the prior one, so a live-vs-frozen delta report can
// always diff against "the latest frozen version" while still preserving
// the full freeze history for audit.
export const bookingsPeriodSnapshots = pgTable(
  "bookings_period_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id),
    period: varchar("period", { length: 7 }).notNull(), // "YYYY-MM"
    version: integer("version").notNull().default(1),
    // Array of { typeId, segment, total }, one entry per (booking type,
    // market segment) combination present in the period at freeze time.
    totals: jsonb("totals").notNull().default([]),
    // Hubspot deal IDs contributing to `totals`, for drill-down/audit.
    dealIds: jsonb("deal_ids").notNull().default([]),
    frozenBy: uuid("frozen_by").references(() => users.id),
    frozenAt: timestamp("frozen_at").notNull().defaultNow(),
  },
  (table) => [
    index("idx_bookings_period_snapshots_org_period").on(table.orgId, table.period),
    uniqueIndex("idx_bookings_period_snapshots_org_period_version").on(
      table.orgId,
      table.period,
      table.version
    ),
  ]
);
