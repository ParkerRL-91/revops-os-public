/**
 * Org Config Registry — configuration foundation.
 *
 * One place where every `organizations.orgConfig` namespace registers its
 * Zod schema, its defaults, and whether it requires admin access to write.
 * `getOrgConfigSection` is the single defaults-merge accessor: it loads
 * `orgConfig` once, validates leniently against the section's schema (strip
 * unknown keys, never throw on legacy/malformed shapes), and returns
 * `{...defaults, ...saved}` — exactly the pattern already hand-rolled in
 * `settings/org`, `settings/arr-config`, `settings/role-views`, and the
 * data-quality engine's `getCategoryConfig`.
 *
 * Defaults registered here are lifted verbatim from the pre-existing
 * constants (`DEFAULT_ORG_SETTINGS`, `DEFAULT_ARR_CONFIG`, the data-quality
 * settings tab's `DEFAULT_SETTINGS`, etc.) so an org with no stored config
 * resolves to identical values before and after this module exists (the
 * backward-compatibility guarantee).
 *
 * Storage is unchanged: everything still lives in the single
 * `organizations.orgConfig` JSONB column, namespaced by section key exactly
 * as today (`orgConfig.orgSettings`, `orgConfig.arrConfig`, ...). The
 * `notificationTransport` section is the one exception carried over from
 * legacy storage: its fields (`slackWebhookUrl`, `emailFrom`,
 * `emailRecipients`) live at the top level of `orgConfig`, not nested under
 * a `notificationTransport` key — `sectionStorage: "flat"` models that.
 */

import { z } from "zod";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { DEFAULT_ORG_SETTINGS } from "@/lib/fiscal";
import { DEFAULT_ARR_CONFIG } from "@/lib/subscriptions/arr-config";
import type { FilterGroup } from "@/lib/rules";
import { FORECAST_CATEGORIES } from "@/lib/forecast/submissions";
import { MODULE_KEYS } from "@/lib/modules/registry";

// Shared config defaults are used both as Zod `.default(...)` values and,
// directly, as default function arguments by the forecast/bookings engines
// (e.g. computeContractedRevenue's policy/bookingsConfig/revenueCategoriesConfig
// params). They MUST be immutable: an in-place mutation of one of these shared
// objects would silently corrupt every later reader. deepFreeze enforces that
// at runtime — an accidental mutation throws at the mutation site rather than
// polluting. This is defense-in-depth alongside the accessor deep-clone;
// resolveConfigSection clones before returning, so accessor
// consumers still receive mutable copies — only the shared source constants
// are frozen. (Note: the contracted-engine CI failure that prompted the
// original pollution hunt was separately root-caused as a timezone bug, not a
// mutation)
function deepFreeze<T>(obj: T): T {
  if (obj !== null && typeof obj === "object" && !Object.isFrozen(obj)) {
    for (const value of Object.values(obj as Record<string, unknown>)) {
      deepFreeze(value);
    }
    Object.freeze(obj);
  }
  return obj;
}

// ─── Section schemas ────────────────────────────────────────────

const orgSettingsSchema = z
  .object({
    fiscalYearStartMonth: z.number().int().min(1).max(12).default(DEFAULT_ORG_SETTINGS.fiscalYearStartMonth),
    defaultCurrency: z.string().default(DEFAULT_ORG_SETTINGS.defaultCurrency),
    orgName: z.string().default(DEFAULT_ORG_SETTINGS.orgName),
    defaultPipeline: z.string().default(DEFAULT_ORG_SETTINGS.defaultPipeline),
    quotaCadence: z.enum(["yearly", "quarterly", "monthly"]).default(DEFAULT_ORG_SETTINGS.quotaCadence),
  })
  .strip()
  .default(DEFAULT_ORG_SETTINGS);

const arrConfigSchema = z
  .object({
    includedPipelines: z.array(z.string()).default(DEFAULT_ARR_CONFIG.includedPipelines),
    includedDealTypes: z.array(z.string()).default(DEFAULT_ARR_CONFIG.includedDealTypes),
    methodology: z.enum(["hs_arr", "net_amount", "hybrid"]).default(DEFAULT_ARR_CONFIG.methodology),
    inferMultiYearTerms: z.boolean().default(DEFAULT_ARR_CONFIG.inferMultiYearTerms),
    termInferenceThreshold: z.number().min(0.1).max(5).default(DEFAULT_ARR_CONFIG.termInferenceThreshold),
    termCapMonths: z.number().min(12).max(120).default(DEFAULT_ARR_CONFIG.termCapMonths),
    defaultTermMonths: z.number().min(1).default(DEFAULT_ARR_CONFIG.defaultTermMonths),
    effectiveStartBasis: z
      .enum(["first_of_next_month", "close_date", "billing_start_date"])
      .default(DEFAULT_ARR_CONFIG.effectiveStartBasis),
    renewingSoonDays: z.number().min(1).max(365).default(DEFAULT_ARR_CONFIG.renewingSoonDays),
  })
  .strip()
  .default(DEFAULT_ARR_CONFIG);

// Mirrors src/lib/data-quality/engine.ts CategoryConfig / DataQualitySettings
// and the persisted shape from src/components/settings/data-quality-tab.tsx
// DEFAULT_SETTINGS. Categories is a free-form record (built-in categories
// today, org-defined checks may add more) so it stays a record schema rather
// than a fixed object, matching the engine's `Record<string, CategoryConfig>`.
const categoryConfigSchema = z.object({
  enabled: z.boolean().default(true),
  severity: z.enum(["error", "warning", "info"]).default("warning"),
  weight: z.number().min(0).max(100).default(0),
});

const DEFAULT_DQ_CATEGORIES = {
  completeness: { enabled: true, severity: "error" as const, weight: 30 },
  format: { enabled: true, severity: "warning" as const, weight: 15 },
  consistency: { enabled: true, severity: "warning" as const, weight: 25 },
  timeliness: { enabled: true, severity: "info" as const, weight: 15 },
  uniqueness: { enabled: true, severity: "error" as const, weight: 15 },
};

const DEFAULT_DQ_ALERT_CHANNELS = { email: false, slack: false, in_app: true };
const DEFAULT_DQ_ALERT_THRESHOLD = 80;

const dataQualitySchema = z
  .object({
    categories: z.record(z.string(), categoryConfigSchema).default(DEFAULT_DQ_CATEGORIES),
    alertChannels: z
      .object({
        email: z.boolean().default(false),
        slack: z.boolean().default(false),
        in_app: z.boolean().default(true),
      })
      .default(DEFAULT_DQ_ALERT_CHANNELS),
    alertThreshold: z.number().min(0).max(100).default(DEFAULT_DQ_ALERT_THRESHOLD),
  })
  .strip()
  .default({
    categories: DEFAULT_DQ_CATEGORIES,
    alertChannels: DEFAULT_DQ_ALERT_CHANNELS,
    alertThreshold: DEFAULT_DQ_ALERT_THRESHOLD,
  });

// Mirrors src/app/api/settings/field-visibility/route.ts VisibilityConfig
// keyed by "{objectType}.{fieldName}", value is the minimum role required.
const fieldVisibilitySchema = z
  .object({
    fieldVisibility: z.record(z.string(), z.enum(["viewer", "manager", "admin"])).default({}),
  })
  .strip()
  .default({ fieldVisibility: {} });

// Mirrors src/app/api/settings/role-views/route.ts DEFAULT_ROLE_VIEWS.
const roleViewEntrySchema = z.object({
  hiddenPages: z.array(z.string()).default([]),
});

const DEFAULT_ROLE_VIEWS = {
  admin: { hiddenPages: [] as string[] },
  manager: { hiddenPages: [] as string[] },
  rep: { hiddenPages: ["/settings", "/audit", "/automation", "/recipes", "/data-quality"] },
  viewer: { hiddenPages: ["/settings", "/audit", "/automation", "/recipes", "/data-quality"] },
};

const roleViewsSchema = z.record(z.string(), roleViewEntrySchema).default(DEFAULT_ROLE_VIEWS);

// Mirrors src/lib/automation/org-transport-config.ts loadOrgTransportConfig
// and src/app/api/settings/notifications/route.ts. These three keys live at
// the TOP LEVEL of orgConfig (legacy storage, predates namespacing) rather
// than nested under a "notificationTransport" key — see sectionStorage below.
const DEFAULT_NOTIFICATION_TRANSPORT = { slackWebhookUrl: "", emailFrom: "", emailRecipients: "" };

const notificationTransportSchema = z
  .object({
    slackWebhookUrl: z.string().default(""),
    emailFrom: z.string().default(""),
    emailRecipients: z.string().default(""),
  })
  .strip()
  .default(DEFAULT_NOTIFICATION_TRANSPORT);

// Dark-launch feature flags — See src/lib/config/features.ts
// for `isFeatureEnabled`. Known flag keys are descriptive, not enforced by
// the schema (a plain string->boolean record, so an unlisted key is still
// valid config and still resolves to whatever was stored, or `false` if
// absent) — this list exists so the settings panel has flags to render.
export const KNOWN_FEATURE_FLAGS = ["configExportImport", "schemaSectionPanels"] as const;

export type KnownFeatureFlag = (typeof KNOWN_FEATURE_FLAGS)[number];

export const DEFAULT_FEATURES: Record<string, boolean> = Object.fromEntries(
  KNOWN_FEATURE_FLAGS.map((flag) => [flag, false])
);

const featuresSchema = z.record(z.string(), z.boolean()).default(DEFAULT_FEATURES);

