/**
 * Currency-aware SQL expression builder for the `crm_objects.properties`
 * JSONB column. Shared by every branch of /api/crm/query (grouped
 * aggregations, scalar aggregations, and the `fields=` row-level branch) so
 * a currency-shaped field is converted via hs_exchange_rate no matter which
 * branch reads it.
 */

import { dealAmountHomeCurrencySql } from "@/lib/metrics/home-currency";

/** Deal fields that carry a currency amount and must be converted via hs_exchange_rate. */
export const CURRENCY_FIELDS = new Set(["amount", "hs_mrr", "hs_arr", "hs_tcv", "hs_acv"]);

/** Builds a numeric SQL expression for `safeField`, FX-converting currency fields. */
export function numericFieldExpr(safeField: string): string {
  // `amount` has a HubSpot-precomputed home-currency counterpart
  // (amount_in_home_currency); prefer it over amount × fx.
  if (safeField === "amount") return `(${dealAmountHomeCurrencySql()})`;
  const base = `NULLIF(properties->>'${safeField}', '')::numeric`;
  if (!CURRENCY_FIELDS.has(safeField)) return base;
  return `(${base} * COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1))`;
}

/**
 * Builds SELECT-list field expressions for row-level (`fields=`) queries.
 * Currency-shaped fields route through numericFieldExpr (FX conversion);
 * everything else is a raw JSONB extract.
 */
export function buildFieldsSelectExprs(fieldList: string[]): string[] {
  return fieldList.map((f) =>
    CURRENCY_FIELDS.has(f) ? `${numericFieldExpr(f)} AS "${f}"` : `properties->>'${f}' AS "${f}"`
  );
}
