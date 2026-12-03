/**
 * Turns a metric template + the user's answers + the org's context into a
 * RecipeConfig the recipe engine runs. The template
 * supplies the measure (aggregations, ratios, measure filters); this module
 * adds the pipeline scope, the time window and the breakdown, and derives the
 * title, the plain-English definition, the result columns and the dashboard
 * widget.
 */
import type { ComputedField, FilterGroup, FilterRule, OrderByClause, RecipeConfig, RecipeSegmentBy } from "@/types";
import { PARAMS } from "./params";
import { BREAKDOWNS, SIZE_BANDS, WINDOW_LABELS, WINDOWS_BY_KIND, windowRule, propertyLabel } from "./vocabulary";
import type {
  Answers,
  BreakdownId,
  BuildContext,
  ColumnDef,
  MetricTemplate,
  ObjectType,
  ParamId,
  PropRef,
  ReadinessContext,
  Visualization,
  WindowId,
} from "./types";

export interface GuidedWidgetSpec {
  /** Dashboard dataset widget type. */
  type: "metric_card" | "line_chart" | "bar_chart" | "data_table" | "funnel";
  xField?: string;
  yField?: string;
  dateGranularity?: "month" | "quarter";
  formatting?: Record<string, unknown>;
}

export interface BuiltMetric {
  templateId: string;
  title: string;
  description: string;
  /** Plain-English lines: what is counted, which date, which deals. */
  definition: string[];
  config: RecipeConfig;
  columns: ColumnDef[];
  primary: string;
  visualization: Visualization;
  widget: GuidedWidgetSpec;
  /** The answers actually used (defaults filled in), saved with the report. */
  answers: Answers;
  additive: boolean;
}

/** Windows a template offers. */
export function windowsFor(template: MetricTemplate): WindowId[] {
  return template.windows ?? WINDOWS_BY_KIND[template.windowKind];
}

/** The template's answers with the window, breakdown and every unanswered param filled from the org's defaults. */
export function resolveAnswers(template: MetricTemplate, answers: Answers, ctx: ReadinessContext): Answers {
  const out: Answers = { ...answers };
  const windows = windowsFor(template);
  if (!out.window || (windows.length > 0 && !windows.includes(out.window as WindowId))) {
    out.window = template.defaultWindow ?? windows[0] ?? "all_time";
  }
  if (template.windowKind === "none") out.window = "all_time";
  if (!out.breakdown || !template.breakdowns.includes(out.breakdown as BreakdownId)) {
    out.breakdown = template.breakdowns[0];
  }
  for (const id of paramsFor(template, out.breakdown as BreakdownId)) {
    if (out[id] === undefined || out[id] === null) {
      const suggested = PARAMS[id].suggest(ctx, out);
      if (suggested !== null) out[id] = suggested;
    }
  }
  return out;
}

/** Every param a template asks with a given breakdown, including the ones its breakdown and date property need. */
export function paramsFor(template: MetricTemplate, breakdown: BreakdownId): ParamId[] {
  const ids = new Set<ParamId>();
  const addRef = (ref: PropRef | undefined) => {
    if (ref && typeof ref === "object") ids.add(ref.param);
  };
  if (template.object === "deals" || template.dateObject === "deals") ids.add("pipeline");
  for (const p of template.params) ids.add(p);
  addRef(template.dateProp);
  for (const req of template.requirements) {
    for (const entry of req.properties ?? []) {
      for (const ref of Array.isArray(entry) ? entry : [entry]) addRef(ref);
    }
  }
  const def = BREAKDOWNS[breakdown];
  addRef(def.property?.[template.object]);
  // Value lists read the deal type property.
  if (["newValues", "renewalValues", "expansionValues"].some((p) => ids.has(p as ParamId))) ids.add("dealTypeProperty");
  // Order: pipeline first, then mappings, then definitions.
  const order: ParamId[] = [
    "pipeline",
    "ownerProperty",
    "dealTypeProperty",
    "segmentProperty",
    "renewalDateProperty",
    "newValues",
    "expansionValues",
    "renewalValues",
    "target",
    "lastActivityProperty",
    "staleDays",
    "activeCustomerRule",
    "marketingSources",
    "convertedStage",
    "dealField",
    "contactField",
    "companyField",
  ];
  return order.filter((p) => ids.has(p));
}

