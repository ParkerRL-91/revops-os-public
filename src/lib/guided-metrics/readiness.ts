/**
 * Data readiness for guided metrics. Pure: every
 * input comes from a ReadinessContext loaded once per request, so each rule is
 * unit-tested against hand-built org states.
 *
 * A metric is
 *   - unavailable when its data is not there (an object never synced, a field
 *     empty on every record, money fields in mixed currencies), with the reason
 *     and what to connect or sync;
 *   - needs_answer when one plain-English question is missing (which pipeline,
 *     which property, which deal types, the target);
 *   - ready otherwise. Partial coverage is a warning, not a block.
 */
import { paramsFor, resolveAnswers } from "./build";
import { PARAMS, populatedCount, valuesFor } from "./params";
import { BREAKDOWNS, OBJECT_LABELS, propertyLabel } from "./vocabulary";
import type {
  Answers,
  BreakdownId,
  DataRequirement,
  LinkedMetric,
  MetricReadiness,
  MetricTemplate,
  ParamId,
  PropRef,
  ReadinessContext,
  ReadinessStatus,
} from "./types";

const SYNC_FIX = { label: "Check the HubSpot connection and synced fields in Settings", href: "/settings#integrations" };
const QUOTA_FIX = { label: "Add quotas in Settings", href: "/settings#quotas" };

/** Under this share of records filled in, a metric still runs but says its coverage is partial. */
const PARTIAL_COVERAGE = 0.5;

function answered(value: string | undefined): boolean {
  return value !== undefined && value !== null && String(value).trim() !== "";
}

/** The params a template needs regardless of breakdown (the breakdown's own params are checked per breakdown). */
function coreParams(template: MetricTemplate): ParamId[] {
  const ids = new Set<ParamId>(template.params);
  const add = (ref: PropRef | undefined) => {
    if (ref && typeof ref === "object") ids.add(ref.param);
  };
  add(template.dateProp);
  for (const req of template.requirements) {
    for (const entry of req.properties ?? []) for (const ref of Array.isArray(entry) ? entry : [entry]) add(ref);
  }
  if (["newValues", "renewalValues", "expansionValues"].some((p) => ids.has(p as ParamId))) ids.add("dealTypeProperty");
  return [...ids];
}

function objectMessage(object: string): string {
  if (object === "emails") return "Emails are not part of your HubSpot sync, so there are no email records to count.";
  const label = OBJECT_LABELS[object as keyof typeof OBJECT_LABELS]?.many ?? object;
  return `No ${label} have synced from HubSpot yet.`;
}

/** Check a template against an org. `answers` are the user's answers so far (may be empty). */
export function checkReadiness(template: MetricTemplate, ctx: ReadinessContext, answers: Answers = {}): MetricReadiness {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const pending: ParamId[] = [];
  let fix: MetricReadiness["fix"];
  const resolved = resolveAnswers(template, answers, ctx);

  // 1. Objects synced.
  const requirements: DataRequirement[] = [...template.requirements, ...(template.dynamicRequirements?.(resolved) ?? [])];
  const objects = new Set<string>([template.object, ...requirements.map((r) => r.object)]);
  for (const object of objects) {
    if ((ctx.objectCounts[object] ?? 0) === 0) {
      reasons.push(objectMessage(object));
      fix = SYNC_FIX;
    }
  }

  // 2. Questions that must be answered.
  for (const id of coreParams(template)) {
    const def = PARAMS[id];
    const value = resolved[id];
    if (template.requiredLists?.includes(id)) {
      if (!answered(value)) pending.push(id);
      continue;
    }
    if (def.optional) continue;
    if (!answered(value)) pending.push(id);
  }
  if (template.specificPipeline) {
    if (ctx.pipelines.length === 0) {
      reasons.push("No deal pipelines were found in your HubSpot schema, so there are no stages to compare.");
      fix = SYNC_FIX;
    } else if (!answered(resolved.pipeline) || resolved.pipeline === "all" || !ctx.pipelines.some((p) => p.id === resolved.pipeline)) {
      if (!pending.includes("pipeline")) pending.unshift("pipeline");
    } else {
      const pipeline = ctx.pipelines.find((p) => p.id === resolved.pipeline)!;
      const withDates = pipeline.stages.filter(
        (s) =>
          !/lost/i.test(`${s.id} ${s.label}`) &&
          (populatedCount(ctx, "deals", `hs_v2_date_entered_${s.id}`) > 0 || populatedCount(ctx, "deals", `hs_date_entered_${s.id}`) > 0)
      );
      if (withDates.length < 2) {
        reasons.push(
          `HubSpot's "Date entered stage" fields are not synced for the ${pipeline.label} pipeline, so we cannot tell which stages each deal reached.`
        );
        fix = { label: "Add the Date entered stage fields to your deal sync in Settings", href: "/settings#integrations" };
      }
    }
  }
  if (template.params.includes("target") && !answered(resolved.target) && !ctx.hasQuotas) {
    fix = fix ?? QUOTA_FIX;
  }

  // 3. Required properties populated.
  for (const req of requirements) {
    const total = ctx.objectCounts[req.object] ?? 0;
    if (total === 0) continue;
    for (const entry of req.properties ?? []) {
      const refs = Array.isArray(entry) ? entry : [entry];
      const names: string[] = [];
      let unansweredParam = false;
      for (const ref of refs) {
        if (typeof ref === "string") names.push(ref);
        else if (answered(resolved[ref.param])) names.push(String(resolved[ref.param]));
        else unansweredParam = true;
      }
      if (names.length === 0 && unansweredParam) continue; // asked as a question
      const best = names.find((n) => populatedCount(ctx, req.object, n) > 0);
      if (!best) {
        const label = names.map((n) => `"${req.labels?.[n] ?? propertyLabel(n)}"`).join(" or ");
        const answeredByUser = refs.some((r) => typeof r === "object" && answered(answers[r.param]));
        if (answeredByUser) {
          reasons.push(`The property you picked (${label}) is empty on all ${total.toLocaleString("en-US")} ${OBJECT_LABELS[req.object].many}. Pick another one.`);
        } else {
          reasons.push(`None of your ${total.toLocaleString("en-US")} ${OBJECT_LABELS[req.object].many} have ${label} filled in.`);
          fix = { label: `Fill in ${label} in HubSpot, or add it to the fields you sync in Settings`, href: "/settings#integrations" };
        }
        continue;
      }
      const filled = populatedCount(ctx, req.object, best);
      if (filled / total < PARTIAL_COVERAGE) {
        warnings.push(
          `Only ${Math.round((filled / total) * 100)}% of your ${OBJECT_LABELS[req.object].many} have "${req.labels?.[best] ?? propertyLabel(best)}" filled in; the result covers those.`
        );
      }
    }
    if (req.dealCurrencyMoney && ctx.dealCurrencies.length > 1) {
      reasons.push(
        `Your deals use ${ctx.dealCurrencies.length} currencies (${ctx.dealCurrencies.slice(0, 4).join(", ")}). HubSpot stores this field in each deal's own currency, so a total would add different currencies together. Use the deal amount metrics instead, which convert to your home currency.`
      );
    }
  }

  // 4. Breakdowns.
  const breakdowns: MetricReadiness["breakdowns"] = {};
  for (const id of template.breakdowns) {
    breakdowns[id] = breakdownReadiness(template, id, ctx, resolved);
  }

  const status: ReadinessStatus = reasons.length > 0 ? "unavailable" : pending.length > 0 ? "needs_answer" : "ready";
  return { status, reasons, fix: status === "unavailable" ? fix ?? SYNC_FIX : fix, pendingParams: pending, warnings, breakdowns, suggested: resolved };
}