// Revenue recognition method + custom curves — See
// src/lib/rev-rec/engine.ts resolveRecognitionMethod. `defaultMethod` picks
// among the three built-in enum methods (unchanged behavior) or the name of
// a curve in `customCurves`. Each curve is a list of non-negative monthly
// weights (1-120 entries) normalized to shares of the total at resolution
// time — validated here so a malformed curve can never reach the engine.
//
// The section also carries recognition **policies**
// (ordered rules over deal/line-item fields via the shared rules module,
// see src/lib/rules), term/start/proration/rounding/as-of knobs, and a
// configurable leakage tolerance/basis. Every added field defaults to
// today's hardcoded constant (see each field's comment below) so an org
// with no revRec config beyond's shape resolves identically.

const filterRuleSchema = z.object({
  field: z.string(),
  operator: z.enum(["eq", "neq", "gt", "gte", "lt", "lte", "contains", "is_empty", "is_not_empty"]),
  value: z.union([z.string(), z.number()]).optional(),
});

// Mirrors src/lib/rules FilterGroup — one level of and/or nesting reused
// verbatim rather than hand-rolling a second condition-tree shape.
const filterGroupSchema: z.ZodType<FilterGroup> = z.object({
  match: z.enum(["all", "any"]),
  rules: z.array(filterRuleSchema),
});

// A recognition policy scopes a method (built-in or named custom curve) to
// deals/line items matching `scope`, evaluated in the order given — the
// first matching policy wins. An org with no policies (the default, `[]`)
// applies `defaultMethod`/`customCurves` everywhere exactly as did.
const revRecPolicySchema = z.object({
  id: z.string(),
  name: z.string(),
  scope: filterGroupSchema,
  method: z.string(),
});

export type RevRecPolicy = z.infer<typeof revRecPolicySchema>;

const revRecProrationSchema = z
  .object({
    // false = today's calendar-month allocation (one row per month,
    // unweighted by day count). true = daily proration within the first
    // and last month using dayCountConvention.
    enabled: z.boolean().default(false),
    dayCountConvention: z.enum(["30/360", "actual/actual"]).default("30/360"),
  })
  .strip();

const DEFAULT_REV_REC_PRORATION = { enabled: false, dayCountConvention: "30/360" as const };

const revRecRoundingSchema = z
  .object({
    // Which month absorbs the rounding remainder so the schedule always
    // sums exactly to totalAmount. "last_month" is today's engine behavior.
    remainderPlacement: z.enum(["last_month", "first_month"]).default("last_month"),
  })
  .strip();

const DEFAULT_REV_REC_ROUNDING = { remainderPlacement: "last_month" as const };

const revRecLeakageSchema = z
  .object({
    // Cents of absolute discrepancy tolerated before a schedule/deal amount
    // mismatch is flagged. Default equals the leakage route's hardcoded
    // LEAKAGE_TOLERANCE_CENTS.
    toleranceCents: z.number().min(0).default(0.01),
    // "home_currency" is today's hardcoded comparison basis (both sides
    // resolved via hs_closed_amount_in_home_currency, falling back to
    // `amount`). "deal_currency" compares against the raw transaction
    // `amount` field instead.
    basis: z.enum(["home_currency", "deal_currency"]).default("home_currency"),
  })
  .strip();

const DEFAULT_REV_REC_LEAKAGE = { toleranceCents: 0.01, basis: "home_currency" as const };

export const DEFAULT_REV_REC_CONFIG = {
  defaultMethod: "straight_line" as const,
  customCurves: {} as Record<string, number[]>,
  policies: [] as RevRecPolicy[],
  // null = today's hardcoded term resolution (hs_term_in_months, else
  // parsed billing period, else 1 month) — unset, not a knob value, so it
  // can never itself change default output.
  termResolution: null as { defaultTermMonths: number; termCapMonths: number } | null,
  // null = today's hardcoded start-date resolution (line item
  // billing_start_date if present, else first-of-next-month after close).
  // Reads ArrConfig.effectiveStartBasis only when explicitly set to a
  // non-null override, per the backward-compat guarantee.
  startBasis: null as "first_of_next_month" | "close_date" | "billing_start_date" | null,
  proration: DEFAULT_REV_REC_PRORATION,
  rounding: DEFAULT_REV_REC_ROUNDING,
  // null = today's hardcoded "now" boundary for the recognized/unrecognized
  // split. Set to an ISO date ("YYYY-MM-DD") to pin the as-of date instead
  // (e.g. re-running a historical close).
  asOf: null as string | null,
  leakage: DEFAULT_REV_REC_LEAKAGE,
};

const revRecCurveWeightsSchema = z
  .array(z.number().min(0))
  .min(1)
  .max(120)
  .refine((weights) => weights.some((w) => w > 0), {
    message: "Curve must have at least one positive weight",
  });

const revRecTermResolutionSchema = z
  .object({
    defaultTermMonths: z.number().min(1),
    termCapMonths: z.number().min(1),
  })
  .strip()
  .nullable()
  .default(null);

const revRecSchema = z
  .object({
    defaultMethod: z.string().default(DEFAULT_REV_REC_CONFIG.defaultMethod),
    customCurves: z.record(z.string(), revRecCurveWeightsSchema).default(DEFAULT_REV_REC_CONFIG.customCurves),
    policies: z.array(revRecPolicySchema).default(DEFAULT_REV_REC_CONFIG.policies),
    termResolution: revRecTermResolutionSchema,
    startBasis: z
      .enum(["first_of_next_month", "close_date", "billing_start_date"])
      .nullable()
      .default(DEFAULT_REV_REC_CONFIG.startBasis),
    proration: revRecProrationSchema.default(DEFAULT_REV_REC_PRORATION),
    rounding: revRecRoundingSchema.default(DEFAULT_REV_REC_ROUNDING),
    asOf: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "asOf must be an ISO date (YYYY-MM-DD)")
      .nullable()
      .default(DEFAULT_REV_REC_CONFIG.asOf),
    leakage: revRecLeakageSchema.default(DEFAULT_REV_REC_LEAKAGE),
  })
  .strip()
  .default(DEFAULT_REV_REC_CONFIG);

// Quota attainment basis + crediting + pipeline scope + lookback +
// calibration — Consumed by team/attainment.ts,
// pipeline/coverage.ts, and notifications/slack-digest.ts. Every field
// defaults to today's hardcoded behavior (closed-won basis crediting
// hubspot_owner_id across all pipelines, a rolling 4-quarter lookback with
// ramp reps excluded from the team average, trailing-average calibration)
// so an org with no quotaConfig resolves to identical numbers before and
// after this section exists.
// A roll-up group aggregates a named set of reps between the rep and org
// levels — e.g. "West Region" or "Enterprise Pod". `[]`
// (the default) reproduces today's only rollup behavior: the two-level
// rep/'team' hierarchy in `quotas.ownerId`, where 'team' is the pre-existing
// sentinel row (never renamed, never migrated — see quotas.ownerId comment
// in schema.ts and src/lib/team/attainment.ts aggregateRollups).
const quotaRollupSchema = z.object({
  id: z.string(),
  name: z.string(),
  memberOwnerIds: z.array(z.string()),
});

export type QuotaRollup = z.infer<typeof quotaRollupSchema>;

// Calendar-day proration policy. "none" (default) is
// today's only behavior: quota is never scaled by partial-period effectivity
// even when a quotas row carries effectiveFrom/effectiveTo. Set to
// "calendar_days" to scale a row's quota by
// (active days in period / total days in period) whenever effectivity dates
// are set on that row — a row with no effectivity dates is treated as
// active for the full period regardless of this policy, so "calendar_days"
// with no dates set is still byte-identical to "none".
const DEFAULT_PRORATION_POLICY = "none" as const;
const prorationPolicySchema = z.enum(["none", "calendar_days"]).default(DEFAULT_PRORATION_POLICY);

// Attainment display tiers — ordered, presentation-only
// color coding for attainment percentages (e.g. "At Risk" below 70%, "On
// Track" 70-100%, "Exceeding" above 100%). `[]` (the default) means no tiers
// configured: the UI falls back to its pre-existing unconditional styling.
// Tiers carry no engine/API-shape impact — `classifyAttainment` is a pure,
// additive presentation helper consumed by the UI only, never by the
// attainment computation itself.
const quotaTierSchema = z.object({
  id: z.string(),
  label: z.string(),
  minAttainment: z.number().min(0), // inclusive lower bound, 0-based (0.7 = 70%)
  color: z.string(),
});

export type QuotaTier = z.infer<typeof quotaTierSchema>;

export const DEFAULT_QUOTA_CONFIG = {
  // "closed_won": actual = sum of closed-won deal amounts (today's only
  // behavior). "recognized_revenue": actual = sum of recognized monthly
  // allocations from rev_rec_schedules for deals credited to the rep,
  // wired to the rev-rec engine's output rather than raw deal amount.
  attainmentBasis: "closed_won" as "closed_won" | "recognized_revenue",
  // CRM deal property (closed_won basis) or rev_rec_schedules.owner value
  // (recognized_revenue basis, which stores the same HubSpot owner id) used
  // to credit a closed deal / recognized allocation to a rep. Validated
  // against the same [a-z0-9_]+ allowlist as the rules module's
  // `sanitizeField` before interpolation into a `properties->>'...'` path.
  creditingProperty: "hubspot_owner_id",
  // HubSpot pipeline IDs to include; [] = all pipelines (today's behavior).
  pipelineScope: [] as string[],
  // Number of trailing periods (quarters/months/years, matching
  // orgSettings.quotaCadence) included in the rolling attainment window.
  lookbackPeriods: 4,
  // true (default) = ramp reps excluded from the team average, today's
  // behavior. false = ramp reps included in the team average.
  rampExcludedFromTeamAverage: true,
  // "trailing_average": calibratedExpected = current effective quota *
  // rolling average attainment (today's only behavior).
  calibrationMethod: "trailing_average" as const,
  // Named roll-up groups between rep and org. [] =
  // today's two-level rep/'team' behavior only.
  rollups: [] as QuotaRollup[],
  // Calendar-day proration policy. "none" = today's
  // behavior (quota never scaled by effectivity-date fraction).
  prorationPolicy: DEFAULT_PRORATION_POLICY as "none" | "calendar_days",
  // Attainment display tiers. [] = no tiers configured,
  // UI keeps its pre-existing unconditional styling.
  tiers: [] as QuotaTier[],
};

