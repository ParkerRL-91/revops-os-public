import { db } from "@/lib/db";
import { crmObjects } from "@/lib/db/schema";
import { forecastFieldMappings } from "@/lib/db/forecast-schema";
import { eq, and } from "drizzle-orm";
import type { ForecastDeal, ForecastLineItem, ModelFieldKey, StageClassificationConfig } from "./types";
import { MODEL_FIELDS, MODEL_FIELD_KEYS, isClosedWonStage } from "./types";
import { evaluateFormula } from "@/lib/formula";

// ─── Field Mapping Cache ────────────────────────────────────────

type MappingRecord = {
  modelField: string;
  crmObjectType: string;
  crmPropertyName: string;
  transformExpression: string | null;
};

export type EffectiveMappingRecord = MappingRecord & { isDefault: boolean };

// Every org needs the 90%-common-case fields to resolve out of the box, even
// with zero explicit forecast_field_mappings rows — otherwise the Scenario
// Planner shows a wall of zeros until someone visits Field Mapping and
// configures 5+ fields by hand. Fields with no defaultProperty (product_type,
// billing_start_date, market_segment) genuinely require explicit configuration
// and are intentionally left unmapped here.
export function getEffectiveFieldMappings(explicit: MappingRecord[]): EffectiveMappingRecord[] {
  const explicitByField = new Map(explicit.map((m) => [m.modelField, m]));
  const effective: EffectiveMappingRecord[] = explicit.map((m) => ({ ...m, isDefault: false }));

  for (const key of MODEL_FIELD_KEYS) {
    if (explicitByField.has(key)) continue;
    const field = MODEL_FIELDS[key];
    if (!field.defaultProperty) continue;

    effective.push({
      modelField: key,
      crmObjectType: field.objectType,
      crmPropertyName: field.defaultProperty,
      transformExpression: null,
      isDefault: true,
    });
  }

  return effective;
}

let mappingCache: { orgId: string; mappings: EffectiveMappingRecord[]; ts: number } | null = null;

async function getFieldMappings(orgId: string): Promise<EffectiveMappingRecord[]> {
  // Cache for 5 minutes — invalidated on every PUT to /api/forecast/field-mappings
  if (mappingCache?.orgId === orgId && Date.now() - mappingCache.ts < 300000) {
    return mappingCache.mappings;
  }

  const rows = await db
    .select()
    .from(forecastFieldMappings)
    .where(eq(forecastFieldMappings.orgId, orgId));

  const effective = getEffectiveFieldMappings(rows);
  mappingCache = { orgId, mappings: effective, ts: Date.now() };
  return effective;
}

export function clearMappingCache() {
  mappingCache = null;
}

// ─── Value Resolution ───────────────────────────────────────────

// ─── Safe Transform Evaluator (no eval/new Function) ────────────

const SAFE_TRANSFORMS: Record<string, (value: unknown) => unknown> = {
  "divide_by_12": (v) => Number(v) / 12,
  "divide_by_4": (v) => Number(v) / 4,
  "divide_by_100": (v) => Number(v) / 100,
  "multiply_by_12": (v) => Number(v) * 12,
  "multiply_by_100": (v) => Number(v) * 100,
  "to_number": (v) => Number(v) || 0,
  "to_string": (v) => String(v ?? ""),
  "abs": (v) => Math.abs(Number(v)),
  "negate": (v) => -Number(v),
  "cents_to_dollars": (v) => Number(v) / 100,
  "dollars_to_cents": (v) => Number(v) * 100,
};

// Pre-compiled arithmetic transform patterns (compiled once at module load, not per-call)
const RE_DIV = /^\s*(?:Number\(value\)|value)\s*\/\s*(\d+(?:\.\d+)?)\s*$/;
const RE_MUL = /^\s*(?:Number\(value\)|value)\s*\*\s*(\d+(?:\.\d+)?)\s*$/;
const RE_ADD = /^\s*(?:Number\(value\)|value)\s*\+\s*(\d+(?:\.\d+)?)\s*$/;
const RE_SUB = /^\s*(?:Number\(value\)|value)\s*-\s*(\d+(?:\.\d+)?)\s*$/;

function applyTransform(value: unknown, expression: string): unknown {
  // Check if it's a named transform
  const named = SAFE_TRANSFORMS[expression.trim().toLowerCase()];
  if (named) return named(value);

  // Support simple arithmetic: "value / N" or "value * N"
  const divMatch = expression.match(RE_DIV);
  if (divMatch) return Number(value) / Number(divMatch[1]);

  const mulMatch = expression.match(RE_MUL);
  if (mulMatch) return Number(value) * Number(mulMatch[1]);

  const addMatch = expression.match(RE_ADD);
  if (addMatch) return Number(value) + Number(addMatch[1]);

  const subMatch = expression.match(RE_SUB);
  if (subMatch) return Number(value) - Number(subMatch[1]);

  // Fall through to the general-purpose formula DSL (src/lib/formula/)
  // a strict superset of the named/regex forms above, evaluated against a
  // context exposing `value`. Never throws: evaluateFormula returns
  // { ok: false } on any parse/eval/cap failure, which falls through to the
  // same warn-and-return-raw behavior as an unrecognized expression today.
  const result = evaluateFormula(expression, { value });
  if (result.ok) return result.value;

  // Unrecognized expression — return raw value (safe fallback)
  console.warn(`Unknown transform expression: "${expression}" — returning raw value`);
  return value;
}