export function makeBuildContext(answers: Answers, ctx: ReadinessContext): BuildContext {
  const resolved = answers as BuildContext["answers"];
  return {
    answers: resolved,
    prop: (ref) => (typeof ref === "string" ? ref : String(answers[ref.param] ?? "")),
    list: (param) =>
      String(answers[param] ?? "")
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
    number: (param) => {
      const raw = answers[param];
      if (raw === undefined || raw === null || String(raw).trim() === "") return null;
      const n = Number(String(raw).replace(/[,\s]/g, ""));
      return Number.isFinite(n) ? n : null;
    },
    pipelines: ctx.pipelines,
    populated: (object: ObjectType) => new Set(Object.keys(ctx.populated[object] ?? {}).filter((k) => (ctx.populated[object]?.[k] ?? 0) > 0)),
  };
}

function defaultVisualization(breakdown: BreakdownId): Visualization {
  if (breakdown === "none") return "number";
  if (breakdown === "month" || breakdown === "quarter") return "trend";
  return "bar";
}

/** Title for a template with a breakdown: "Win rate by rep". */
export function reportTitle(template: MetricTemplate, breakdown: BreakdownId): string {
  if (breakdown === "none") return template.name;
  // "Bookings (won deal value)" reads as "Bookings by month"; an acronym such as "(NRR)" stays.
  const name = template.name.replace(/\s*\((?![A-Z]{2,5}s?\))[^)]*\)$/, "");
  return `${name} ${BREAKDOWNS[breakdown].label.replace(/^By /, "by ")}`;
}

function pipelineLabel(id: string, ctx: ReadinessContext): string {
  return ctx.pipelines.find((p) => p.id === id)?.label ?? id;
}

/**
 * Build a guided metric. Throws when the template cannot build with these
 * answers (callers check readiness first and report the message).
 */