const quotaConfigSchema = z
  .object({
    attainmentBasis: z
      .enum(["closed_won", "recognized_revenue"])
      .default(DEFAULT_QUOTA_CONFIG.attainmentBasis),
    creditingProperty: z
      .string()
      .regex(/^[a-z0-9_]+$/, "creditingProperty must match [a-z0-9_]+")
      .default(DEFAULT_QUOTA_CONFIG.creditingProperty),
    pipelineScope: z.array(z.string()).default(DEFAULT_QUOTA_CONFIG.pipelineScope),
    lookbackPeriods: z.number().int().min(1).max(24).default(DEFAULT_QUOTA_CONFIG.lookbackPeriods),
    rampExcludedFromTeamAverage: z.boolean().default(DEFAULT_QUOTA_CONFIG.rampExcludedFromTeamAverage),
    calibrationMethod: z.enum(["trailing_average"]).default(DEFAULT_QUOTA_CONFIG.calibrationMethod),
    rollups: z.array(quotaRollupSchema).default(DEFAULT_QUOTA_CONFIG.rollups),
    prorationPolicy: prorationPolicySchema,
    tiers: z.array(quotaTierSchema).default(DEFAULT_QUOTA_CONFIG.tiers),
  })
  .strip()
  .default(DEFAULT_QUOTA_CONFIG);

// Bookings taxonomy + rule-based deal classifier + configurable measures
// See src/lib/bookings/classify.ts. `types` is an
// admin-defined, archived-not-deleted taxonomy of booking types; `rules` are
// evaluated in order (first match wins) using the shared rules module's
// in-memory evaluator so a classification rule and a drill-down filter are
// the exact same `FilterGroup`; `fallbackTypeId` catches anything no rule
// matches. The default config ships exactly two types (new_business,
// renewal) and one rule reproducing cash.ts:110's
// `dealType.toLowerCase().includes("renewal")` substring check bit-for-bit
// see classify.test.ts's legacy-parity guard. `measure`/`recognitionTiming`/
// `pipelineWeightingSource` default to today's hardcoded semantics (TCV,
// close-month, deal-probability-then-segment-winRate) so engines threading
// this config as an optional defaulted parameter compute identical output
// for an org with no bookingsConfig. `renewalDealTypeValue` is the HubSpot
// `dealtype` property value the renewals writer stamps onto a generated
// renewal deal — defaults to today's hardcoded "existingbusiness" literal
// (src/lib/renewals/engine.ts). This is orthogonal to `arrConfig.
// includedDealTypes`, which filters which deals count toward ARR at all;
// bookingsConfig only classifies deals that are already included.
const bookingsTypeSchema = z.object({
  id: z.string(),
  name: z.string(),
  archived: z.boolean().default(false),
});

export type BookingsType = z.infer<typeof bookingsTypeSchema>;

const bookingsRuleSchema = z.object({
  id: z.string(),
  typeId: z.string(),
  scope: filterGroupSchema,
});

export type BookingsRule = z.infer<typeof bookingsRuleSchema>;

const DEFAULT_BOOKINGS_TYPES: BookingsType[] = [
  { id: "new_business", name: "New Business", archived: false },
  { id: "renewal", name: "Renewal", archived: false },
];

// Mirrors cash.ts:110 exactly: `deal.dealType.toLowerCase().includes("renewal")`.
// The rules module's "contains" operator already lowercases both sides
// (see src/lib/rules/memory.ts evaluateRule), so this rule is a verbatim
// translation, not an approximation.
const DEFAULT_BOOKINGS_RULES: BookingsRule[] = [
  {
    id: "legacy_renewal_substring",
    typeId: "renewal",
    scope: { match: "all", rules: [{ field: "dealtype", operator: "contains", value: "renewal" }] },
  },
];

export const DEFAULT_BOOKINGS_CONFIG = {
  types: DEFAULT_BOOKINGS_TYPES,
  rules: DEFAULT_BOOKINGS_RULES,
  fallbackTypeId: "new_business",
  // "tcv" matches cash.ts's today-only behavior: it books the deal's total
  // contract value (dealAmountHomeCurrency, falling back to dealARR), never
  // an annualized figure. "acv" uses dealARR; "arr" is an alias of "acv" for
  // recurring-revenue-speaking orgs (same underlying field, different label).
  measure: "tcv" as "acv" | "tcv" | "arr",
  // "close_month" matches today's only behavior: cash/bookings land in the
  // deal's close-date month (cash.ts closeDate/billingStart resolution).
  recognitionTiming: "close_month" as const,
  // "deal_probability" matches today's only behavior: pipeline weighting
  // uses the deal's own probability when set, else the segment win rate
  // (cash.ts's `probability` resolution).
  pipelineWeightingSource: "deal_probability" as const,
  // Matches src/lib/renewals/engine.ts's pre-existing hardcoded literal.
  renewalDealTypeValue: "existingbusiness",
};

const bookingsConfigSchema = z
  .object({
    types: z.array(bookingsTypeSchema).default(DEFAULT_BOOKINGS_TYPES),
    rules: z.array(bookingsRuleSchema).default(DEFAULT_BOOKINGS_RULES),
    fallbackTypeId: z.string().default(DEFAULT_BOOKINGS_CONFIG.fallbackTypeId),
    measure: z.enum(["acv", "tcv", "arr"]).default(DEFAULT_BOOKINGS_CONFIG.measure),
    recognitionTiming: z.enum(["close_month"]).default(DEFAULT_BOOKINGS_CONFIG.recognitionTiming),
    pipelineWeightingSource: z.enum(["deal_probability"]).default(DEFAULT_BOOKINGS_CONFIG.pipelineWeightingSource),
    renewalDealTypeValue: z.string().default(DEFAULT_BOOKINGS_CONFIG.renewalDealTypeValue),
  })
  .strip()
  .default(DEFAULT_BOOKINGS_CONFIG);

export type BookingsConfig = z.infer<typeof bookingsConfigSchema>;

// Revenue category taxonomy + rule-based line-item/deal classifier
// See src/lib/bookings/revenue-category.ts. Replaces the
// drifted substring classifiers hand-rolled separately in
// contracted.ts/pipeline.ts (and cash.ts's TCV split) with one shared
// module: `categories` is an admin-defined, archived-not-deleted taxonomy
// (key, label, treatment, spread); `rules` are evaluated in order (first
// match wins) against a line item's properties using the shared rules
// module's in-memory evaluator, exactly like bookingsConfig.rules. A line
// item matching no rule falls back to `fallbackCategoryKey`. For deals with
// no line items, `noLineItemSplit` replaces the hardcoded 80/20
// software/services split in pipeline.ts (contracted.ts's no-line-item path
// classifies entirely as recurring, matching its own pre-existing behavior
// — see revenue-category.ts).
//
// Default rules reproduce, as a single superset, the two engines'
// independently-drifted substring lists:
//   contracted.ts: type.includes("service") || type.includes("implementation") || type.includes("one-time")
//   pipeline.ts:   type.includes("service") || type.includes("implementation")
// pipeline.ts's missing "one-time" check is a knowing, documented
// unification (see revenue-category.test.ts's per-engine legacy-parity
// guards) — pipeline.ts's own behavior for a "one-time" line item changes
// from "software" to "services" under the shared classifier, which is an
// intended correction, not a regression.
const revenueCategoryTreatmentSchema = z.enum(["recurring", "one_time"]);

const revenueCategorySchema = z.object({
  key: z.string(),
  label: z.string(),
  treatment: revenueCategoryTreatmentSchema,
  // "spread": monthly recurring value spread across the contract term
  // (matches today's software/recurring handling). "lump_sum": full value
  // recognized once, in the effective start month (matches today's
  // services/one-time handling).
  spread: z.enum(["spread", "lump_sum"]),
  archived: z.boolean().default(false),
});

export type RevenueCategory = z.infer<typeof revenueCategorySchema>;

const revenueCategoryRuleSchema = z.object({
  id: z.string(),
  categoryKey: z.string(),
  scope: filterGroupSchema,
});

export type RevenueCategoryRule = z.infer<typeof revenueCategoryRuleSchema>;

const DEFAULT_REVENUE_CATEGORIES: RevenueCategory[] = [
  { key: "software", label: "Software", treatment: "recurring", spread: "spread", archived: false },
  { key: "services", label: "Services", treatment: "one_time", spread: "lump_sum", archived: false },
];

