import { describe, it, expect } from "vitest";
import { buildFieldsSelectExprs, numericFieldExpr, CURRENCY_FIELDS } from "./numeric-field-expr";

describe("buildFieldsSelectExprs", () => {
  // Regression fixture: /api/crm/query's fields= row-level branch used to
  // raw-extract properties->>'amount' with no hs_exchange_rate multiplication,
  // so the Rep Detail "Open Deals" table showed unconverted amounts for
  // multi-currency orgs even though every aggregation branch (SUM/AVG/etc.)
  // already converted. This fixture fails against that pre-fix behavior.
  it("routes currency fields through the FX-converted expression", () => {
    const exprs = buildFieldsSelectExprs(["dealname", "amount", "closedate"]);
    // `amount` prefers HubSpot's precomputed amount_in_home_currency,
    // falling back to amount × hs_exchange_rate (dealAmountHomeCurrencySql).
    expect(exprs).toEqual([
      `properties->>'dealname' AS "dealname"`,
      `(COALESCE(NULLIF(properties->>'amount_in_home_currency', '')::numeric, NULLIF(properties->>'amount', '')::numeric * COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1))) AS "amount"`,
      `properties->>'closedate' AS "closedate"`,
    ]);
  });

  it("converts every currency-shaped field, not just amount", () => {
    for (const field of CURRENCY_FIELDS) {
      const [expr] = buildFieldsSelectExprs([field]);
      expect(expr).toContain("hs_exchange_rate");
    }
  });

  it("leaves non-currency fields as plain JSONB extracts", () => {
    const exprs = buildFieldsSelectExprs(["dealstage", "hubspot_owner_id"]);
    expect(exprs).toEqual([
      `properties->>'dealstage' AS "dealstage"`,
      `properties->>'hubspot_owner_id' AS "hubspot_owner_id"`,
    ]);
  });
});

describe("numericFieldExpr", () => {
  it("resolves amount to the home-currency expression (amount_in_home_currency, then amount × fx)", () => {
    expect(numericFieldExpr("amount")).toBe(
      `(COALESCE(NULLIF(properties->>'amount_in_home_currency', '')::numeric, NULLIF(properties->>'amount', '')::numeric * COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1)))`
    );
  });

  it("multiplies other currency fields by hs_exchange_rate with a 1x fallback", () => {
    expect(numericFieldExpr("hs_arr")).toBe(
      `(NULLIF(properties->>'hs_arr', '')::numeric * COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1))`
    );
  });

  it("leaves non-currency numeric fields unconverted", () => {
    expect(numericFieldExpr("days_to_close")).toBe(
      `NULLIF(properties->>'days_to_close', '')::numeric`
    );
  });
});
