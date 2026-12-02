/**
 * Scale-tolerant deal-probability normalization, client-safe.
 *
 * HubSpot stores hs_deal_stage_probability / hs_forecast_probability as 0-1
 * fractions (0.8 = 80%), but values on a 0-100 scale can appear via custom
 * properties or manual field mappings. The platform convention
 * is: values <= 1 are
 * fractions, values > 1 are percentages.
 *
 * This is the client-safe mirror of the SQL CASE used by
 * WEIGHTED_PIPELINE_SQL (src/app/api/crm/query/route.ts), the multi-method
 * forecast route, and the revenue-bridge route, and of
 * normalizeProbability() in src/lib/forecast/resolver.ts (which returns the
 * 0-100 scale instead and is not importable from client code because the
 * resolver module pulls in the DB client).
 */
export function probabilityFraction(raw: number | null | undefined): number {
  if (raw == null || Number.isNaN(raw) || raw <= 0) return 0;
  return raw > 1 ? raw / 100 : raw;
}