// Mirrors the union of contracted.ts's and pipeline.ts's pre-existing
// substring checks against a line item's product_type, verbatim via the
// rules module's "contains" operator (case-insensitive, same as today's
// `.toLowerCase().includes(...)`).
const DEFAULT_REVENUE_CATEGORY_RULES: RevenueCategoryRule[] = [
  {
    id: "legacy_service_substring",
    categoryKey: "services",
    scope: { match: "any", rules: [{ field: "product_type", operator: "contains", value: "service" }] },
  },
  {
    id: "legacy_implementation_substring",
    categoryKey: "services",
    scope: { match: "any", rules: [{ field: "product_type", operator: "contains", value: "implementation" }] },
  },
  {
    id: "legacy_one_time_substring",
    categoryKey: "services",
    scope: { match: "any", rules: [{ field: "product_type", operator: "contains", value: "one-time" }] },
  },
];

const noLineItemSplitSchema = z
  .object({
    // Share of a no-line-item deal's amount classified as the recurring
    // category (0-1). Matches pipeline.ts's hardcoded 80/20 split
    // (`dealAmount * 0.8` software, `dealAmount * 0.2` services).
    recurringShare: z.number().min(0).max(1).default(0.8),
  })
  .strip();

const DEFAULT_NO_LINE_ITEM_SPLIT = { recurringShare: 0.8 };

export const DEFAULT_REVENUE_CATEGORIES_CONFIG = {
  categories: DEFAULT_REVENUE_CATEGORIES,
  rules: DEFAULT_REVENUE_CATEGORY_RULES,
  fallbackCategoryKey: "software",
  noLineItemSplit: DEFAULT_NO_LINE_ITEM_SPLIT,
};

const revenueCategoriesConfigSchema = z
  .object({
    categories: z.array(revenueCategorySchema).default(DEFAULT_REVENUE_CATEGORIES),
    rules: z.array(revenueCategoryRuleSchema).default(DEFAULT_REVENUE_CATEGORY_RULES),
    fallbackCategoryKey: z.string().default(DEFAULT_REVENUE_CATEGORIES_CONFIG.fallbackCategoryKey),
    noLineItemSplit: noLineItemSplitSchema.default(DEFAULT_NO_LINE_ITEM_SPLIT),
  })
  .strip()
  .default(DEFAULT_REVENUE_CATEGORIES_CONFIG);

// Stage outcome classification — See
// src/lib/forecast/types.ts isClosedWonStage/isClosedLostStage/isOpenStage.
// `overrides` is an admin-defined, per-stage-id map to "won" | "lost" |
// "open" — checked BEFORE the CLOSED_WON_PATTERNS/CLOSED_LOST_PATTERNS
// substring fallback, so an org whose HubSpot stage IDs don't happen to
// contain "closedwon"/"closedlost" (a custom pipeline with opaque stage
// IDs, e.g. "appointmentscheduled") can still classify correctly without
// touching the substring lists. An org with no `overrides` (the default,
// `{}`) classifies identically to today: every stage falls through to the
// pattern fallback, exactly as isClosedWonStage/isClosedLostStage/
// isOpenStage already behave. The resolver precedence in
// src/lib/forecast/resolver.ts (mapped field → raw hs_is_closed_won/
// hs_is_closed property → stage classification) is unchanged — overrides
// only change what the LAST step of that chain returns for a given stage.
const stageOutcomeSchema = z.enum(["won", "lost", "open"]);

const stageClassificationSchema = z
  .object({
    overrides: z.record(z.string(), stageOutcomeSchema).default({}),
  })
  .strip()
  .default({ overrides: {} });

export type StageOutcome = z.infer<typeof stageOutcomeSchema>;

export const DEFAULT_STAGE_CLASSIFICATION = { overrides: {} as Record<string, StageOutcome> };

// Forecast submission categories — See
// src/lib/forecast/submissions.ts. Replaces the frozen `FORECAST_CATEGORIES`
// tuple with an org-editable, archived-not-deleted list so a RevOps manager
// can rename/add categories to match how the org talks about deals (e.g.
// "MOST_LIKELY" instead of "BEST_CASE") without a code change. `id` is the
// stable value stored on `forecast_submissions.forecast_category` (the
// varchar column is unchanged); `label` is the display name. The default
// list is exactly `[COMMIT, BEST_CASE, PIPELINE]` — today's hardcoded
// FORECAST_CATEGORIES tuple, id===label — so an org with no forecastCategories
// config validates and displays identically to today. Archiving (never
// deleting) a category keeps existing submissions rendering under their
// original category.
const forecastCategorySchema = z.object({
  id: z.string(),
  label: z.string(),
  archived: z.boolean().default(false),
});

export type ForecastCategoryConfig = z.infer<typeof forecastCategorySchema>;

const DEFAULT_FORECAST_CATEGORIES: ForecastCategoryConfig[] = FORECAST_CATEGORIES.map((id) => ({
  id,
  label: id,
  archived: false,
}));

export const DEFAULT_FORECAST_CATEGORIES_CONFIG = { categories: DEFAULT_FORECAST_CATEGORIES };

const forecastCategoriesSchema = z
  .object({
    categories: z.array(forecastCategorySchema).default(DEFAULT_FORECAST_CATEGORIES),
  })
  .strip()
  .default(DEFAULT_FORECAST_CATEGORIES_CONFIG);

// Forecast engine policy + org-scoped contracted NRR + stage mappings
// See src/lib/forecast/policy.ts for the consumer-side
// accessors (getForecastPolicy, getEffectiveContractedNrr,
// resolveStageProbability/Category) and every engine this section threads
// into as an optional defaulted parameter. The schema itself lives HERE
// (not in policy.ts) to avoid a circular import: policy.ts's accessors
// need `getOrgConfigSection` from this module, so this module cannot in
// turn import policy.ts at module-init time — the same split already used
// for `stageClassification` (schema here, consumer logic in
// forecast/types.ts). `FORECAST_POLICY_DEFAULTS` lifts every hardcoded
// literal the forecast engines used before this setting existed; every field
// below defaults to exactly that value.
export const FORECAST_POLICY_DEFAULTS = {
  pipeline: {
    // pipeline.ts / cash.ts: segAssumptions?.winRate ?? 0.3
    defaultWinRate: 0.3,
    // pipeline.ts: segAssumptions?.timeToCloseAdjusted ?? 14 (months, when a
    // deal has no close date)
    defaultTimeToCloseMonths: 14,
  },
  contractTerm: {
    // contracted.ts clampTermMonths(months) / durationMonthsOverride bound
    minMonths: 12,
    maxMonths: 84,
    // contracted.ts parseTermMonths(): fallback when a term string is empty
    // or unparseable
    defaultMonths: 12,
  },
  nrr: {
    // arr.ts applyNRRToOutputs: NRR applied every N months (i % cadenceMonths === 0)
    cadenceMonths: 3,
  },
  staffing: {
    // forecasted.ts STAFFING_HORIZON_MONTHS — matches the Staffing UI's
    // generateMonthColumns() window; new pipeline generation freezes beyond it.
    horizonMonths: 24,
    // forecasted.ts computeRampedHeadcount ramp factors by months-since-hire
    // (0-indexed: index 0 = hire month, index 1 = month +1, ...). Any month
    // beyond the array's length uses the last entry (100% ramped).
    hireRampFactors: [0, 0.5, 1.0] as number[],
  },
  headcount: {
    // headcount.ts DEFAULT_RAMP_MONTHS — linear ramp from 1/rampMonths to 1.0
    rampMonths: 3,
    // headcount.ts DEFAULT_ROLE_COSTS
    roleCosts: {
      ae: 12000,
      sdr: 7000,
      csm: 9000,
      se: 11000,
      manager: 15000,
      default: 10000,
    } as Record<string, number>,
  },
};

export type ForecastPolicy = typeof FORECAST_POLICY_DEFAULTS;

// Freeze the shared engine-default constants (used directly as default function
// arguments by computeContractedRevenue et al.). Any in-place mutation now
// throws at the mutation site rather than silently corrupting every reader.
deepFreeze(DEFAULT_BOOKINGS_CONFIG);
deepFreeze(DEFAULT_REVENUE_CATEGORIES_CONFIG);
deepFreeze(FORECAST_POLICY_DEFAULTS);

const forecastPipelinePolicySchema = z
  .object({
    defaultWinRate: z.number().min(0).max(1).default(FORECAST_POLICY_DEFAULTS.pipeline.defaultWinRate),
    defaultTimeToCloseMonths: z
      .number()
      .int()
      .min(0)
      .default(FORECAST_POLICY_DEFAULTS.pipeline.defaultTimeToCloseMonths),
  })
  .strip()
  .default(FORECAST_POLICY_DEFAULTS.pipeline);

const forecastContractTermPolicySchema = z
  .object({
    minMonths: z.number().int().min(1).default(FORECAST_POLICY_DEFAULTS.contractTerm.minMonths),
    maxMonths: z.number().int().min(1).default(FORECAST_POLICY_DEFAULTS.contractTerm.maxMonths),
    defaultMonths: z.number().int().min(1).default(FORECAST_POLICY_DEFAULTS.contractTerm.defaultMonths),
  })
  .strip()
  .default(FORECAST_POLICY_DEFAULTS.contractTerm);

const forecastNrrPolicySchema = z
  .object({
    cadenceMonths: z.number().int().min(1).default(FORECAST_POLICY_DEFAULTS.nrr.cadenceMonths),
  })
  .strip()
  .default(FORECAST_POLICY_DEFAULTS.nrr);

const forecastStaffingPolicySchema = z
  .object({
    horizonMonths: z.number().int().min(1).default(FORECAST_POLICY_DEFAULTS.staffing.horizonMonths),
    hireRampFactors: z
      .array(z.number().min(0).max(1))
      .min(1)
      .default(FORECAST_POLICY_DEFAULTS.staffing.hireRampFactors),
  })
  .strip()
  .default(FORECAST_POLICY_DEFAULTS.staffing);