function breakdownReadiness(
  template: MetricTemplate,
  id: BreakdownId,
  ctx: ReadinessContext,
  answers: Answers
): { available: boolean; reason?: string; needs?: ParamId } {
  const def = BREAKDOWNS[id];
  if (id === "none") return { available: true };
  if (def.kind === "period") {
    return template.dateProp ? { available: true } : { available: false, reason: "This metric has no date to group by." };
  }
  if (def.kind === "bands") {
    return populatedCount(ctx, "deals", "amount") > 0 ? { available: true } : { available: false, reason: "No deals have an amount." };
  }
  const ref = def.property?.[template.object];
  if (!ref) return { available: false, reason: "Not available for this metric." };
  let prop: string;
  if (typeof ref === "object") {
    const value = answered(answers[ref.param]) ? answers[ref.param] : PARAMS[ref.param].suggest(ctx, answers) ?? undefined;
    if (!answered(value)) {
      return { available: false, needs: ref.param, reason: PARAMS[ref.param].question };
    }
    prop = String(value);
  } else {
    prop = ref;
  }
  if (populatedCount(ctx, template.object, prop) === 0) {
    return {
      available: false,
      reason: `None of your ${OBJECT_LABELS[template.object].many} have "${propertyLabel(prop)}" filled in.`,
    };
  }
  return { available: true };
}

export function checkLinkedReadiness(metric: LinkedMetric, ctx: ReadinessContext): { status: ReadinessStatus; reason?: string; fix?: { label: string; href: string } } {
  switch (metric.needs) {
    case "quotas":
      return ctx.hasQuotas ? { status: "ready" } : { status: "unavailable", reason: "No quotas have been entered yet.", fix: QUOTA_FIX };
    case "forecast_submissions":
      return ctx.hasForecastSubmissions
        ? { status: "ready" }
        : { status: "unavailable", reason: "No forecasts have been submitted yet.", fix: { label: "Submit a forecast", href: "/forecast/submissions" } };
    case "line_items":
      return (ctx.objectCounts.line_items ?? 0) > 0
        ? { status: "ready" }
        : { status: "unavailable", reason: "No line items have synced from HubSpot yet.", fix: SYNC_FIX };
    case "deals":
      return (ctx.objectCounts.deals ?? 0) > 0 ? { status: "ready" } : { status: "unavailable", reason: objectMessage("deals"), fix: SYNC_FIX };
  }
}

/** Value options for a value-list question (deal types, sources), from the context. */
export function valueOptions(param: ParamId, ctx: ReadinessContext, answers: Answers): string[] {
  const def = PARAMS[param];
  if (def.kind !== "values" || !def.valuesOf) return [];
  const prop = typeof def.valuesOf === "string" ? def.valuesOf : String(answers[def.valuesOf.param] ?? "");
  return prop ? valuesFor(ctx, def.object ?? "deals", prop) : [];
}

export { paramsFor };
