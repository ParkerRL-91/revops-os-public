/**
 * Guided metrics: types shared by the catalog, the
 * narrowing engine, readiness checks, the API routes and the guide UI.
 *
 * A metric TEMPLATE is one measurable idea ("Win rate"). A REPORT TYPE is a
 * template with one breakdown ("Win rate by rep"); the time window and the
 * definition answers are parameters of a report type, not new types.
 */
import type { FilterGroup, FilterRule, RecipeAggregation, RecipeJoin, RecipeRatio } from "@/types";

export type MetricArea = "pipeline" | "revenue" | "marketing" | "data_quality";

export type GoalId =
  | "hit_number"
  | "deals_stuck"
  | "reps_help"
  | "revenue_trend"
  | "renewals"
  | "marketing_pipeline"
  | "trust_data";

export type ObjectType =
  | "deals"
  | "contacts"
  | "companies"
  | "calls"
  | "meetings"
  | "notes"
  | "tasks"
  | "emails"
  | "line_items";

export type Visualization = "number" | "trend" | "bar" | "table" | "funnel";

export type ColumnFormat =
  | "currency"
  | "count"
  | "percent"
  | "days"
  | "number"
  | "multiple"
  | "month"
  | "quarter"
  | "text"
  | "owner"
  | "stage"
  | "pipeline";

export interface ColumnDef {
  key: string;
  label: string;
  format: ColumnFormat;
}

export type BreakdownId =
  | "none"
  | "rep"
  | "pipeline"
  | "stage"
  | "source"
  | "deal_type"
  | "segment"
  | "month"
  | "quarter"
  | "forecast_category"
  | "lifecycle"
  | "lead_status"
  | "campaign"
  | "industry"
  | "loss_reason"
  | "size_band"
  | "call_direction"
  | "meeting_outcome"
  | "task_type"
  | "product"
  | "billing_term";

export type WindowId =
  | "all_time"
  | "this_month"
  | "last_month"
  | "this_quarter"
  | "last_quarter"
  | "this_year"
  | "last_year"
  | "last_30_days"
  | "last_90_days"
  | "last_365_days"
  | "next_30_days"
  | "next_90_days"
  | "next_180_days";

/** How a template's time window is chosen. */
export type WindowKind = "past" | "future" | "period" | "none";

/** Identifiers of the definition questions a template can ask (see params.ts). */
export type ParamId =
  | "pipeline"
  | "ownerProperty"
  | "dealTypeProperty"
  | "segmentProperty"
  | "renewalDateProperty"
  | "newValues"
  | "expansionValues"
  | "renewalValues"
  | "target"
  | "staleDays"
  | "lastActivityProperty"
  | "activeCustomerRule"
  | "marketingSources"
  | "convertedStage"
  | "dealField"
  | "contactField"
  | "companyField";

/** Every answer is stored as text (numbers and lists too) so a report row can hold it as JSON. */
export type Answers = Partial<Record<ParamId | "window" | "breakdown", string>>;

/** A property a template reads: a fixed HubSpot name, or one chosen by a question/mapping. */
export type PropRef = string | { param: ParamId };

export interface DataRequirement {
  object: ObjectType;
  /** Each entry must be populated on at least one record. A list means "the first populated one". */
  properties?: (PropRef | PropRef[])[];
  /** Plain-English name for messages ("Days to close"). Keyed by property name. */
  labels?: Record<string, string>;
  /** True when the requirement sums a HubSpot money field stored in each deal's currency. */
  dealCurrencyMoney?: boolean;
}

/** What a template's builder returns: the measure part of a recipe. The framework adds scope, window and breakdown. */
export interface MeasureSpec {
  filters: (FilterRule | FilterGroup)[];
  aggregations: RecipeAggregation[];
  ratios?: RecipeRatio[];
  /** The alias the headline number reads (number card, chart value). */
  primary: string;
  columns: ColumnDef[];
  /** Extra plain-English lines describing the filters, shown with the result. */
  definition: string[];
  /** Overrides the default visualization for this breakdown. */
  visualization?: Visualization;
  /** Joins (line item metrics read the deal they belong to). No ratios or filtered aggregations with joins. */
  joins?: RecipeJoin[];
}

export interface BuildContext {
  answers: Required<Pick<Answers, "window" | "breakdown">> & Answers;
  /** Resolve a property reference to a HubSpot property name ("" when unanswered). */
  prop(ref: PropRef): string;
  /** A list answer split into values. */
  list(param: ParamId): string[];
  /** A numeric answer, or null. */
  number(param: ParamId): number | null;
  /** The org's pipelines with ordered stages (for stage conversion). */
  pipelines: PipelineInfo[];
  /** Property names populated on each object (for stage-entered dates). */
  populated(object: ObjectType): Set<string>;
}