const forecastHeadcountPolicySchema = z
  .object({
    rampMonths: z.number().int().min(1).default(FORECAST_POLICY_DEFAULTS.headcount.rampMonths),
    roleCosts: z.record(z.string(), z.number().min(0)).default(FORECAST_POLICY_DEFAULTS.headcount.roleCosts),
  })
  .strip()
  .default(FORECAST_POLICY_DEFAULTS.headcount);

const forecastPolicySchema = z
  .object({
    pipeline: forecastPipelinePolicySchema,
    contractTerm: forecastContractTermPolicySchema,
    nrr: forecastNrrPolicySchema,
    staffing: forecastStaffingPolicySchema,
    headcount: forecastHeadcountPolicySchema,
  })
  .strip()
  .default(FORECAST_POLICY_DEFAULTS);

// Org-configurable stage -> probability/category mapping, seeded from
// `schemaSnapshot.pipelines[].stages[].probability` (see
// src/app/api/setup/pipeline-detect/route.ts's suggestStageOutcome for the
// existing schemaSnapshot read pattern this mirrors). Consumed by the
// pipeline/cash engines as a fallback, checked BEFORE the hardcoded
// `defaultWinRate`/`defaultTimeToCloseMonths` fallback and used only when a
// deal carries no explicit probability of its own (resolver.ts's field
// mapping fast-path — `deal.dealProbability > 0` — is never bypassed; a
// stage mapping only fills the gap the fast-path already leaves for a
// zero/unset probability). `category` assigns a forecast submission
// category (see src/lib/forecast/submissions.ts FORECAST_CATEGORIES) that
// the UI can pre-select for a deal in that stage. An org with no
// `stageMappings` (the default, `{}`) leaves every consumer's behavior
// identical to before this config existed.
const stageMappingEntrySchema = z
  .object({
    probability: z.number().min(0).max(1).optional(),
    category: z.string().optional(),
  })
  .strip();

export type StageMappingEntry = z.infer<typeof stageMappingEntrySchema>;

const forecastStageMappingsSchema = z.record(z.string(), stageMappingEntrySchema).default({});

export const DEFAULT_FORECAST_STAGE_MAPPINGS: Record<string, StageMappingEntry> = {};

// Replaces the single GLOBAL `app_config.contracted_nrr` row (a multi-tenant
// leak — every org shared one value) with an org-scoped default here plus a
// per-scenario override column (`forecast_scenarios.contractedNrr`, see
// src/lib/db/forecast-schema.ts). src/lib/forecast/policy.ts's
// `getEffectiveContractedNrr` implements the read fallback: scenario
// override -> org default -> legacy global `app_config` row -> 1.0, so a
// value a single-tenant install set before this change still resolves to the
// same number.
const forecastContractedNrrSchema = z.number().min(0).max(5).nullable().default(null);

// Custom computed metrics — Read-time-only: evaluated
// against the 27 MonthlyOutput fields plus resolved drivers (see
// src/lib/forecast/drivers.ts) via the safe formula DSL (src/lib/formula/,
// never eval/new Function), and appended to the scenario GET
// response (src/app/api/forecast/scenarios/[id]/route.ts). No
// forecast_outputs column is ever added for a custom metric (the
// migration journal is frozen for that table) — an org with no
// `customMetrics` (the default, `[]`) means the evaluation loop never runs,
// so the response is byte-identical to before this section existed.
// Archived (never deleted) so a dashboard/export referencing a since-removed
// metric key degrades to simply not finding that key, never a broken
// historical reference.
const customMetricSchema = z.object({
  key: z.string(),
  label: z.string(),
  formula: z.string(),
  archived: z.boolean().default(false),
});

export type CustomMetric = z.infer<typeof customMetricSchema>;

export const DEFAULT_CUSTOM_METRICS: CustomMetric[] = [];

// Named 12-weight seasonality curves — Each curve is
// exactly 12 non-negative weights (Jan..Dec, calendar-month indexed) that
// the forecasted/pipeline engines apply, opt-in, when a scenario selects the
// curve by name (`forecast_scenarios.seasonalityCurve`). Weights are
// normalized to shares of their own sum at apply time (see
// src/lib/forecast/drivers.ts's resolveSeasonalityWeights), so [1,1,...,1]
// (flat, 12 ones) is mathematically the identity curve — spreads a month's
// value evenly across the year exactly like today's unphased arithmetic
// and is what every consumer uses when a scenario has no curve selected
// (`seasonalityCurve: null`), which is the only behavior that exists before
// this section did.
const seasonalityCurveWeightsSchema = z
  .array(z.number().min(0))
  .length(12, "Seasonality curve must have exactly 12 weights")
  .refine((weights) => weights.some((w) => w > 0), {
    message: "Curve must have at least one positive weight",
  });

export type SeasonalityCurve = number[];

export const DEFAULT_SEASONALITY_CURVES: Record<string, SeasonalityCurve> = {};

const seasonalityCurvesSchema = z
  .record(z.string(), seasonalityCurveWeightsSchema)
  .default(DEFAULT_SEASONALITY_CURVES);

// Multi-method forecast registry — See
// src/lib/forecast/methods/ for the pure per-method functions and
// src/app/api/forecast/multi-method/route.ts for the consumer. Today's route
// hardcodes exactly two methods (weighted pipeline over open deals closing
// this quarter, and the baseline scenario's total for the same quarter),
// blended into a confidence label via two hardcoded diff thresholds (10%/25%
// of the larger value). `MULTI_METHOD_DEFAULTS` lifts those literals verbatim
// so an org with no `orgConfig.forecast.multiMethod` computes the identical
// two-method response with identical confidence thresholds and the identical
// current-quarter window — the two additional methods (forecast_submissions
// rollup, weekly-snapshot trend projection) exist in the registry but ship
// disabled by default (`enabled: false`), so they never run or affect the
// response for an unconfigured org.
const MULTI_METHOD_KEYS = ["weighted_pipeline", "scenario_model", "submissions_rollup", "trend_projection"] as const;
export type MultiMethodKey = (typeof MULTI_METHOD_KEYS)[number];

const multiMethodEntrySchema = z.object({
  enabled: z.boolean(),
  weight: z.number().min(0),
});

export type MultiMethodEntry = z.infer<typeof multiMethodEntrySchema>;

// "current_quarter" is today's only hardcoded window (both the pipeline SQL
// filter and the scenario-output month filter derive it from `new Date()`).
const multiMethodWindowSchema = z.enum(["current_quarter", "current_month", "current_year"]);

export const DEFAULT_MULTI_METHOD_CONFIG = {
  methods: {
    weighted_pipeline: { enabled: true, weight: 1 } as MultiMethodEntry,
    scenario_model: { enabled: true, weight: 1 } as MultiMethodEntry,
    submissions_rollup: { enabled: false, weight: 1 } as MultiMethodEntry,
    trend_projection: { enabled: false, weight: 1 } as MultiMethodEntry,
  } as Record<MultiMethodKey, MultiMethodEntry>,
  window: "current_quarter" as "current_quarter" | "current_month" | "current_year",
  // Today's hardcoded confidence bands: diff / max(a, b) < highThreshold ->
  // "high"; < lowThreshold -> "medium"; else "low". Renamed generically since
  // the registry can blend more than two methods' pairwise max diff.
  confidenceThresholds: { high: 0.1, low: 0.25 },
};

const multiMethodSchema = z
  .object({
    methods: z.record(z.enum(MULTI_METHOD_KEYS), multiMethodEntrySchema).default(DEFAULT_MULTI_METHOD_CONFIG.methods),
    window: multiMethodWindowSchema.default(DEFAULT_MULTI_METHOD_CONFIG.window),
    confidenceThresholds: z
      .object({
        high: z.number().min(0).max(1).default(DEFAULT_MULTI_METHOD_CONFIG.confidenceThresholds.high),
        low: z.number().min(0).max(1).default(DEFAULT_MULTI_METHOD_CONFIG.confidenceThresholds.low),
      })
      .strip()
      .default(DEFAULT_MULTI_METHOD_CONFIG.confidenceThresholds),
  })
  .strip()
  .default(DEFAULT_MULTI_METHOD_CONFIG);

export type MultiMethodConfig = z.infer<typeof multiMethodSchema>;

export const DEFAULT_FORECAST_CONFIG = {
  policy: FORECAST_POLICY_DEFAULTS,
  stageMappings: DEFAULT_FORECAST_STAGE_MAPPINGS,
  // null = no org-level default set; falls through to the legacy global
  // app_config.contracted_nrr row, then to 1.0. Non-null overrides the
  // legacy global row for this org only, fixing the multi-tenant leak.
  contractedNrr: null as number | null,
  // [] = no custom metrics defined; the scenario GET route's evaluation
  // loop never runs, so the response shape is unchanged from before this
  // section existed.
  customMetrics: DEFAULT_CUSTOM_METRICS,
  // {} = no named curves defined; a scenario's seasonalityCurve (if set)
  // simply won't resolve to anything and the engines fall back to flat.
  seasonalityCurves: DEFAULT_SEASONALITY_CURVES,
  // See MULTI_METHOD_DEFAULTS comment above — reproduces today's two-method,
  // two-threshold, current-quarter /api/forecast/multi-method response.
  multiMethod: DEFAULT_MULTI_METHOD_CONFIG,
};

