/**
 * The narrowing engine: goal -> at most three plain-English
 * questions -> ranked metric suggestions, plus a search across every metric.
 * Pure: readiness comes in as a map so ranking is testable.
 */
import { LINKED_METRICS, METRIC_TEMPLATES, getTemplate } from "./catalog";
import { GOALS, WINDOW_LABELS } from "./vocabulary";
import { reportTitle, windowsFor } from "./build";
import type { BreakdownId, GoalId, LinkedMetric, MetricTemplate, ReadinessStatus, WindowId } from "./types";

/** Focus tags (from the goal's focus options) to the templates that answer them, best first. */
export const FOCUS_TEMPLATES: Record<string, string[]> = {
  coverage: ["pipeline_coverage", "open_pipeline", "weighted_pipeline", "commit_pipeline"],
  pipeline: ["open_pipeline", "new_pipeline_created", "weighted_pipeline", "pipeline_coverage"],
  closing: ["closing_this_period", "commit_pipeline", "weighted_pipeline"],
  commit: ["commit_pipeline", "commit_accuracy"],
  won: ["bookings", "progress_to_target", "win_rate"],
  bookings: ["bookings", "new_business_bookings", "arr_won"],
  win_rate: ["win_rate", "win_rate_value"],
  conversion: ["win_rate", "stage_conversion", "created_to_won", "lifecycle_conversion"],
  stage: ["stage_conversion", "stuck_in_stage"],
  cycle: ["sales_cycle", "median_sales_cycle"],
  velocity: ["sales_velocity", "sales_cycle"],
  stale: ["stale_deals", "stuck_in_stage", "activities_per_deal"],
  stuck: ["stuck_in_stage"],
  slip: ["overdue_close_dates"],
  overdue: ["overdue_close_dates", "overdue_tasks"],
  activity: ["calls_logged", "meetings_logged", "activities_per_deal", "notes_logged", "tasks_completed", "emails_logged", "meeting_completion_rate", "avg_call_duration"],
  hygiene: ["missing_close_date", "missing_amount", "stale_deals", "overdue_close_dates", "deal_field_completeness"],
  arr: ["arr_won", "mrr_won", "avg_arr_per_deal"],
  mix: ["bookings_mix", "new_business_bookings", "expansion_bookings", "renewal_bookings"],
  new: ["new_business_bookings"],
  expansion: ["expansion_bookings"],
  deal_size: ["avg_deal_size", "median_deal_size", "avg_arr_per_deal"],
  discount: ["avg_discount", "avg_contract_term", "product_revenue"],
  retention: ["nrr", "grr", "renewal_rate"],
  renewal_due: ["renewals_due", "renewal_dates_upcoming", "renewal_bookings"],
  churn: ["churned_revenue", "renewal_rate", "grr"],
  customers: ["customer_count", "new_customers"],
  leads: ["new_contacts", "new_mqls", "new_sqls", "contact_database"],
  lifecycle: ["lifecycle_conversion", "new_mqls", "new_sqls", "contact_database"],
  attribution: ["marketing_sourced_share", "new_pipeline_created", "bookings", "created_to_won"],
  source: ["new_pipeline_created", "new_contacts"],
  missing: ["missing_close_date", "missing_amount", "deals_without_owner", "won_without_amount", "deals_without_contacts"],
  completeness: ["deal_field_completeness", "contact_field_completeness", "company_field_completeness"],
  forecast_accuracy: ["commit_accuracy"],
};

/** The "how do you want to see it" options, each a group of breakdowns. */
export const VIEW_OPTIONS: { id: string; label: string; breakdowns: BreakdownId[] }[] = [
  { id: "number", label: "One headline number", breakdowns: ["none"] },
  { id: "rep", label: "Compared across reps", breakdowns: ["rep"] },
  { id: "time", label: "As a trend over time", breakdowns: ["month", "quarter"] },
  { id: "stage", label: "Split by deal stage or pipeline", breakdowns: ["stage", "pipeline"] },
  { id: "source", label: "Split by source or campaign", breakdowns: ["source", "campaign"] },
  {
    id: "segment",
    label: "Split by segment, deal type or category",
    breakdowns: ["segment", "deal_type", "industry", "lifecycle", "lead_status", "product", "size_band", "forecast_category", "loss_reason", "billing_term", "call_direction", "meeting_outcome", "task_type"],
  },
];

