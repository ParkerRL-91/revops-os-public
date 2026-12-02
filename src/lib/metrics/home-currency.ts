/**
 * Home-currency deal-amount SQL, shared by every metric that sums or averages
 * deal `amount` as money.
 *
 * Deals store `amount` in their own transaction currency (GBP/EUR/USD/…).
 * Summing those at face value across a multi-currency portal understates the
 * total. HubSpot
 * exposes two standard multi-currency fields we sync per deal:
 *   - `amount_in_home_currency` — `amount` pre-converted to the portal's home
 *     currency by HubSpot (all deals, open or closed).
 *   - `hs_exchange_rate`       — the home-currency conversion rate for the deal.
 *
 * `dealAmountHomeCurrencySql` prefers HubSpot's precomputed home value and
 * falls back to `amount × COALESCE(hs_exchange_rate, 1)` — the platform's prior
 * behavior — so rows synced before the property backfill are never worse than
 * they are today. Portals WITHOUT multi-currency don't populate either field,
 * so the fallback resolves to raw `amount × 1`, which is already correct
 * (there is only one currency).
 *
 * Every SQL site that treats a deal's `amount` as a home-currency total must
 * use this helper; the guard test (src/lib/guards/home-currency.guard.test.ts)
 * fails CI on any inline `amount_in_home_currency`/`hs_exchange_rate` math that
 * doesn't import it.
 */

/**
 * SQL fragment for a deal's `amount` expressed in the portal's home currency.
 *
 * @param alias table alias whose `properties` JSONB column holds the deal
 *   (e.g. "co", "prev", "crm_objects"). Empty string ("", the default) reads a
 *   bare `properties` column.
 * @param toNumeric text-to-numeric read for each property. The recipe engine
 *   passes its regex-guarded `sqlNumber` so user data never throws a cast error.
 * @returns `COALESCE(amount_in_home_currency, amount × COALESCE(hs_exchange_rate, 1))`
 */
export function dealAmountHomeCurrencySql(
  alias = "",
  toNumeric: (textExpr: string) => string = (t) => `NULLIF(${t}, '')::numeric`
): string {
  const p = alias ? `${alias}.properties` : "properties";
  return (
    `COALESCE(` +
    `${toNumeric(`${p}->>'amount_in_home_currency'`)}, ` +
    `${toNumeric(`${p}->>'amount'`)} * COALESCE(${toNumeric(`${p}->>'hs_exchange_rate'`)}, 1))`
  );
}
