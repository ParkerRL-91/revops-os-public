// RevOps OS Core Types

import type { FilterGroup as RulesFilterGroup } from "@/lib/rules";

export type UserRole = "admin" | "manager" | "viewer";

export type OrgPlan = "free" | "pro" | "enterprise";

export type SyncStatus = "idle" | "running" | "error";

export type DealStage = {
  id: string;
  label: string;
  displayOrder: number;
  probability: number;
  pipelineId: string;
};

export type Pipeline = {
  id: string;
  label: string;
  stages: DealStage[];
};

export type ForecastCategory =
  | "OMIT"
  | "PIPELINE"
  | "BEST_CASE"
  | "COMMIT"
  | "CLOSED";

export type ForecastMethod =
  | "weighted_pipeline"
  | "category_rollup"
  | "historical_win_rate"
  | "time_series"
  | "rep_override";

export type AlertChannel = "in_app" | "slack" | "email";

export type AlertType =
  | "deal_stuck"
  | "pipeline_drop"
  | "activity_drop"
  | "forecast_risk"
  | "close_date_pushed"
  | "high_value_deal"
  | "ticket_spike";

export type WidgetType =
  | "metric_card"
  | "chart"
  | "data_table"
  | "pivot_table"
  | "forecast_summary"
  | "goal_gauge"
  | "alert_feed"
  | "leaderboard";

export type ChartType =
  | "bar"
  | "line"
  | "area"
  | "pie"
  | "scatter"
  | "funnel"
  | "heatmap"
  | "waterfall"
  | "sankey";

export interface SchemaSnapshot {
  objects: string[];
  pipelines: Pipeline[];
  properties: Record<string, PropertyDefinition[]>;
  associations: AssociationDefinition[];
  owners: Owner[];
  accountInfo: Record<string, unknown>;
  discoveredAt: string;
}

export interface PropertyDefinition {
  name: string;
  label: string;
  type: string;
  fieldType: string;
  groupName: string;
  options?: { label: string; value: string }[];
}

export interface AssociationDefinition {
  fromObject: string;
  toObject: string;
  associationCategory: string;
  associationTypeId: number;
}

export interface Owner {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
}

export interface PropertyMapping {
  semanticKey: string;
  objectType: string;
  propertyName: string;
  confidence: "auto" | "manual";
}

export type JoinType = "LEFT" | "RIGHT" | "INNER" | "FULL";

export interface RecipeJoin {
  object: string;
  via: string;
  joinType: JoinType;
  alias?: string;
}

export interface RecipeField {
  object: string;
  property: string;
  alias: string;
  sqlFunction?: SqlFunction | null;
  sqlFunctionArgs?: string[];
}

export interface RecipeConfig {
  baseObject: string;
  joins: RecipeJoin[];
  fields: RecipeField[];
  computedFields: ComputedField[];
  filters: FilterGroup;
  groupBy: string[];
  orderBy: OrderByClause[];
  aggregations: RecipeAggregation[];
  having: FilterGroup | null;
  limit: number | null;
  schedule: RecipeSchedule | null;
  changeAlertThreshold: number | null;
  sqlMode?: boolean;
  rawSql?: string;
  /**
   * Group by a named dimension instead of/alongside a
   * raw property in `groupBy`: each bucket's `scope` is a shared rules-module
   * `FilterGroup` (see src/lib/rules — the same condition-tree type used by
   * segment/bookings/revenue-category classification), compiled into a SQL
   * `CASE WHEN ... END` expression evaluated in bucket order (first match
   * wins). Rows matching no bucket's scope fall into `fallbackLabel`.
   * Absent/undefined (every pre-existing RecipeConfig's implicit state):
   * `buildRecipeQuery` never adds this expression, so SQL is byte-identical
   * to before this field existed — see src/lib/recipes/engine.ts
   * buildSegmentByExpression and its guard test.
   */
  segmentBy?: RecipeSegmentBy | null;
  /**
   * Ratio columns computed from two aggregation outputs:
   * `numerator / denominator * multiplier`, rounded to `decimals`. Either side may be a list of aliases, multiplied together (sales velocity). The
   * denominator is another aggregation alias or a constant (`denominatorValue`,
   * e.g. a period target). A zero or empty denominator yields NULL. Absent on
   * every pre-existing config, so their SQL is unchanged. Not supported with
   * joins.
   */
  ratios?: RecipeRatio[];
}

