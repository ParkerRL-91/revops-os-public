/**
 * The definition questions guided metrics ask, each with a plain-
 * English question, a "Not sure?" explanation, how its default is worked out
 * from the org's data and settings, and where an inline answer is saved so the
 * next report reuses it.
 */
import { propertyLabel } from "./vocabulary";
import type { Answers, ObjectType, ParamId, PropRef, PropertyInfo, ReadinessContext, WindowId } from "./types";

export type PersistTarget =
  /** Forecast field mapping (PUT /api/forecast/field-mappings; manager or admin). */
  | { kind: "field_mapping"; modelField: "deal_owner" | "deal_type" | "market_segment" | "renewal_date" }
  /** orgSettings.defaultPipeline (PUT /api/settings/section/orgSettings; admin). */
  | { kind: "default_pipeline" }
  /** bookingsConfig.renewalDealTypeValue (PUT /api/settings/section/bookingsConfig; admin). */
  | { kind: "renewal_deal_type_value" };

export interface ParamDef {
  id: ParamId;
  question: string;
  help: string;
  kind: "pipeline" | "property" | "values" | "number" | "choice";
  /** The object a property or value list belongs to. */
  object?: ObjectType;
  /** For value lists: the property whose distinct values are offered. */
  valuesOf?: PropRef;
  /** For property questions: which properties are sensible candidates. */
  candidate?: (p: PropertyInfo) => boolean;
  choices?: { value: string; label: string }[];
  /** A blank answer is allowed (for example "no expansion deal types"). */
  optional?: boolean;
  /** The org's default, or null when the user must answer. */
  suggest(ctx: ReadinessContext, answers: Answers): string | null;
  persist?: PersistTarget;
}

/** Non-empty count of a property on an object. */
export function populatedCount(ctx: ReadinessContext, object: string, property: string): number {
  return ctx.populated[object]?.[property] ?? 0;
}

function firstPopulated(ctx: ReadinessContext, object: string, names: string[]): string | null {
  return names.find((n) => populatedCount(ctx, object, n) > 0) ?? null;
}

/** Distinct values of `${object}.${property}` loaded with the context. */
export function valuesFor(ctx: ReadinessContext, object: string, property: string): string[] {
  return ctx.values[`${object}.${property}`] ?? [];
}

/** The deal type property this org uses: an explicit mapping, HubSpot's default, or `dealtype`. */
export function resolveDealTypeProperty(ctx: ReadinessContext, answers: Answers = {}): string | null {
  if (answers.dealTypeProperty) return answers.dealTypeProperty;
  const mapped = ctx.fieldMappings.deal_type;
  if (mapped && populatedCount(ctx, "deals", mapped) > 0) return mapped;
  return firstPopulated(ctx, "deals", ["hs_deal_type", "dealtype"]);
}

const matchValues = (values: string[], re: RegExp) => values.filter((v) => re.test(v)).join(",");

const isDateLike = (p: PropertyInfo) => p.type === "date" || p.type === "datetime";
/** Text or pick-list properties that can name a category (not dates, amounts, ids or flags). */
const isEnumLike = (p: PropertyInfo) =>
  (p.type === "enumeration" || p.type === "string") &&
  !/(date|timestamp|amount|_id$|^hs_object_id$|^hs_is_|currency|days_to|^num_|probability)/i.test(p.name);

