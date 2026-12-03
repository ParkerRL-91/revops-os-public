/**
 * Guided metrics vocabulary: the goals the guide starts from, the
 * time windows and breakdowns it offers, all in plain English.
 */
import type { FilterRule } from "@/types";
import type { BreakdownId, ColumnFormat, GoalId, MetricArea, ObjectType, PropRef, WindowId, WindowKind } from "./types";

export interface GoalDef {
  id: GoalId;
  /** The question as the user would ask it. */
  label: string;
  /** One line under the goal card. */
  hint: string;
  /** The focus question asked first after this goal, with options that narrow by keyword tags. */
  focus: { question: string; options: { id: string; label: string; tags: string[] }[] };
}

export const GOALS: GoalDef[] = [
  {
    id: "hit_number",
    label: "Are we going to hit our number?",
    hint: "Pipeline, coverage against your target, what is closing this period and what you have already won.",
    focus: {
      question: "Which part of the number do you want to check?",
      options: [
        { id: "coverage", label: "Do we have enough pipeline?", tags: ["coverage", "pipeline"] },
        { id: "closing", label: "What is likely to close this period?", tags: ["closing", "commit"] },
        { id: "won", label: "What have we already won?", tags: ["won", "bookings"] },
        { id: "conversion", label: "How well do we convert?", tags: ["win_rate", "conversion"] },
      ],
    },
  },
  {
    id: "deals_stuck",
    label: "Where are deals getting stuck?",
    hint: "Stage conversion, deals that sit too long, close dates that slip and sales cycle length.",
    focus: {
      question: "What does stuck look like for you?",
      options: [
        { id: "stages", label: "Deals drop out between stages", tags: ["conversion", "stage"] },
        { id: "slow", label: "Deals take too long to close", tags: ["cycle", "velocity"] },
        { id: "stale", label: "Deals go quiet with no activity", tags: ["stale", "stuck"] },
        { id: "slip", label: "Close dates keep slipping", tags: ["slip", "overdue"] },
      ],
    },
  },
  {
    id: "reps_help",
    label: "Which reps need help?",
    hint: "Compare reps on pipeline, win rate, deal size, cycle length and activity.",
    focus: {
      question: "What do you want to compare across reps?",
      options: [
        { id: "results", label: "Results: wins and revenue", tags: ["won", "bookings", "win_rate"] },
        { id: "pipeline", label: "Pipeline they are carrying", tags: ["pipeline", "coverage"] },
        { id: "activity", label: "Activity: calls, meetings, follow-up", tags: ["activity"] },
        { id: "hygiene", label: "How well they keep the CRM up to date", tags: ["hygiene", "stale"] },
      ],
    },
  },
  {
    id: "revenue_trend",
    label: "Is revenue growing or shrinking?",
    hint: "Bookings over time, ARR and MRR, new versus expansion versus renewal, and deal size.",
    focus: {
      question: "Which kind of revenue?",
      options: [
        { id: "bookings", label: "Everything we booked (won deals)", tags: ["bookings", "won"] },
        { id: "recurring", label: "Recurring revenue (ARR or MRR)", tags: ["arr"] },
        { id: "mix", label: "New versus expansion versus renewal", tags: ["mix", "new", "expansion"] },
        { id: "size", label: "Deal size and pricing", tags: ["deal_size", "discount"] },
      ],
    },
  },
  {
    id: "renewals",
    label: "Are customers renewing?",
    hint: "Renewal rate, churn, NRR and GRR, renewals coming up and customer counts.",
    focus: {
      question: "What do you want to know about customers?",
      options: [
        { id: "retention", label: "How much revenue we keep (NRR, GRR)", tags: ["retention"] },
        { id: "upcoming", label: "Which renewals are coming up", tags: ["renewal_due"] },
        { id: "churn", label: "What we lost (churn)", tags: ["churn"] },
        { id: "customers", label: "How many customers we have", tags: ["customers"] },
      ],
    },
  },
  {
    id: "marketing_pipeline",
    label: "Is marketing creating pipeline?",
    hint: "New contacts and leads, lifecycle conversion, pipeline and wins by source or campaign.",
    focus: {
      question: "Which part of the funnel?",
      options: [
        { id: "volume", label: "How many new leads and contacts", tags: ["leads"] },
        { id: "conversion", label: "How leads convert through lifecycle stages", tags: ["lifecycle"] },
        { id: "attribution", label: "Which sources and campaigns create pipeline and wins", tags: ["attribution", "source"] },
        { id: "activity", label: "Sales follow-up on leads (calls, meetings, emails)", tags: ["activity"] },
      ],
    },
  },
  {
    id: "trust_data",
    label: "Can I trust my CRM data?",
    hint: "Missing close dates and amounts, stale deals, missing owners and field completeness.",
    focus: {
      question: "What worries you most?",
      options: [
        { id: "missing", label: "Missing values (close dates, amounts, owners)", tags: ["missing"] },
        { id: "stale", label: "Out-of-date deals", tags: ["stale", "overdue"] },
        { id: "complete", label: "How complete a field is", tags: ["completeness"] },
        { id: "forecast", label: "Whether forecast calls come true", tags: ["forecast_accuracy", "commit"] },
      ],
    },
  },
];