export interface RecipeRatio {
  alias: string;
  numerator: string | string[];
  denominator?: string | string[];
  denominatorValue?: number;
  multiplier?: number;
  decimals?: number;
}

export interface RecipeSegmentByBucket {
  label: string;
  scope: RulesFilterGroup;
}

export interface RecipeSegmentBy {
  alias: string;
  buckets: RecipeSegmentByBucket[];
  fallbackLabel: string;
}

export interface RecipeAggregation {
  field: string;
  function: AggFunction;
  alias: string;
  distinct?: boolean;
  /**
   * Conditional aggregation: only rows matching this
   * filter group are aggregated (`AGG(...) FILTER (WHERE ...)`). Fields must be
   * on the base object; not supported with joins or in HAVING.
   */
  filter?: FilterGroup;
}

export interface ComputedField {
  alias: string;
  expression: string;
  sqlFunction: SqlFunction;
  args: ComputedFieldArg[];
}

export interface ComputedFieldArg {
  type: "field" | "literal" | "expression";
  value: string;
  object?: string;
}

export interface OrderByClause {
  field: string;
  direction: "ASC" | "DESC";
}

export interface RecipeSchedule {
  cron: string;
  enabled: boolean;
}

export type AggFunction =
  | "SUM"
  | "COUNT"
  | "COUNT_DISTINCT"
  | "AVG"
  | "MIN"
  | "MAX"
  | "MEDIAN"
  | "STDDEV"
  | "PERCENTILE_90";

export type SqlFunction =
  | "COALESCE"
  | "NULLIF"
  | "CAST"
  | "ROUND"
  | "FLOOR"
  | "CEIL"
  | "ABS"
  | "UPPER"
  | "LOWER"
  | "TRIM"
  | "LENGTH"
  | "CONCAT"
  | "SUBSTRING"
  | "REPLACE"
  | "LEFT_PAD"
  | "DATE_TRUNC"
  | "DATE_PART"
  | "DATE_DIFF"
  | "NOW"
  | "AGE"
  | "EXTRACT"
  | "TO_CHAR"
  | "CASE_WHEN"
  | "IF_NULL"
  | "GREATEST"
  | "LEAST";

export interface FilterGroup {
  operator: "AND" | "OR";
  rules: (FilterRule | FilterGroup)[];
}

export interface FilterRule {
  field: string;
  op: string;
  value: string | number | boolean;
}

export interface DashboardConfig {
  layout: DashboardLayoutItem[];
  widgets: DashboardWidget[];
}

export interface DashboardLayoutItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DashboardWidget {
  id: string;
  type: WidgetType;
  title: string;
  config: Record<string, unknown>;
}

export interface TenantContext {
  orgId: string;
  userId: string;
  hubId: string;
  role: UserRole;
  ownerHubspotId: string | null;
}

// ─── Subscription & Product Types ────────────────────────────────────

export type SubscriptionStatus =
  | "active"
  | "pending_renewal"
  | "renewed"
  | "churned"
  | "cancelled";

export type SubscriptionChangeType =
  | "renewal"
  | "upgrade"
  | "downgrade"
  | "cancellation"
  | "amendment";

export type SubscriptionChangeStatus = "pending" | "approved" | "rejected";

export type InvoiceStatus =
  | "scheduled"
  | "invoiced"
  | "paid"
  | "overdue"
  | "cancelled";

export type BillingFrequency = "annual" | "monthly" | "quarterly";

export interface SubscriptionProduct {
  id: string;
  name: string;
  sku: string | null;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  discount: number;
  discountPercent: number | null;
  startDate: string;
  endDate: string | null;
  termMonths: number | null;
  billingFrequency: BillingFrequency;
  status: string;
  productHubspotId: string | null;
}

export interface SubscriptionChangeDetail {
  productName: string;
  action: "added" | "removed" | "changed";
  oldQty?: number;
  newQty?: number;
  oldPrice?: number;
  newPrice?: number;
}

export interface InvoiceScheduleEntry {
  periodStart: string;
  periodEnd: string;
  amount: number;
  dueDate: string;
  status: InvoiceStatus;
}
