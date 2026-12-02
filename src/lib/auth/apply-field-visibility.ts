/**
 * Shared field-level RBAC enforcement for API routes — RevOps OS
 *
 * `filterFieldsByRole` (src/lib/auth/field-visibility.ts) only works on
 * objects keyed by raw HubSpot property names. Most API routes rename
 * properties into camelCase/snake_case output keys (`dealname` → `dealName`,
 * `amount` → `value`), so this module adds alias-aware redaction that any
 * route returning per-record CRM data can apply before responding.
 *
 * Enforcement scope:
 * - Record-level responses (deal lists, single-deal payloads, snapshot rows,
 *   distinct-value lookups) are redacted through this module.
 * - Derived org-wide aggregates (SUM/AVG/count rollups with no per-record
 *   output) are intentionally NOT redacted — the Security tab copy states this.
 * - Monetary output keys that are direct currency-converted copies of a
 *   deal's amount (weighted amount, renewal amount, per-deal MRR/ARR) follow
 *   the `deals.amount` restriction, because at record granularity they reveal
 *   the restricted value.
 *
 * Usage:
 *   const visibility = await getScopedFieldVisibility(ctx.orgId, "deals");
 *   const hidden = hiddenFieldsForRole(visibility, ctx.role);
 *   const safeDeals = redactRecords(deals, hidden, DEAL_FIELD_ALIASES);
 */

import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import {
  filterFieldsByRole,
  getRestrictedFields,
  scopeVisibilityConfig,
  type FieldVisibilityConfig,
} from "./field-visibility";

export { filterFieldsByRole, type FieldVisibilityConfig };

/**
 * Output-key → deal property-name map shared by the deal-list routes.
 * Keys not present here fall through unchanged (key === property name).
 * Monetary fields that are per-record transforms of `amount` map to "amount"
 * so a single `deals.amount` rule hides every per-record currency variant.
 */
export const DEAL_FIELD_ALIASES: Record<string, string> = {
  dealName: "dealname",
  deal_name: "dealname",
  name: "dealname",
  dealAmount: "amount",
  amountHomeCurrency: "amount",
  dealAmountHomeCurrency: "amount",
  weightedAmount: "amount",
  renewalAmount: "amount",
  previousAmount: "amount",
  delta: "amount",
  totalMrr: "amount",
  totalArr: "amount",
  totalOneTime: "amount",
  oneTimeRevenue: "amount",
  dealARR: "hs_arr",
  startingArr: "amount",
  currentArr: "amount",
  arrDelta: "amount",
  stage: "dealstage",
  closeDate: "closedate",
  close_date: "closedate",
  oldCloseDate: "closedate",
  newCloseDate: "closedate",
  previousCloseDate: "closedate",
  oldDate: "closedate",
  newDate: "closedate",
  owner: "hubspot_owner_id",
  ownerId: "hubspot_owner_id",
  owner_id: "hubspot_owner_id",
  probability: "hs_deal_stage_probability",
  nextStep: "hs_next_step",
  next_step: "hs_next_step",
  currency: "deal_currency_code",
  currencyCode: "deal_currency_code",
  currency_code: "deal_currency_code",
  fxRate: "hs_exchange_rate",
  exchangeRate: "hs_exchange_rate",
  billingPeriod: "hs_recurring_billing_period",
  termMonths: "hs_term_in_months",
  billingStartDate: "hs_recurring_billing_start_date",
  billing_start_date: "hs_recurring_billing_start_date",
  dealType: "dealtype",
  deal_type: "dealtype",
  forecast_category: "hs_forecast_category",
  forecastCategory: "hs_forecast_category",
};

/** Output-key → company property-name map for account/company records. */
export const COMPANY_FIELD_ALIASES: Record<string, string> = {
  companyName: "name",
  company_name: "name",
  company: "name",
  accountName: "name",
  ownerId: "hubspot_owner_id",
  owner_id: "hubspot_owner_id",
};

/** Output-key → line-item property-name map for line-item records. */
export const LINE_ITEM_FIELD_ALIASES: Record<string, string> = {
  mrr: "amount",
  billingPeriod: "hs_recurring_billing_period",
  termMonths: "hs_term_in_months",
  billingStartDate: "hs_recurring_billing_start_date",
  productId: "hs_product_id",
  discountPercentage: "hs_discount_percentage",
  sku: "hs_sku",
};

/**
 * Load the org's field visibility config scoped to one object type.
 * Same lookup the /api/crm/query route performs.
 */
export async function getScopedFieldVisibility(
  orgId: string,
  objectType: string = "deals"
): Promise<FieldVisibilityConfig> {
  const map = await getScopedVisibilityMap(orgId, [objectType]);
  return map[objectType];
}

/**
 * Load the org's field visibility config scoped to several object types in
 * one DB round-trip (for routes that mix deals, companies, and line items).
 */
export async function getScopedVisibilityMap(
  orgId: string,
  objectTypes: string[]
): Promise<Record<string, FieldVisibilityConfig>> {
  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, orgId),
    columns: { orgConfig: true },
  });

  const globalConfig = (org?.orgConfig as Record<string, unknown> | null)
    ?.fieldVisibility as Record<string, "viewer" | "manager" | "admin"> | undefined;

  const result: Record<string, FieldVisibilityConfig> = {};
  for (const objectType of objectTypes) {
    result[objectType] = scopeVisibilityConfig(globalConfig, objectType);
  }
  return result;
}

/** Property names the given role must not see, as a fast lookup set. */
export function hiddenFieldsForRole(
  visibilityConfig: FieldVisibilityConfig | null | undefined,
  userRole: string
): Set<string> {
  return new Set(getRestrictedFields(visibilityConfig, userRole));
}

/**
 * Remove restricted fields from a single output record.
 * Each output key is translated through `aliases` (falling back to the key
 * itself) before checking against the hidden property set. A nested
 * `properties` object (raw JSONB passthrough) is filtered key-by-key.
 */
export function redactRecord<T extends object>(
  record: T,
  hidden: ReadonlySet<string>,
  aliases: Record<string, string> = {}
): T {
  if (hidden.size === 0) return record;

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record as Record<string, unknown>)) {
    if (
      key === "properties" &&
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
    ) {
      const props: Record<string, unknown> = {};
      for (const [propKey, propValue] of Object.entries(value as Record<string, unknown>)) {
        if (!hidden.has(propKey)) props[propKey] = propValue;
      }
      out[key] = props;
      continue;
    }

    const propertyName = aliases[key] ?? key;
    if (hidden.has(propertyName)) continue;
    out[key] = value;
  }
  return out as T;
}

/** Remove restricted fields from every record in a list. */
export function redactRecords<T extends object>(
  records: readonly T[],
  hidden: ReadonlySet<string>,
  aliases: Record<string, string> = {}
): T[] {
  if (hidden.size === 0) return records as T[];
  return records.map((record) => redactRecord(record, hidden, aliases));
}

/**
 * One-call convenience for the common case: load the org's deal visibility
 * config and redact a list of deal-shaped records for the caller's role.
 */
export async function applyFieldVisibility<T extends object>(
  orgId: string,
  role: string,
  records: readonly T[],
  options?: { objectType?: string; aliases?: Record<string, string> }
): Promise<T[]> {
  const config = await getScopedFieldVisibility(orgId, options?.objectType ?? "deals");
  const hidden = hiddenFieldsForRole(config, role);
  return redactRecords(records, hidden, options?.aliases ?? DEAL_FIELD_ALIASES);
}