// ─── Value Resolution ───────────────────────────────────────────

function resolveValue(
  properties: Record<string, unknown>,
  mapping: MappingRecord | undefined,
  fallback: unknown = ""
): unknown {
  if (!mapping) return fallback;

  const raw = properties[mapping.crmPropertyName];
  if (raw === undefined || raw === null || raw === "(No value)") return fallback;

  // Apply named transform if configured (safe — no eval)
  if (mapping.transformExpression) {
    return applyTransform(raw, mapping.transformExpression);
  }

  return raw;
}

function toNumber(val: unknown, fallback = 0): number {
  if (typeof val === "number") return val;
  const n = Number(val);
  return isNaN(n) ? fallback : n;
}

function toString(val: unknown, fallback = ""): string {
  if (val === null || val === undefined) return fallback;
  return String(val);
}

function toBoolean(val: unknown): boolean {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    return val.toLowerCase() === "true" || val === "1" || val === "yes";
  }
  return Boolean(val);
}

// ─── Deal Resolver ──────────────────────────────────────────────

export async function resolveDealData(
  orgId: string,
  crmObject: { hubspotId: string; properties: Record<string, unknown> },
  mappings?: MappingRecord[],
  stageClassification?: StageClassificationConfig
): Promise<ForecastDeal> {
  const m = mappings ? getEffectiveFieldMappings(mappings) : await getFieldMappings(orgId);
  const map = new Map(m.map((r) => [r.modelField, r]));
  const props = (crmObject.properties || {}) as Record<string, unknown>;

  const dealStage = toString(resolveValue(props, map.get("deal_stage"), ""));

  // Resolve isClosedWon: prefer field mapping, then direct hs_is_closed_won property, then stage name fallback
  const isClosedWon =
    toBoolean(resolveValue(props, map.get("deal_is_closed_won"), false)) ||
    toBoolean(props["hs_is_closed_won"]) ||
    isClosedWonStage(dealStage, stageClassification);

  // Resolve isClosed: prefer field mapping, then direct hs_is_closed property
  const isClosed =
    toBoolean(resolveValue(props, map.get("deal_is_closed"), false)) ||
    toBoolean(props["hs_is_closed"]) ||
    isClosedWon; // a closed-won deal is always closed

  const dealAmount = toNumber(resolveValue(props, map.get("deal_amount"), 0));
  const dealAmountHomeCurrency = toNumber(props["hs_closed_amount_in_home_currency"] || 0);
  // FX rate: home-currency units per native unit. Derived from HubSpot's own
  // home-currency conversion (HubSpot resolves "home currency" from the portal's
  // own currency setting).
  // Falls back to 1.0 for deals already in the home currency, or where the
  // home-currency amount is missing.
  const exchangeRate =
    dealAmount > 0 && dealAmountHomeCurrency > 0 ? dealAmountHomeCurrency / dealAmount : 1;

  return {
    hubspotId: crmObject.hubspotId,
    dealAmount,
    dealAmountHomeCurrency,
    exchangeRate,
    dealARR: toNumber(resolveValue(props, map.get("deal_arr"), 0)),
    dealMRR: toNumber(resolveValue(props, map.get("deal_mrr"), 0)),
    closeDate: toString(resolveValue(props, map.get("close_date"), null)) || null,
    dealStage,
    pipeline: toString(resolveValue(props, map.get("pipeline"), "")),
    dealProbability: normalizeProbability(toNumber(resolveValue(props, map.get("deal_probability"), 0))),
    dealType: toString(resolveValue(props, map.get("deal_type"), "")),
    marketSegment: toString(resolveValue(props, map.get("market_segment"), "default")),
    dealOwner: toString(resolveValue(props, map.get("deal_owner"), "")),
    isClosedWon,
    isClosed,
    companyName: toString(resolveValue(props, map.get("company_name"), "")),
    lineItems: [], // populated separately
  };
}

// ─── Line Item Resolver ─────────────────────────────────────────