export const AREA_LABELS: Record<MetricArea, string> = {
  pipeline: "Pipeline and sales performance",
  revenue: "Revenue and retention",
  marketing: "Marketing and activity",
  data_quality: "Forecast and data quality",
};

// ─── Time windows ───────────────────────────────────────────────

export const WINDOW_LABELS: Record<WindowId, string> = {
  all_time: "All time",
  this_month: "This month",
  last_month: "Last month",
  this_quarter: "This quarter",
  last_quarter: "Last quarter",
  this_year: "This year",
  last_year: "Last year",
  last_30_days: "The last 30 days",
  last_90_days: "The last 90 days",
  last_365_days: "The last 12 months",
  next_30_days: "The next 30 days",
  next_90_days: "The next 90 days",
  next_180_days: "The next 6 months",
};

export const WINDOWS_BY_KIND: Record<WindowKind, WindowId[]> = {
  past: ["this_quarter", "last_quarter", "this_month", "last_month", "this_year", "last_year", "last_90_days", "last_365_days", "all_time"],
  future: ["next_30_days", "next_90_days", "next_180_days", "this_month", "this_quarter", "this_year"],
  period: ["this_quarter", "this_month", "this_year"],
  none: [],
};

/** The recipe filter rule for a window on a date property; quarters and years follow the fiscal year. */
export function windowRule(field: string, window: WindowId, fiscalYearStartMonth: number): FilterRule | null {
  const fiscal = fiscalYearStartMonth > 1 && fiscalYearStartMonth <= 12 ? String(fiscalYearStartMonth) : "";
  switch (window) {
    case "all_time":
      return null;
    case "this_month":
    case "last_month":
      return { field, op: window, value: "" };
    case "this_quarter":
    case "last_quarter":
    case "this_year":
    case "last_year":
      return { field, op: window, value: fiscal };
    case "last_30_days":
      return { field, op: "in_last_days", value: "30" };
    case "last_90_days":
      return { field, op: "in_last_days", value: "90" };
    case "last_365_days":
      return { field, op: "in_last_days", value: "365" };
    case "next_30_days":
      return { field, op: "in_next_days", value: "30" };
    case "next_90_days":
      return { field, op: "in_next_days", value: "90" };
    case "next_180_days":
      return { field, op: "in_next_days", value: "180" };
  }
}

// ─── Breakdowns ─────────────────────────────────────────────────

export interface BreakdownDef {
  id: BreakdownId;
  /** "By rep" */
  label: string;
  /** Column header: "Rep" */
  column: string;
  format: ColumnFormat;
  /** How the breakdown is computed: a property group-by, a date period, or amount bands. */
  kind: "property" | "period" | "bands";
  /** The property per object type (property breakdowns). */
  property?: Partial<Record<ObjectType, PropRef>>;
}

export const BREAKDOWNS: Record<BreakdownId, BreakdownDef> = {
  none: { id: "none", label: "One overall number", column: "", format: "text", kind: "property" },
  rep: {
    id: "rep",
    label: "By rep",
    column: "Rep",
    format: "owner",
    kind: "property",
    property: {
      deals: { param: "ownerProperty" },
      contacts: "hubspot_owner_id",
      companies: "hubspot_owner_id",
      calls: "hubspot_owner_id",
      meetings: "hubspot_owner_id",
      notes: "hubspot_owner_id",
      tasks: "hubspot_owner_id",
      emails: "hubspot_owner_id",
    },
  },
  pipeline: { id: "pipeline", label: "By pipeline", column: "Pipeline", format: "pipeline", kind: "property", property: { deals: "pipeline" } },
  stage: { id: "stage", label: "By deal stage", column: "Stage", format: "stage", kind: "property", property: { deals: "dealstage" } },
  source: {
    id: "source",
    label: "By original source",
    column: "Source",
    format: "text",
    kind: "property",
    property: { deals: "hs_analytics_source", contacts: "hs_analytics_source" },
  },
  deal_type: { id: "deal_type", label: "By deal type", column: "Deal type", format: "text", kind: "property", property: { deals: { param: "dealTypeProperty" } } },
  segment: { id: "segment", label: "By segment or market", column: "Segment", format: "text", kind: "property", property: { deals: { param: "segmentProperty" } } },
  month: { id: "month", label: "By month", column: "Month", format: "month", kind: "period" },
  quarter: { id: "quarter", label: "By quarter", column: "Quarter", format: "quarter", kind: "period" },
  forecast_category: {
    id: "forecast_category",
    label: "By forecast category",
    column: "Forecast category",
    format: "text",
    kind: "property",
    property: { deals: "hs_forecast_category" },
  },
  lifecycle: {
    id: "lifecycle",
    label: "By lifecycle stage",
    column: "Lifecycle stage",
    format: "text",
    kind: "property",
    property: { contacts: "lifecyclestage", companies: "lifecyclestage" },
  },
  lead_status: { id: "lead_status", label: "By lead status", column: "Lead status", format: "text", kind: "property", property: { contacts: "hs_lead_status" } },
  campaign: {
    id: "campaign",
    label: "By campaign",
    column: "Campaign",
    format: "text",
    kind: "property",
    property: { deals: "hs_campaign", contacts: "hs_analytics_first_touch_converting_campaign" },
  },
  industry: { id: "industry", label: "By industry", column: "Industry", format: "text", kind: "property", property: { companies: "industry" } },
  loss_reason: { id: "loss_reason", label: "By loss reason", column: "Loss reason", format: "text", kind: "property", property: { deals: "closed_lost_reason" } },
  size_band: { id: "size_band", label: "By deal size band", column: "Deal size", format: "text", kind: "bands" },
  call_direction: { id: "call_direction", label: "By direction (inbound or outbound)", column: "Direction", format: "text", kind: "property", property: { calls: "hs_call_direction" } },
  meeting_outcome: { id: "meeting_outcome", label: "By meeting outcome", column: "Outcome", format: "text", kind: "property", property: { meetings: "hs_meeting_outcome" } },
  task_type: { id: "task_type", label: "By task type", column: "Task type", format: "text", kind: "property", property: { tasks: "hs_task_type" } },
  product: { id: "product", label: "By product", column: "Product", format: "text", kind: "property", property: { line_items: "name" } },
  billing_term: {
    id: "billing_term",
    label: "By billing term",
    column: "Billing term",
    format: "text",
    kind: "property",
    property: { line_items: "hs_recurring_billing_period" },
  },
};