export interface NarrowingInput {
  goal: GoalId;
  /** The goal's focus option id. */
  focus?: string;
  /** A VIEW_OPTIONS id. */
  view?: string;
  window?: WindowId;
}

export interface Suggestion {
  templateId: string;
  name: string;
  description: string;
  breakdown: BreakdownId;
  window: WindowId;
  status: ReadinessStatus;
  score: number;
}

export type ReadinessLookup = (templateId: string) => ReadinessStatus;

const STATUS_RANK: Record<ReadinessStatus, number> = { ready: 0, needs_answer: 1, unavailable: 2 };

/** The narrowing questions for a goal, in order. Never more than three. */
export function questionsFor(goal: GoalId): { id: "focus" | "view" | "window"; question: string; options: { id: string; label: string }[] }[] {
  const def = GOALS.find((g) => g.id === goal);
  if (!def) return [];
  const focusTemplates = new Set(templatesForGoal(goal).map((t) => t.id));
  const viewOptions = VIEW_OPTIONS.filter((v) =>
    [...focusTemplates].some((id) => getTemplate(id)?.breakdowns.some((b) => v.breakdowns.includes(b)))
  );
  return [
    { id: "focus", question: def.focus.question, options: def.focus.options.map((o) => ({ id: o.id, label: o.label })) },
    { id: "view", question: "How do you want to see it?", options: viewOptions.map((v) => ({ id: v.id, label: v.label })) },
    {
      id: "window",
      question: "Which period?",
      options: (["this_quarter", "last_quarter", "this_month", "this_year", "last_365_days", "next_90_days"] as WindowId[]).map((w) => ({ id: w, label: WINDOW_LABELS[w] })),
    },
  ];
}

/** Templates tagged with a goal, plus every template its focus options point to. */
export function templatesForGoal(goal: GoalId): MetricTemplate[] {
  const def = GOALS.find((g) => g.id === goal);
  const ids = new Set(METRIC_TEMPLATES.filter((t) => t.goals.includes(goal)).map((t) => t.id));
  for (const option of def?.focus.options ?? []) for (const tag of option.tags) for (const id of FOCUS_TEMPLATES[tag] ?? []) ids.add(id);
  return METRIC_TEMPLATES.filter((t) => ids.has(t.id));
}

function pickBreakdown(template: MetricTemplate, view?: string): { breakdown: BreakdownId; matched: boolean } {
  const option = VIEW_OPTIONS.find((v) => v.id === view);
  if (option) {
    const hit = option.breakdowns.find((b) => template.breakdowns.includes(b));
    if (hit) return { breakdown: hit, matched: true };
  }
  return { breakdown: template.breakdowns[0], matched: !option };
}

function pickWindow(template: MetricTemplate, window?: WindowId): WindowId {
  const allowed = windowsFor(template);
  if (allowed.length === 0) return "all_time";
  if (window && allowed.includes(window)) return window;
  return template.defaultWindow ?? allowed[0];
}