export async function resolveLineItemData(
  orgId: string,
  crmObject: { hubspotId: string; properties: Record<string, unknown> },
  mappings?: MappingRecord[]
): Promise<ForecastLineItem> {
  const m = mappings ? getEffectiveFieldMappings(mappings) : await getFieldMappings(orgId);
  const map = new Map(m.map((r) => [r.modelField, r]));
  const props = (crmObject.properties || {}) as Record<string, unknown>;

  // billingTerms: field mapping → hs_recurring_billing_period (contract term: P12M, P36M, P60M)
  const billingTerms =
    toString(resolveValue(props, map.get("billing_terms"), "")) ||
    toString(props["hs_recurring_billing_period"]);

  // billingStartDate: field mapping → hs_recurring_billing_start_date
  const billingStartDate =
    toString(resolveValue(props, map.get("billing_start_date"), null)) ||
    toString(props["hs_recurring_billing_start_date"]) ||
    null;

  // annualContractValue: field mapping → use props.amount directly
  // In this org, line item amount = ACV (annual contract value)
  const annualContractValue =
    toNumber(resolveValue(props, map.get("annual_contract_value"), 0)) ||
    toNumber(props["amount"]);

  return {
    hubspotId: crmObject.hubspotId,
    name: toString(resolveValue(props, map.get("line_item_name"), "")),
    productType: toString(resolveValue(props, map.get("product_type"), "")),
    billingTerms,
    billingStartDate,
    annualContractValue,
    totalContractValue: toNumber(
      resolveValue(props, map.get("total_contract_value"), 0)
    ),
    price: toNumber(resolveValue(props, map.get("line_item_price"), 0)),
    quantity: toNumber(resolveValue(props, map.get("line_item_quantity"), 1)),
  };
}

// ─── Bulk Deal Resolver ─────────────────────────────────────────

export async function resolveBulkDeals(
  orgId: string,
  stageClassification?: StageClassificationConfig
): Promise<ForecastDeal[]> {
  const mappings = await getFieldMappings(orgId);

  // Fetch all deals
  const dealRows = await db
    .select({
      hubspotId: crmObjects.hubspotId,
      properties: crmObjects.properties,
      associations: crmObjects.associations,
    })
    .from(crmObjects)
    .where(
      and(
        eq(crmObjects.orgId, orgId),
        eq(crmObjects.objectType, "deals")
      )
    );

  // Fetch all line items
  const lineItemRows = await db
    .select({
      hubspotId: crmObjects.hubspotId,
      properties: crmObjects.properties,
      associations: crmObjects.associations,
    })
    .from(crmObjects)
    .where(
      and(
        eq(crmObjects.orgId, orgId),
        eq(crmObjects.objectType, "line_items")
      )
    );

  // Resolve line items
  const resolvedLineItems: ForecastLineItem[] = [];
  for (const li of lineItemRows) {
    resolvedLineItems.push(
      await resolveLineItemData(
        orgId,
        { hubspotId: li.hubspotId, properties: li.properties as Record<string, unknown> },
        mappings
      )
    );
  }

  // Build deal→line items association map
  // HubSpot associations are stored as { deals: ["123", "456"] } on line items
  const dealLineItems = new Map<string, ForecastLineItem[]>();
  for (let i = 0; i < lineItemRows.length; i++) {
    const assoc = lineItemRows[i].associations as Record<string, unknown> | null;
    if (assoc && typeof assoc === "object") {
      const dealIds = (assoc as Record<string, string[]>).deals || [];
      for (const dealId of dealIds) {
        const existing = dealLineItems.get(dealId) || [];
        existing.push(resolvedLineItems[i]);
        dealLineItems.set(dealId, existing);
      }
    }
  }

  // Resolve deals with line items attached
  const deals: ForecastDeal[] = [];
  for (const row of dealRows) {
    const deal = await resolveDealData(
      orgId,
      { hubspotId: row.hubspotId, properties: row.properties as Record<string, unknown> },
      mappings,
      stageClassification
    );
    deal.lineItems = dealLineItems.get(row.hubspotId) || [];
    deals.push(deal);
  }

  return deals;
}

// ─── Probability Normalization ───────────────────────────────────

/**
 * Normalize deal probability to a 0-100 scale.
 * HubSpot's hs_deal_stage_probability stores values on a 0-1 scale
 * (e.g. 0.8 = 80%), but our engines expect 0-100 (e.g. 80 = 80%).
 * Values > 1 are assumed to already be on a 0-100 scale.
 */
export function normalizeProbability(value: number): number {
  if (value <= 0) return 0;
  if (value <= 1) return value * 100;
  return value;
}

// ─── Segment Deals ──────────────────────────────────────────────

export function segmentDeals(
  deals: ForecastDeal[]
): Map<string, ForecastDeal[]> {
  const result = new Map<string, ForecastDeal[]>();

  for (const deal of deals) {
    const segment = deal.marketSegment || "default";
    const existing = result.get(segment) || [];
    existing.push(deal);
    result.set(segment, existing);
  }

  return result;
}