const forecastSchema = z
  .object({
    policy: forecastPolicySchema,
    stageMappings: forecastStageMappingsSchema,
    contractedNrr: forecastContractedNrrSchema,
    customMetrics: z.array(customMetricSchema).default(DEFAULT_CUSTOM_METRICS),
    seasonalityCurves: seasonalityCurvesSchema,
    multiMethod: multiMethodSchema,
  })
  .strip()
  .default(DEFAULT_FORECAST_CONFIG);

export type ForecastConfig = z.infer<typeof forecastSchema>;

// Org-defined NLQ field aliases — See
// src/lib/nlq/engine.ts getEffectiveFieldAliases. Merged UNDER the hardcoded
// `FIELD_ALIASES` table (an org alias sharing a built-in phrase overrides it;
// any other phrase is additive) — the same defaults-merge shape as
// `getEffectiveMetrics`. An alias value must be a `properties->>'field'`
// JSONB path (validated so a malformed value can never reach the LLM prompt
// or the rule-based parser as literal SQL). An org with no `nlq.aliases` (the
// default, `{}`) resolves NLQ's field-alias table to exactly today's
// `FIELD_ALIASES`, unchanged.
const NLQ_ALIAS_VALUE_PATTERN = /^properties->>'[a-z0-9_]+'$/;

const nlqAliasesSchema = z
  .record(z.string(), z.string().regex(NLQ_ALIAS_VALUE_PATTERN, "alias value must be a properties->>'field_name' JSONB path"))
  .default({});

export const DEFAULT_NLQ_CONFIG = { aliases: {} as Record<string, string> };

const nlqSchema = z
  .object({
    aliases: nlqAliasesSchema,
  })
  .strip()
  .default(DEFAULT_NLQ_CONFIG);

export type NlqConfig = z.infer<typeof nlqSchema>;

// Lightweight tag taxonomy — A flat, org-defined list of
// tag labels offered to the client-side tag pickers on segments, metrics,
// recipes, and saved views (see each table's additive `tags` jsonb column).
// Tags are informational only: they are never read by any engine and never
// enter generated SQL — filtering by tag is a client-side list filter over
// the `tags` array already present on the fetched rows. An org with no
// `tags.registry` (the default, `[]`) means the tag picker offers no presets
// (free-text tagging still works; this registry only powers autocomplete).
const tagDefinitionSchema = z.object({
  key: z.string(),
  label: z.string(),
  color: z.string().default("#6366f1"),
});

export type TagDefinition = z.infer<typeof tagDefinitionSchema>;

export const DEFAULT_TAGS_CONFIG = { registry: [] as TagDefinition[] };

const tagsSchema = z
  .object({
    registry: z.array(tagDefinitionSchema).default(DEFAULT_TAGS_CONFIG.registry),
  })
  .strip()
  .default(DEFAULT_TAGS_CONFIG);

export type TagsConfig = z.infer<typeof tagsSchema>;

// Modules as org entitlements —. Which product
// areas an org has turned on. Absent or malformed storage resolves to today's
// behavior: RevOps on, GTM and Quoting off. At least one module must stay on,
// so an admin cannot lock the org out of every page. `enabled` is strict so a
// misspelled module key is rejected on write instead of silently ignored; a
// write must send the whole `enabled` object because the generic PUT merges
// at the top level only.
export const DEFAULT_MODULES_CONFIG = {
  enabled: { revops: true, gtm: false, quoting: false },
  quotingPricing: false,
  quotingPriceBook: false,
};

const modulesEnabledSchema = z
  .object({
    revops: z.boolean().default(true),
    gtm: z.boolean().default(false),
    quoting: z.boolean().default(false),
  })
  .strict()
  .refine((e) => MODULE_KEYS.some((key) => e[key]), {
    message: "At least one module must stay enabled",
  });

const modulesSchema = z
  .object({
    enabled: modulesEnabledSchema.default(DEFAULT_MODULES_CONFIG.enabled),
    quotingPricing: z.boolean().default(DEFAULT_MODULES_CONFIG.quotingPricing),
    quotingPriceBook: z.boolean().default(DEFAULT_MODULES_CONFIG.quotingPriceBook),
  })
  .strip()
  .default(DEFAULT_MODULES_CONFIG);

export type ModulesConfig = z.infer<typeof modulesSchema>;

// ─── Registry ───────────────────────────────────────────────────

export interface ConfigSectionDef<T> {
  key: string;
  schema: z.ZodType<T>;
  defaults: T;
  description: string;
  adminOnly: boolean;
  /**
   * "nested" (default): section is stored under orgConfig[key].
   * "flat": section's fields are stored at the top level of orgConfig
   * (only notificationTransport today — legacy storage predates
   * namespacing and is preserved as-is per the backward-compat guarantee).
   */
  sectionStorage?: "nested" | "flat";
  /**
   * logAuditEvent entityType to use for this section's audit rows. Defaults
   * to the section key. Set explicitly when migrating an existing hand-rolled
   * route onto the generic handler so audit entityType strings (which
   * pre-existing queries/dashboards may filter on) don't change underfoot.
   */
  auditEntityType?: string;
  /**
   * Read-time schema migration.
   * Pure and
   * idempotent: given whatever shape is actually stored (current shape,
   * a legacy pre-migration shape, or anything malformed), return a shape
   * closer to (or already at) the section's current schema. Runs BEFORE
   * schema validation in `resolveConfigSection`, unconditionally — because
   * it is idempotent, running it against already-current data must be a
   * no-op, so no version gate is needed to decide whether to run it.
   * Never deletes unrecognized keys; only adds/renames-with-alias per the
   * additive-only schema rule. The migrated shape is persisted opportunistically
   * the next time the section is written (see the generic PUT route),
   * never via a bulk backfill pass.
   */
  migrate?: (raw: unknown) => unknown;
  /**
   * Optional UI hints for <ConfigSectionPanel>. Per-field label
   * and help text keyed by the section schema's field name; a field with no
   * entry here still renders (the panel falls back to a title-cased key),
   * so adding hints is purely additive polish, never a requirement to make
   * a new section render. `recordItemLabel` names one entry of a record
   * field (e.g. "Flag" for `features`, whose keys are flag names).
   */
  uiHints?: {
    title?: string;
    fields?: Record<string, { label?: string; helpText?: string; recordItemLabel?: string }>;
  };
  /**
   * Marks a section as carrying transport credentials or other secrets
   * (only `notificationTransport`'s `slackWebhookUrl` today). Config export
   * (src/app/api/settings/export/route.ts) skips any section with
   * this flag set entirely, by default — never partially redacts a section,
   * so there is no risk of a new secret field silently leaking because it
   * wasn't individually denylisted.
   */
  containsSecrets?: boolean;
}

/**
 * Version-0 read-time migration for `dataQuality.categories`: the settings
 * UI (src/components/settings/data-quality-tab.tsx) has always labeled the
 * built-in "validity" category as "format", so orgs may have stored a
 * `categories.format` override that the engine's `getCategoryConfig` only
 * matches via `normalizeCategoryKey`'s `CATEGORY_ALIASES` (format→validity)
 * lookup at READ time in the engine. This migration makes that alias a
 * property of config SHAPE, not just of the one call site that happened to
 * apply it: it renames a stored `format` key to `validity` (keeping
 * `validity`'s override if both happen to be present — `validity` is the
 * canonical key) so every future reader sees the canonical shape without
 * needing to know about the alias. Idempotent: a `categories` map with no
 * `format` key round-trips unchanged.
 */
function migrateDataQualityCategories(raw: unknown): unknown {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const section = raw as Record<string, unknown>;
  const categories = section.categories;
  if (categories === null || typeof categories !== "object" || Array.isArray(categories)) {
    return raw;
  }
  const cats = categories as Record<string, unknown>;
  if (!("format" in cats)) return raw;

  const { format, ...rest } = cats;
  const migratedCategories: Record<string, unknown> = {
    ...rest,
    // "validity" (if already present) wins — it's the canonical key.
    validity: "validity" in rest ? rest.validity : format,
  };

  return { ...section, categories: migratedCategories };
}

// Type-erased view of a section def, used where the section key is only
// known at runtime (e.g. the generic [key] route) rather than as a
// statically-narrowed `K extends ConfigSectionKey`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyConfigSectionDef = ConfigSectionDef<any>;

function defineSection<T>(def: ConfigSectionDef<T>): ConfigSectionDef<T> {
  return def;
}