export interface MetricTemplate {
  id: string;
  name: string;
  /** One sentence: what the number is. */
  description: string;
  /** "Not sure? Here's what this means": how it is counted, in plain English. */
  help: string;
  area: MetricArea;
  goals: GoalId[];
  keywords: string[];
  object: ObjectType;
  /** Breakdowns offered; the first is the default. Each counts as one report type. */
  breakdowns: BreakdownId[];
  windowKind: WindowKind;
  /** Overrides the windows offered for the kind. */
  windows?: WindowId[];
  defaultWindow?: WindowId;
  /** The object the date property belongs to when it is not the base object (a joined deal). */
  dateObject?: ObjectType;
  /** List questions that must not be empty for this metric (for example expansion values for expansion bookings). */
  requiredLists?: ParamId[];
  /** The metric needs one specific pipeline (stage conversion reads that pipeline's stages). */
  specificPipeline?: boolean;
  /** The date the window applies to, and that month/quarter breakdowns group by. */
  dateProp?: PropRef;
  /** Definition questions this metric asks (beyond window and breakdown). */
  params: ParamId[];
  requirements: DataRequirement[];
  /** The headline value's format (drives widget formatting and preview). */
  format: ColumnFormat;
  /** Whether a breakdown's rows add up to the overall number (sums and counts do; ratios and averages do not). */
  additive: boolean;
  build(ctx: BuildContext): MeasureSpec;
  /** Requirements that depend on an answer (for example the active-customer rule). */
  dynamicRequirements?: (answers: Answers) => DataRequirement[];
  /** Breakdowns where only a table reads well (multi-column results). */
  visualization?: Partial<Record<BreakdownId, Visualization>>;
}

/** A metric that lives on an existing page because a recipe cannot read its tables (quotas, schedules, history). */
export interface LinkedMetric {
  id: string;
  name: string;
  description: string;
  help: string;
  area: MetricArea;
  goals: GoalId[];
  keywords: string[];
  href: string;
  pageLabel: string;
  /** Readiness inputs: what must exist for the page to show it. */
  needs: "quotas" | "forecast_submissions" | "line_items" | "deals";
}

export interface PipelineInfo {
  id: string;
  label: string;
  stages: { id: string; label: string; probability?: number }[];
}

export interface PropertyInfo {
  name: string;
  label: string;
  type: string;
}

/**
 * Everything readiness needs to know about an org, loaded once per request
 * (load-context.ts) and passed to pure functions so they are testable.
 */
export interface ReadinessContext {
  /** Synced record count per object type. */
  objectCounts: Partial<Record<string, number>>;
  /** Per object type: property name to the number of records where it is non-empty. */
  populated: Partial<Record<string, Record<string, number>>>;
  /** Known property definitions per object (schema snapshot), for pickers and labels. */
  properties: Partial<Record<string, PropertyInfo[]>>;
  pipelines: PipelineInfo[];
  /** Explicit forecast field mappings: model field to property name. */
  fieldMappings: Partial<Record<string, string>>;
  defaultPipeline: string;
  fiscalYearStartMonth: number;
  renewalDealTypeValue: string;
  /** Distinct deal currency codes on synced deals. */
  dealCurrencies: string[];
  /** The team quota (sum) for the current quarter, month and year when quotas exist. */
  quotaTargets: Partial<Record<"this_month" | "this_quarter" | "this_year", number>>;
  hasForecastSubmissions: boolean;
  hasQuotas: boolean;
  /** Distinct values for value-list questions, keyed by `${object}.${property}`. */
  values: Partial<Record<string, string[]>>;
}

export type ReadinessStatus = "ready" | "needs_answer" | "unavailable";

export interface MetricReadiness {
  status: ReadinessStatus;
  /** Why it is unavailable, in plain English. */
  reasons: string[];
  /** What to connect or sync to fix it. */
  fix?: { label: string; href: string };
  /** Questions that must be answered before it runs. */
  pendingParams: ParamId[];
  /** Partial-coverage notes ("Only 40% of deals have an amount"). */
  warnings: string[];
  /** Per breakdown: whether it can run, and why not. */
  breakdowns: Partial<Record<BreakdownId, { available: boolean; reason?: string; needs?: ParamId }>>;
  /** Suggested answers for this org (defaults resolved from data and settings). */
  suggested: Answers;
}