export function buildGuidedMetric(template: MetricTemplate, rawAnswers: Answers, ctx: ReadinessContext): BuiltMetric {
  const answers = resolveAnswers(template, rawAnswers, ctx);
  const bctx = makeBuildContext(answers, ctx);
  const breakdown = answers.breakdown as BreakdownId;
  const window = answers.window as WindowId;
  const measure = template.build(bctx);
  const object = template.object;

  const filters: (FilterRule | FilterGroup)[] = [...measure.filters];
  const definition: string[] = [];

  // Pipeline scope (deals only).
  const pipeline = answers.pipeline;
  const dealsAlias = object === "deals" || (measure.joins ?? []).some((j) => j.object === "deals");
  if (dealsAlias && pipeline && pipeline !== "all") {
    filters.push({ field: "deals.pipeline", op: "eq", value: pipeline });
    definition.push(`Pipeline: ${pipelineLabel(pipeline, ctx)}.`);
  } else if (dealsAlias) {
    definition.push("Pipeline: all pipelines.");
  }

  // Time window on the template's date property.
  const dateField = template.dateProp ? bctx.prop(template.dateProp) : "";
  const dateObject = template.dateObject ?? object;
  if (template.windowKind !== "none" && dateField) {
    const r = windowRule(`${dateObject}.${dateField}`, window, ctx.fiscalYearStartMonth);
    if (r) filters.push(r);
    const fiscalNote =
      ctx.fiscalYearStartMonth > 1 && /quarter|year/.test(window) ? " (fiscal periods)" : "";
    definition.push(`Time window: ${WINDOW_LABELS[window].toLowerCase()}${fiscalNote}, by ${propertyLabel(dateField).toLowerCase()}.`);
  }
  definition.push(...measure.definition);

  // Breakdown.
  const def = BREAKDOWNS[breakdown];
  const groupBy: string[] = [];
  const computedFields: ComputedField[] = [];
  let segmentBy: RecipeSegmentBy | null = null;
  const columns: ColumnDef[] = [];
  let xField: string | undefined;
  if (breakdown !== "none") {
    if (def.kind === "period") {
      if (!dateField) throw new Error(`${template.name} has no date to group by ${def.column.toLowerCase()}`);
      computedFields.push({
        alias: "period",
        expression: `DATE_TRUNC('${breakdown}', ${dateField})`,
        sqlFunction: "DATE_TRUNC",
        args: [
          { type: "field", value: dateField, object: dateObject },
          { type: "literal", value: breakdown },
        ],
      });
      columns.push({ key: "period", label: def.column, format: breakdown === "month" ? "month" : "quarter" });
      xField = "period";
    } else if (def.kind === "bands") {
      segmentBy = {
        alias: "size_band",
        buckets: SIZE_BANDS.map((b) => ({
          label: b.label,
          scope: {
            match: "all" as const,
            rules: [
              ...(b.min !== undefined ? [{ field: "amount", operator: "gte" as const, value: b.min }] : []),
              ...(b.max !== undefined ? [{ field: "amount", operator: "lt" as const, value: b.max }] : []),
            ],
          },
        })),
        fallbackLabel: "No amount",
      };
      columns.push({ key: "size_band", label: def.column, format: "text" });
      xField = "size_band";
    } else {
      const ref = def.property?.[object];
      const prop = ref ? bctx.prop(ref) : "";
      if (!prop) throw new Error(`${reportTitle(template, breakdown)} needs an answer before it can run`);
      groupBy.push(`${object}.${prop}`);
      columns.push({ key: prop, label: def.column, format: def.format });
      xField = prop;
    }
    definition.push(`Broken down ${def.label.toLowerCase()}.`);
  }
  columns.push(...measure.columns);

  const orderBy: OrderByClause[] =
    def.kind === "period" && breakdown !== "none"
      ? [{ field: "period", direction: "ASC" }]
      : breakdown === "size_band"
        ? [{ field: "size_band", direction: "ASC" }]
        : breakdown !== "none"
          ? [{ field: measure.primary, direction: "DESC" }]
          : [];

  const config: RecipeConfig = {
    baseObject: object,
    joins: measure.joins ?? [],
    fields: [],
    computedFields,
    filters: { operator: "AND", rules: filters },
    groupBy,
    orderBy,
    aggregations: measure.aggregations,
    having: null,
    limit: null,
    schedule: null,
    changeAlertThreshold: null,
    ...(measure.ratios && measure.ratios.length > 0 ? { ratios: measure.ratios } : {}),
    ...(segmentBy ? { segmentBy } : {}),
  };

  const visualization = template.visualization?.[breakdown] ?? measure.visualization ?? defaultVisualization(breakdown);
  const primaryFormat = measure.columns.find((c) => c.key === measure.primary)?.format ?? template.format;
  const formatting: Record<string, unknown> =
    primaryFormat === "percent"
      ? { suffix: "%", decimals: 1 }
      : primaryFormat === "days"
        ? { suffix: " days", decimals: 1 }
        : primaryFormat === "multiple"
          ? { suffix: "x", decimals: 2 }
          : primaryFormat === "number"
            ? { decimals: 1 }
            : primaryFormat === "currency"
              ? { compact: true }
              : {};
  const widget: GuidedWidgetSpec =
    visualization === "number"
      ? { type: "metric_card", yField: measure.primary, formatting }
      : visualization === "trend"
        ? { type: "line_chart", xField, yField: measure.primary, dateGranularity: breakdown === "quarter" ? "quarter" : "month", formatting }
        : visualization === "bar"
          ? { type: "bar_chart", xField, yField: measure.primary, formatting }
          : visualization === "funnel"
            ? { type: "funnel", xField, yField: measure.primary, formatting }
            : { type: "data_table" };

  return {
    templateId: template.id,
    title: reportTitle(template, breakdown),
    description: template.description,
    definition,
    config,
    columns,
    primary: measure.primary,
    visualization,
    widget,
    answers,
    additive: template.additive,
  };
}