export const CONFIG_REGISTRY = {
  orgSettings: defineSection({
    key: "orgSettings",
    schema: orgSettingsSchema,
    defaults: DEFAULT_ORG_SETTINGS,
    description: "Org-wide settings: fiscal year start, default currency, default pipeline, quota cadence.",
    adminOnly: true,
    // Preserves the pre-migration entityType from settings/org/route.ts.
    auditEntityType: "org_settings",
  }),
  arrConfig: defineSection({
    key: "arrConfig",
    schema: arrConfigSchema,
    defaults: DEFAULT_ARR_CONFIG,
    description: "ARR calculation configuration: deal filters, methodology, term inference, active window.",
    adminOnly: true,
  }),
  dataQuality: defineSection({
    key: "dataQuality",
    schema: dataQualitySchema,
    defaults: {
      categories: DEFAULT_DQ_CATEGORIES,
      alertChannels: DEFAULT_DQ_ALERT_CHANNELS,
      alertThreshold: DEFAULT_DQ_ALERT_THRESHOLD,
    },
    description: "Data quality scoring: per-category enable/severity/weight, alert channels and threshold.",
    adminOnly: false,
    migrate: migrateDataQualityCategories,
  }),
  fieldVisibility: defineSection({
    key: "fieldVisibility",
    schema: fieldVisibilitySchema,
    defaults: { fieldVisibility: {} },
    description: "Role-based field visibility, keyed by \"{objectType}.{fieldName}\".",
    adminOnly: true,
  }),
  roleViews: defineSection({
    key: "roleViews",
    schema: roleViewsSchema,
    defaults: DEFAULT_ROLE_VIEWS,
    description: "Per-role hidden-page navigation config.",
    adminOnly: true,
  }),
  notificationTransport: defineSection({
    key: "notificationTransport",
    schema: notificationTransportSchema,
    defaults: DEFAULT_NOTIFICATION_TRANSPORT,
    description: "Notification transport config: Slack webhook, email from/recipients.",
    adminOnly: false,
    sectionStorage: "flat",
    containsSecrets: true,
  }),
  features: defineSection({
    key: "features",
    schema: featuresSchema,
    defaults: DEFAULT_FEATURES,
    description: "Dark-launch feature flags. All flags default off until explicitly enabled.",
    adminOnly: true,
    uiHints: {
      title: "Feature Flags",
      fields: {
        features: {
          label: "Flags",
          helpText: "Each flag defaults off. Enable a flag to opt this org into a dark-launched surface.",
          recordItemLabel: "Flag",
        },
      },
    },
  }),
  quotaConfig: defineSection({
    key: "quotaConfig",
    schema: quotaConfigSchema,
    defaults: DEFAULT_QUOTA_CONFIG,
    description:
      "Quota attainment basis (closed-won or recognized revenue), crediting property, pipeline scope, lookback periods, ramp handling, and calibration method.",
    adminOnly: true,
    uiHints: {
      title: "Quota Attainment",
      fields: {
        attainmentBasis: {
          label: "Attainment Basis",
          helpText: "closed_won counts closed-won deal amounts (default). recognized_revenue counts recognized rev-rec allocations instead.",
        },
        creditingProperty: {
          label: "Crediting Property",
          helpText: "The property used to credit a deal or recognized allocation to a rep. Defaults to hubspot_owner_id.",
        },
        pipelineScope: {
          label: "Pipeline Scope",
          helpText: "HubSpot pipeline IDs to include in attainment/coverage. Empty means all pipelines.",
          recordItemLabel: "Pipeline",
        },
        lookbackPeriods: {
          label: "Lookback Periods",
          helpText: "Number of trailing periods (matching the quota cadence) in the rolling attainment window. Defaults to 4.",
        },
        rampExcludedFromTeamAverage: {
          label: "Exclude Ramp Reps From Team Average",
          helpText: "When enabled (default), reps currently ramping are excluded from the team average attainment.",
        },
        calibrationMethod: {
          label: "Calibration Method",
          helpText: "How calibratedExpected is derived from rolling attainment. Only trailing_average is available today.",
        },
        rollups: {
          label: "Roll-Up Groups",
          helpText: "Named groups of reps aggregated between the rep and org levels. Empty means today's two-level rep/team hierarchy only.",
          recordItemLabel: "Roll-Up Group",
        },
        prorationPolicy: {
          label: "Proration Policy",
          helpText: "none (default) never scales quota by partial-period effectivity. calendar_days scales a quota row by active-days fraction when effectivity dates are set on it.",
        },
        tiers: {
          label: "Attainment Display Tiers",
          helpText: "Color-coded attainment bands shown in the UI. Empty means no tier coloring — presentation only, never affects computed numbers.",
          recordItemLabel: "Tier",
        },
      },
    },
  }),
  revRec: defineSection({
    key: "revRec",
    schema: revRecSchema,
    defaults: DEFAULT_REV_REC_CONFIG,
    description:
      "Revenue recognition: default method plus custom curves, scoped policies, term/start/proration/rounding/as-of, and leakage tolerance/basis.",
    adminOnly: true,
    uiHints: {
      title: "Revenue Recognition",
      fields: {
        defaultMethod: {
          label: "Default Method",
          helpText: "straight_line, front_loaded, back_loaded, or the name of a custom curve below. Used as the fallback when no policy matches.",
        },
        customCurves: {
          label: "Custom Curves",
          helpText: "Named lists of non-negative monthly weights (1-120 entries), normalized at recognition time.",
          recordItemLabel: "Curve",
        },
        policies: {
          label: "Recognition Policies",
          helpText: "Ordered rules scoping a method to matching deals/line items. First match wins; unmatched records use the default method.",
          recordItemLabel: "Policy",
        },
        termResolution: {
          label: "Term Resolution",
          helpText: "Override default term months and the term cap. Unset uses the line item's own term/billing period.",
        },
        startBasis: {
          label: "Start Basis",
          helpText: "Overrides the recognition start date basis (first_of_next_month, close_date, billing_start_date). Unset preserves today's line-item-driven start date.",
        },
        proration: {
          label: "Proration",
          helpText: "Enable daily proration with a day-count convention instead of whole calendar-month allocation.",
        },
        rounding: {
          label: "Rounding",
          helpText: "Which month absorbs the rounding remainder so a schedule sums exactly to its total.",
        },
        asOf: {
          label: "As-Of Date",
          helpText: "Pins the recognized/unrecognized boundary to a specific date instead of today — for reproducing a historical close.",
        },
        leakage: {
          label: "Leakage Tolerance",
          helpText: "Cents of tolerance before a schedule/deal amount mismatch is flagged, and which currency basis to compare.",
        },
      },
    },
  }),
  bookingsConfig: defineSection({
    key: "bookingsConfig",
    schema: bookingsConfigSchema,
    defaults: DEFAULT_BOOKINGS_CONFIG,
    description:
      "Bookings taxonomy and rule-based deal classifier: booking types, ordered classification rules, fallback type, and measure/recognition/weighting knobs.",
    adminOnly: true,
    uiHints: {
      title: "Bookings & Deal Classification",
      fields: {
        types: {
          label: "Booking Types",
          helpText: "Admin-defined taxonomy of booking types. Archive instead of delete to preserve historical classification.",
          recordItemLabel: "Type",
        },
        rules: {
          label: "Classification Rules",
          helpText: "Ordered rules scoping a booking type to matching deals. First match wins; unmatched deals use the fallback type.",
          recordItemLabel: "Rule",
        },
        fallbackTypeId: {
          label: "Fallback Type",
          helpText: "Booking type assigned to a deal that matches no rule. Defaults to new_business.",
        },
        measure: {
          label: "Booking Measure",
          helpText: "acv, tcv (default), or arr — which deal value basis bookings are computed from.",
        },
        recognitionTiming: {
          label: "Recognition Timing",
          helpText: "When a booking lands in a period. Only close_month is available today.",
        },
        pipelineWeightingSource: {
          label: "Pipeline Weighting Source",
          helpText: "How open pipeline is probability-weighted. Only deal_probability (deal value, falling back to segment win rate) is available today.",
        },
        renewalDealTypeValue: {
          label: "Renewal Deal Type Value",
          helpText: "The HubSpot dealtype property value stamped onto generated renewal deals. Defaults to existingbusiness.",
        },
      },
    },
  }),
  revenueCategoriesConfig: defineSection({
    key: "revenueCategoriesConfig",
    schema: revenueCategoriesConfigSchema,
    defaults: DEFAULT_REVENUE_CATEGORIES_CONFIG,
    description:
      "Revenue category taxonomy and rule-based line-item classifier: categories (recurring/one-time, spread/lump-sum), ordered classification rules, fallback category, and the no-line-item deal split.",
    adminOnly: true,
    uiHints: {
      title: "Revenue Categories",
      fields: {
        categories: {
          label: "Revenue Categories",
          helpText: "Admin-defined taxonomy of revenue categories. Archive instead of delete to preserve historical classification.",
          recordItemLabel: "Category",
        },
        rules: {
          label: "Classification Rules",
          helpText: "Ordered rules scoping a category to matching line items. First match wins; unmatched line items use the fallback category.",
          recordItemLabel: "Rule",
        },
        fallbackCategoryKey: {
          label: "Fallback Category",
          helpText: "Category assigned to a line item that matches no rule. Defaults to software.",
        },
        noLineItemSplit: {
          label: "No-Line-Item Split",
          helpText: "Recurring-category share (0-1) used to split a deal's amount when it has no line items. Defaults to 0.8 (80/20).",
        },
      },
    },
  }),
  stageClassification: defineSection({
    key: "stageClassification",
    schema: stageClassificationSchema,
    defaults: DEFAULT_STAGE_CLASSIFICATION,
    description:
      "Per-stage won/lost/open overrides, checked before the built-in closed-won/closed-lost substring pattern fallback.",
    adminOnly: true,
    uiHints: {
      title: "Stage Classification",
      fields: {
        overrides: {
          label: "Stage Overrides",
          helpText: "Map a HubSpot stage ID to won, lost, or open. Unmapped stages fall back to the built-in substring patterns (e.g. \"closedwon\").",
          recordItemLabel: "Stage",
        },
      },
    },
  }),
  forecastCategories: defineSection({
    key: "forecastCategories",
    schema: forecastCategoriesSchema,
    defaults: DEFAULT_FORECAST_CATEGORIES_CONFIG,
    description:
      "Org-editable forecast submission categories. Default is exactly [COMMIT, BEST_CASE, PIPELINE]. Archive instead of delete to preserve historical submissions.",
    adminOnly: true,
    uiHints: {
      title: "Forecast Categories",
      fields: {
        categories: {
          label: "Submission Categories",
          helpText: "Admin-defined forecast categories (e.g. COMMIT, BEST_CASE, PIPELINE). Archive instead of delete to preserve historical submissions.",
          recordItemLabel: "Category",
        },
      },
    },
  }),
  forecast: defineSection({
    key: "forecast",
    schema: forecastSchema,
    defaults: DEFAULT_FORECAST_CONFIG,
    description:
      "Forecast engine policy (win-rate/time-to-close fallbacks, contract term bounds, NRR cadence, staffing horizon/ramp, headcount role costs), org-scoped contracted NRR default, stage->probability/category mappings, custom computed metrics, named seasonality curves, and the multi-method forecast blend registry.",
    adminOnly: true,
    uiHints: {
      title: "Forecast Policy",
      fields: {
        policy: {
          label: "Engine Policy",
          helpText: "Pipeline fallbacks, contract term bounds, NRR cadence, staffing horizon/ramp, and headcount role costs. Defaults match today's hardcoded engine behavior.",
        },
        stageMappings: {
          label: "Stage Mappings",
          helpText: "Per-stage probability and forecast category, seeded from the detected pipeline schema. Only used when a deal has no explicit probability of its own.",
          recordItemLabel: "Stage",
        },
        contractedNrr: {
          label: "Contracted NRR",
          helpText: "Org-level default net revenue retention multiplier applied to contracted renewals (1.0 = 100%). A scenario can override this value. Unset falls back to the legacy global setting, then 1.0.",
        },
        customMetrics: {
          label: "Custom Metrics",
          helpText: "Formulas evaluated read-time over the 27 forecast output fields and driver values, appended to the scenario response. Empty means no custom metrics.",
          recordItemLabel: "Metric",
        },
        seasonalityCurves: {
          label: "Seasonality Curves",
          helpText: "Named 12-weight monthly phasing curves a scenario can select. Empty means no curves are available (flat phasing only).",
          recordItemLabel: "Curve",
        },
        multiMethod: {
          label: "Multi-Method Forecast",
          helpText: "Enable/weight the methods blended into /api/forecast/multi-method, plus the window and confidence thresholds. Defaults to today's two methods (weighted pipeline, scenario model) over the current quarter.",
        },
      },
    },
  }),
  nlq: defineSection({
    key: "nlq",
    schema: nlqSchema,
    defaults: DEFAULT_NLQ_CONFIG,
    description:
      "Natural-language query field aliases, merged under the built-in alias table. Empty means NLQ resolves fields exactly as it does today.",
    adminOnly: true,
    uiHints: {
      title: "NLQ Field Aliases",
      fields: {
        aliases: {
          label: "Field Aliases",
          helpText: "Map a phrase (e.g. \"deal size\") to a properties->>'field_name' JSONB path. Overrides a built-in alias sharing the same phrase; any other phrase is additive.",
          recordItemLabel: "Alias",
        },
      },
    },
  }),
  tags: defineSection({
    key: "tags",
    schema: tagsSchema,
    defaults: DEFAULT_TAGS_CONFIG,
    description:
      "Org-defined tag registry offered to tag pickers on segments, metrics, recipes, and saved views. Informational only — never affects computed numbers or generated SQL.",
    adminOnly: false,
    uiHints: {
      title: "Tags",
      fields: {
        registry: {
          label: "Tag Registry",
          helpText: "Named tags with a display color, offered as autocomplete suggestions. Empty means free-text tagging only.",
          recordItemLabel: "Tag",
        },
      },
    },
  }),
  modules: defineSection({
    key: "modules",
    schema: modulesSchema,
    defaults: DEFAULT_MODULES_CONFIG,
    description:
      "Which product modules (RevOps, GTM, Quoting) this organization has turned on. At least one must stay on. Default is RevOps only.",
    adminOnly: true,
    uiHints: {
      title: "Modules",
      fields: {
        enabled: {
          label: "Enabled Modules",
          helpText: "Turn a module off to hide its menu entries, redirect its pages and return 404 from its API routes.",
        },
        quotingPricing: {
          label: "Quoting Pricing",
          helpText: "Enables the pricing sub-capability of Quoting. Only takes effect while Quoting is on.",
        },
        quotingPriceBook: {
          label: "Quoting Price Book",
          helpText: "Prices every line of a product that has an active price book entry by that entry. Only takes effect while Quoting Pricing is on.",
        },
      },
    },
  }),
} as const;