/** Ranked suggestions for the answers so far: Ready first, then Needs a quick answer, then Unavailable. */
export function suggestMetrics(input: NarrowingInput, readiness: ReadinessLookup, limit = 6): Suggestion[] {
  const def = GOALS.find((g) => g.id === input.goal);
  if (!def) return [];
  const focusOption = def.focus.options.find((o) => o.id === input.focus);
  const focusIds: string[] = [];
  for (const tag of focusOption?.tags ?? []) for (const id of FOCUS_TEMPLATES[tag] ?? []) if (!focusIds.includes(id)) focusIds.push(id);

  const candidates = focusOption ? focusIds.map((id) => getTemplate(id)).filter((t): t is MetricTemplate => !!t) : templatesForGoal(input.goal);
  const out: Suggestion[] = candidates.map((template) => {
    const { breakdown, matched } = pickBreakdown(template, input.view);
    const focusRank = focusIds.indexOf(template.id);
    const score =
      (focusRank >= 0 ? 20 - focusRank : 0) + (matched ? 5 : 0) + (template.goals.includes(input.goal) ? 2 : 0);
    return {
      templateId: template.id,
      name: template.name,
      description: template.description,
      breakdown,
      window: pickWindow(template, input.window),
      status: readiness(template.id),
      score,
    };
  });
  // A chosen view keeps only the metrics that can be shown that way, when any can.
  const option = VIEW_OPTIONS.find((v) => v.id === input.view);
  const fitting = option ? out.filter((s) => option.breakdowns.includes(s.breakdown)) : out;
  const list = fitting.length > 0 ? fitting : out;
  list.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || b.score - a.score || a.name.localeCompare(b.name));
  return list.slice(0, limit);
}

/** Linked metrics (existing pages) relevant to a goal. */
export function linkedForGoal(goal: GoalId): LinkedMetric[] {
  return LINKED_METRICS.filter((m) => m.goals.includes(goal));
}

const BREAKDOWN_WORDS: [RegExp, BreakdownId][] = [
  [/\b(rep|reps|owner|seller|salesperson|by person)\b/i, "rep"],
  [/\b(month|monthly|trend|over time)\b/i, "month"],
  [/\b(quarter|quarterly|qoq)\b/i, "quarter"],
  [/\bstage\b/i, "stage"],
  [/\bpipeline\b/i, "pipeline"],
  [/\bsource\b/i, "source"],
  [/\bcampaign\b/i, "campaign"],
  [/\b(segment|market|region)\b/i, "segment"],
  [/\b(deal type|new vs|renewal vs)\b/i, "deal_type"],
  [/\bindustry\b/i, "industry"],
  [/\bproduct\b/i, "product"],
  [/\bsize\b/i, "size_band"],
  [/\b(loss reason|why we lose)\b/i, "loss_reason"],
];

export interface SearchHit {
  templateId: string;
  name: string;
  description: string;
  breakdown: BreakdownId;
  title: string;
  score: number;
}

/** Search every metric by name, description and keywords; a breakdown word ("by rep") picks the breakdown. */
export function searchMetrics(query: string, limit = 12): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const tokens = q.split(/[^a-z0-9%]+/).filter((t) => t.length > 1 && !["by", "the", "of", "and", "per", "our", "my", "how", "what", "is", "are"].includes(t));
  const wanted = BREAKDOWN_WORDS.filter(([re]) => re.test(q)).map(([, b]) => b);
  const hits: SearchHit[] = [];
  for (const t of METRIC_TEMPLATES) {
    const name = t.name.toLowerCase();
    const keywords = t.keywords.join(" ").toLowerCase();
    const description = t.description.toLowerCase();
    let score = 0;
    if (name.includes(q)) score += 12;
    if (keywords.includes(q)) score += 8;
    for (const token of tokens) {
      if (name.includes(token)) score += 4;
      if (keywords.includes(token)) score += 3;
      if (description.includes(token)) score += 1;
    }
    if (score === 0) continue;
    const breakdown = wanted.find((b) => t.breakdowns.includes(b)) ?? t.breakdowns[0];
    if (wanted.length > 0 && t.breakdowns.includes(wanted[0])) score += 2;
    hits.push({ templateId: t.id, name: t.name, description: t.description, breakdown, title: reportTitle(t, breakdown), score });
  }
  hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return hits.slice(0, limit);
}

/** Every distinct report type the guide can reach: one per template and breakdown. */
export function reportTypes(): { templateId: string; breakdown: BreakdownId }[] {
  return METRIC_TEMPLATES.flatMap((t) => t.breakdowns.map((breakdown) => ({ templateId: t.id, breakdown })));
}