export const PARAMS: Record<ParamId, ParamDef> = {
  pipeline: {
    id: "pipeline",
    question: "Which pipeline should this cover?",
    help: "A pipeline is a separate sales process in HubSpot, for example new business or renewals. Pick your main sales pipeline, or all pipelines to include everything.",
    kind: "pipeline",
    suggest: (ctx) => ctx.defaultPipeline || (ctx.pipelines.length === 1 ? ctx.pipelines[0].id : "all"),
    persist: { kind: "default_pipeline" },
  },
  ownerProperty: {
    id: "ownerProperty",
    question: "Who owns a deal: the HubSpot deal owner, or a custom property?",
    help: "Most teams credit a deal to its HubSpot deal owner. Some use a custom field such as an account executive or a sales rep property. We use this to group deals by rep.",
    kind: "property",
    object: "deals",
    candidate: (p) => p.name === "hubspot_owner_id" || /owner|rep\b|seller|account_exec|\bae\b/i.test(`${p.name} ${p.label}`),
    suggest: (ctx) => {
      const mapped = ctx.fieldMappings.deal_owner;
      if (mapped && populatedCount(ctx, "deals", mapped) > 0) return mapped;
      return populatedCount(ctx, "deals", "hubspot_owner_id") > 0 ? "hubspot_owner_id" : null;
    },
    persist: { kind: "field_mapping", modelField: "deal_owner" },
  },
  dealTypeProperty: {
    id: "dealTypeProperty",
    question: "Which property says whether a deal is new business, an expansion or a renewal?",
    help: "HubSpot's standard field is Deal type, with values like New Business and Existing Business. If your team uses a custom field, pick that one.",
    kind: "property",
    object: "deals",
    candidate: (p) => isEnumLike(p) && /type|category|kind|motion/i.test(`${p.name} ${p.label}`),
    suggest: (ctx) => resolveDealTypeProperty(ctx),
    persist: { kind: "field_mapping", modelField: "deal_type" },
  },
  segmentProperty: {
    id: "segmentProperty",
    question: "Which property holds the segment or market (for example SMB, Mid-market, Enterprise, or a region)?",
    help: "A segment is how you split customers for planning: by size, region or industry. Pick the deal property your team fills in for that.",
    kind: "property",
    object: "deals",
    candidate: isEnumLike,
    suggest: (ctx) => {
      const mapped = ctx.fieldMappings.market_segment;
      return mapped && populatedCount(ctx, "deals", mapped) > 0 ? mapped : null;
    },
    persist: { kind: "field_mapping", modelField: "market_segment" },
  },
  renewalDateProperty: {
    id: "renewalDateProperty",
    question: "Which property holds the renewal date?",
    help: "The date a customer's contract is up for renewal. It is usually a custom date field on the deal, such as Contract end date or Renewal date.",
    kind: "property",
    object: "deals",
    candidate: isDateLike,
    suggest: (ctx) => {
      const mapped = ctx.fieldMappings.renewal_date;
      return mapped && populatedCount(ctx, "deals", mapped) > 0 ? mapped : null;
    },
    persist: { kind: "field_mapping", modelField: "renewal_date" },
  },
  newValues: {
    id: "newValues",
    question: "Which deal type values mean new business?",
    help: "Deals that win a brand new customer. In standard HubSpot this is New Business.",
    kind: "values",
    object: "deals",
    valuesOf: { param: "dealTypeProperty" },
    suggest: (ctx, answers) => {
      const prop = resolveDealTypeProperty(ctx, answers);
      if (!prop) return null;
      return matchValues(valuesFor(ctx, "deals", prop), /new/i) || null;
    },
  },
  renewalValues: {
    id: "renewalValues",
    question: "Which deal type values mean a renewal?",
    help: "Deals that renew an existing contract. In standard HubSpot renewals are usually Existing Business. We save the first value you pick as your renewal deal type in Settings.",
    kind: "values",
    object: "deals",
    valuesOf: { param: "dealTypeProperty" },
    suggest: (ctx, answers) => {
      const prop = resolveDealTypeProperty(ctx, answers);
      if (!prop) return null;
      const values = valuesFor(ctx, "deals", prop);
      if (ctx.renewalDealTypeValue && values.includes(ctx.renewalDealTypeValue)) return ctx.renewalDealTypeValue;
      return matchValues(values, /renew/i) || null;
    },
    persist: { kind: "renewal_deal_type_value" },
  },
  expansionValues: {
    id: "expansionValues",
    question: "Which deal type values mean an expansion (an upsell or add-on to an existing customer)?",
    help: "Leave this empty if you do not track expansions separately. Expansion revenue counts toward net revenue retention (NRR).",
    kind: "values",
    object: "deals",
    valuesOf: { param: "dealTypeProperty" },
    optional: true,
    suggest: (ctx, answers) => {
      const prop = resolveDealTypeProperty(ctx, answers);
      if (!prop) return "";
      return matchValues(valuesFor(ctx, "deals", prop), /expan|upsell|upgrade|cross.?sell|add.?on/i);
    },
  },
  target: {
    id: "target",
    question: "What is your target for this period, in your home currency?",
    help: "Your number for the period: a quota or plan figure. We fill it from the team quota in Quota Management when there is one. It is saved with this report.",
    kind: "number",
    suggest: (ctx, answers) => {
      const w = (answers.window ?? "this_quarter") as WindowId;
      const key = w === "this_month" || w === "this_year" ? w : "this_quarter";
      const quota = ctx.quotaTargets[key];
      return quota && quota > 0 ? String(quota) : null;
    },
  },
  staleDays: {
    id: "staleDays",
    question: "After how many days without activity is a deal stale?",
    help: "A deal is stale when nobody has worked on it for this many days. 30 days is a common starting point.",
    kind: "number",
    suggest: () => "30",
  },
  lastActivityProperty: {
    id: "lastActivityProperty",
    question: "Which date tells you a deal was last worked on?",
    help: "HubSpot keeps a last activity date when activities are logged. If you do not sync it, Last modified date is a rougher stand-in: any edit counts as activity.",
    kind: "property",
    object: "deals",
    candidate: isDateLike,
    suggest: (ctx) => firstPopulated(ctx, "deals", ["hs_last_sales_activity_timestamp", "notes_last_updated", "hs_lastmodifieddate"]),
  },
  activeCustomerRule: {
    id: "activeCustomerRule",
    question: "How do you define an active customer?",
    help: "A company counts as a customer either when its HubSpot lifecycle stage is Customer, or when it has at least one won deal.",
    kind: "choice",
    choices: [
      { value: "lifecycle", label: "Lifecycle stage is Customer" },
      { value: "won_deal", label: "Has at least one won deal" },
    ],
    suggest: (ctx) => (populatedCount(ctx, "companies", "lifecyclestage") > 0 ? "lifecycle" : "won_deal"),
  },
  marketingSources: {
    id: "marketingSources",
    question: "Which original sources count as marketing?",
    help: "HubSpot records where each record first came from, such as Organic search, Paid search, Email marketing or Offline sources. Pick the ones marketing is responsible for.",
    kind: "values",
    object: "deals",
    valuesOf: "hs_analytics_source",
    suggest: (ctx) => valuesFor(ctx, "deals", "hs_analytics_source").filter((v) => !/offline|direct_?traffic/i.test(v)).join(",") || null,
  },
  convertedStage: {
    id: "convertedStage",
    question: "Which lifecycle stage counts as converted?",
    help: "Lifecycle stages run Subscriber, Lead, Marketing qualified lead (MQL), Sales qualified lead (SQL), Opportunity, Customer. A contact counts as converted once it reaches this stage or a later one.",
    kind: "choice",
    choices: [
      { value: "marketingqualifiedlead", label: "Marketing qualified lead (MQL)" },
      { value: "salesqualifiedlead", label: "Sales qualified lead (SQL)" },
      { value: "opportunity", label: "Opportunity" },
      { value: "customer", label: "Customer" },
    ],
    suggest: () => "opportunity",
  },
  dealField: {
    id: "dealField",
    question: "Which deal field do you want to check?",
    help: "We count how many open deals have this field filled in.",
    kind: "property",
    object: "deals",
    candidate: () => true,
    suggest: () => "amount",
  },
  contactField: {
    id: "contactField",
    question: "Which contact field do you want to check?",
    help: "We count how many contacts have this field filled in.",
    kind: "property",
    object: "contacts",
    candidate: () => true,
    suggest: () => "email",
  },
  companyField: {
    id: "companyField",
    question: "Which company field do you want to check?",
    help: "We count how many companies have this field filled in.",
    kind: "property",
    object: "companies",
    candidate: () => true,
    suggest: () => "industry",
  },
};

/** Lifecycle stages in HubSpot's standard order, for "this stage or later". */
export const LIFECYCLE_ORDER = [
  "subscriber",
  "lead",
  "marketingqualifiedlead",
  "salesqualifiedlead",
  "opportunity",
  "customer",
  "evangelist",
];

/** Candidate properties for a property question, populated ones first, with their fill counts. */
export function propertyCandidates(
  ctx: ReadinessContext,
  param: ParamDef
): { name: string; label: string; populated: number }[] {
  const object = param.object ?? "deals";
  const known = new Map<string, PropertyInfo>();
  for (const p of ctx.properties[object] ?? []) known.set(p.name, p);
  for (const name of Object.keys(ctx.populated[object] ?? {})) {
    if (!known.has(name)) known.set(name, { name, label: propertyLabel(name), type: "string" });
  }
  const out = [...known.values()]
    .filter((p) => (param.candidate ? param.candidate(p) : true))
    .map((p) => ({ name: p.name, label: p.label || propertyLabel(p.name), populated: populatedCount(ctx, object, p.name) }))
    .filter((p) => p.populated > 0);
  out.sort((a, b) => b.populated - a.populated || a.label.localeCompare(b.label));
  return out.slice(0, 50);
}
