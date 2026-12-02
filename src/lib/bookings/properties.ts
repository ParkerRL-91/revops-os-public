/**
 * Bookings/deal property-name defaults
 *
 * Single source of truth for the raw HubSpot property names previously
 * hardcoded as inline string literals across data-quality checks, the NLQ
 * engine, and SQL routes (data-quality/built-in-checks.ts, nlq/engine.ts,
 * subscriptions/arr/route.ts). Consolidating them here — instead of leaving
 * each call site to spell `'dealtype'`/`'hs_deal_type'` itself — means a
 * future property-name change is a one-line edit here, and the
 * `dealtype-literal.guard.test.ts` guard can enforce that no NEW inline
 * literal creeps in outside this module.
 *
 * Values are IDENTICAL to today's inline literals — this is a pure
 * refactor, not a behavior change. `DEAL_TYPE_PROPERTY` mirrors
 * `bookingsConfig`'s hardcoded assumption (see classify.ts /
 * renewals/engine.ts) that a deal's type lives at the raw HubSpot
 * `dealtype` property; `DEAL_TYPE_PROPERTY_FALLBACK` is the secondary
 * property (`hs_deal_type`) some checks additionally match against.
 * `IS_CLOSED_WON_PROPERTY`/`IS_CLOSED_PROPERTY` are the raw HubSpot
 * closed-won/closed properties used directly in SQL by
 * analytics/arr-movement/route.ts — the same properties `deal_is_closed_won`
 * /`deal_is_closed` default to in src/lib/forecast/types.ts MODEL_FIELDS,
 * kept here as their own constants because arr-movement computes closed-won
 * entirely in SQL with no field-mapping resolution involved.
 */

export const DEAL_TYPE_PROPERTY = "dealtype";
export const DEAL_TYPE_PROPERTY_FALLBACK = "hs_deal_type";
export const IS_CLOSED_WON_PROPERTY = "hs_is_closed_won";
export const IS_CLOSED_PROPERTY = "hs_is_closed";