/** Deal size bands for the size-band breakdown (deal amount, in each deal's currency). */
export const SIZE_BANDS = [
  { label: "Under 10K", max: 10000 },
  { label: "10K to 50K", min: 10000, max: 50000 },
  { label: "50K to 100K", min: 50000, max: 100000 },
  { label: "100K and over", min: 100000 },
];

export const OBJECT_LABELS: Record<ObjectType, { one: string; many: string }> = {
  deals: { one: "deal", many: "deals" },
  contacts: { one: "contact", many: "contacts" },
  companies: { one: "company", many: "companies" },
  calls: { one: "call", many: "calls" },
  meetings: { one: "meeting", many: "meetings" },
  notes: { one: "note", many: "notes" },
  tasks: { one: "task", many: "tasks" },
  emails: { one: "email", many: "emails" },
  line_items: { one: "line item", many: "line items" },
};

/** Plain-English labels for HubSpot properties the catalog reads, used in readiness messages. */
export const PROPERTY_LABELS: Record<string, string> = {
  amount: "Amount",
  closedate: "Close date",
  createdate: "Create date",
  dealstage: "Deal stage",
  pipeline: "Pipeline",
  hubspot_owner_id: "Owner",
  hs_is_closed: "Is closed",
  hs_is_closed_won: "Is closed won",
  days_to_close: "Days to close",
  hs_arr: "Annual recurring revenue (ARR)",
  hs_mrr: "Monthly recurring revenue (MRR)",
  hs_acv: "Annual contract value (ACV)",
  hs_forecast_category: "Forecast category",
  hs_manual_forecast_category: "Forecast category (set by the rep)",
  hs_projected_amount_in_home_currency: "Weighted amount (home currency)",
  hs_analytics_source: "Original source",
  hs_campaign: "Campaign",
  hs_analytics_first_touch_converting_campaign: "First converting campaign",
  closed_lost_reason: "Closed lost reason",
  num_associated_contacts: "Number of associated contacts",
  num_notes: "Number of sales activities",
  hs_v2_date_entered_current_stage: "Date entered current stage",
  lifecyclestage: "Lifecycle stage",
  hs_lead_status: "Lead status",
  hs_lifecyclestage_marketingqualifiedlead_date: "Became a marketing qualified lead date",
  hs_lifecyclestage_salesqualifiedlead_date: "Became a sales qualified lead date",
  hs_lifecyclestage_customer_date: "Became a customer date",
  hs_analytics_num_visits: "Number of website visits",
  industry: "Industry",
  hs_timestamp: "Activity date",
  hs_call_duration: "Call duration",
  hs_call_direction: "Call direction",
  hs_meeting_outcome: "Meeting outcome",
  hs_task_status: "Task status",
  hs_task_type: "Task type",
  hs_recurring_billing_period: "Billing term",
  hs_term_in_months: "Term in months",
  hs_discount_percentage: "Discount percentage",
  name: "Name",
  email: "Email",
  domain: "Company domain",
  hs_lastmodifieddate: "Last modified date",
  notes_last_updated: "Last activity date",
  hs_last_sales_activity_timestamp: "Last sales activity date",
};

export function propertyLabel(name: string): string {
  return PROPERTY_LABELS[name] ?? name.replace(/^hs_/, "").replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}