export type ConfigSectionKey = keyof typeof CONFIG_REGISTRY;

export function isConfigSectionKey(key: string): key is ConfigSectionKey {
  return Object.prototype.hasOwnProperty.call(CONFIG_REGISTRY, key);
}

// ─── Schema version stamp ───────────────────────────────────────
// orgConfig._meta.schemaVersion. Absent means version 0
// today's legacy shapes, first-class forever. The stamp is a
// diagnostic/intent marker, not a gate: `migrate` hooks are pure and
// idempotent and always run regardless of the stamp, so a missing or stale
// stamp never blocks a correct read. The stamp is written opportunistically
// (see the generic PUT route) whenever any section is saved, never via a
// bulk backfill.

export const CURRENT_SCHEMA_VERSION = 1;

export interface OrgConfigMeta {
  schemaVersion: number;
}

/** Absent `_meta` (or absent `_meta.schemaVersion`) resolves to version 0. */
export function getSchemaVersion(orgConfig: Record<string, unknown> | null | undefined): number {
  const meta = orgConfig?._meta as Partial<OrgConfigMeta> | undefined;
  const version = meta?.schemaVersion;
  return typeof version === "number" && Number.isFinite(version) ? version : 0;
}

/**
 * Stamp `orgConfig._meta.schemaVersion` to the current version. Called
 * opportunistically by the generic PUT route on every successful write
 * never as a standalone bulk migration.
 */
export function stampSchemaVersion(orgConfig: Record<string, unknown>): Record<string, unknown> {
  return { ...orgConfig, _meta: { ...(orgConfig._meta as object), schemaVersion: CURRENT_SCHEMA_VERSION } };
}

// ─── Accessor ───────────────────────────────────────────────────

/**
 * Load a section of `organizations.orgConfig`, merged under the registered
 * defaults. Never throws — a malformed/legacy stored shape falls back to
 * `defaults` per-field via Zod's lenient parse; unknown keys within the
 * section are stripped (this accessor's read path only — writes preserve
 * unknown top-level orgConfig keys, matching the existing spread-merge).
 */
export async function getOrgConfigSection<K extends ConfigSectionKey>(
  orgId: string,
  key: K
): Promise<z.infer<(typeof CONFIG_REGISTRY)[K]["schema"]>> {
  type Section = z.infer<(typeof CONFIG_REGISTRY)[K]["schema"]>;
  const def = CONFIG_REGISTRY[key] as ConfigSectionDef<Section>;

  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, orgId),
  });

  const orgConfig = (org?.orgConfig as Record<string, unknown>) ?? {};
  const raw = def.sectionStorage === "flat" ? orgConfig : orgConfig[key];

  return resolveConfigSection(def, raw);
}

/**
 * Pure resolver used by `getOrgConfigSection` and by tests: given a section
 * definition and a raw stored value (possibly undefined/null/malformed),
 * return the defaults-merged, schema-validated section value. Never throws.
 */
export function resolveConfigSection<T>(def: ConfigSectionDef<T>, raw: unknown): T {
  // Read-time migration runs first, on whatever shape is actually stored
  // (current, legacy, or malformed) — pure and idempotent, so running it on
  // already-current data must be a no-op. See ConfigSectionDef.migrate and
  //
  const migrated = def.migrate ? def.migrate(raw) : raw;

  // Pass `undefined` (not `{}`) when nothing is stored or the stored value
  // is malformed, so the section schema's top-level `.default()` applies.
  // This matters for sections whose schema is `z.record(...)` (roleViews,
  // dataQuality.categories): `{}` is itself a valid, fully-populated empty
  // record to Zod, so passing it would short-circuit the registered
  // default instead of falling back to it. Every registered schema carries
  // a top-level `.default()` equal to the section's `defaults` for exactly
  // this reason.
  const candidate =
    migrated !== null && typeof migrated === "object" && !Array.isArray(migrated)
      ? migrated
      : undefined;
  const parsed = def.schema.safeParse(candidate);
  // Deep-clone the resolved value so every caller owns an independent object
  // graph. Zod applies object `.default(...)`s BY REFERENCE, so without this a
  // resolved section shares nested references (e.g. `policy.contractTerm`) with
  // the shared DEFAULT_* constants; a caller that mutates its resolved section
  // would then corrupt those defaults for every other caller — a
  // cross-request / cross-test pollution bug that made the suite flaky
  // (`contracted.test.ts` intermittently saw a mutated term clamp,
  // reading 120000 where the clamped default yields 0).
  if (parsed.success) {
    return structuredClone(parsed.data) as T;
  }
  // Legacy/malformed shape: fall back to defaults for the whole section
  // rather than throwing. This matches the backward-compatibility guarantee — a computation
  // reading a bad stored config must degrade safely, never crash.
  return structuredClone(def.defaults);
}

/**
 * Merge a validated section update into the org's stored orgConfig, honoring
 * `sectionStorage`. Returns the full orgConfig object ready to persist.
 */
export function mergeConfigSectionIntoOrgConfig<K extends ConfigSectionKey>(
  currentOrgConfig: Record<string, unknown>,
  key: K,
  merged: z.infer<(typeof CONFIG_REGISTRY)[K]["schema"]>
): Record<string, unknown> {
  const def = CONFIG_REGISTRY[key];
  if (def.sectionStorage === "flat") {
    return { ...currentOrgConfig, ...merged };
  }
  return { ...currentOrgConfig, [key]: merged };
}
