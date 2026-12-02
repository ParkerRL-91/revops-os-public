import { describe, it, expect } from "vitest";
import { dealAmountHomeCurrencySql } from "./home-currency";

describe("dealAmountHomeCurrencySql", () => {
  it("prefers amount_in_home_currency, falling back to amount × exchange rate", () => {
    const sql = dealAmountHomeCurrencySql();
    // Precomputed home value comes first inside the COALESCE.
    expect(sql).toMatch(/COALESCE\(\s*NULLIF\(properties->>'amount_in_home_currency'/);
    // Fallback is the historical amount × fx expression.
    expect(sql).toContain("NULLIF(properties->>'amount', '')::numeric");
    expect(sql).toContain("COALESCE(NULLIF(properties->>'hs_exchange_rate', '')::numeric, 1)");
    // amount_in_home_currency is read before amount in the fragment.
    expect(sql.indexOf("amount_in_home_currency")).toBeLessThan(
      sql.indexOf("hs_exchange_rate"),
    );
  });

  it("guards every JSONB->numeric cast with NULLIF (house rule)", () => {
    const sql = dealAmountHomeCurrencySql();
    // Every property read that is cast ::numeric must be wrapped so an empty
    // string never reaches the cast (a raw ''::numeric 500s). All three casts
    // take the shape NULLIF(<accessor>->>'field', '')::numeric.
    const casts = sql.match(/::numeric/g) ?? [];
    expect(casts.length).toBe(3);
    const guardedCasts = sql.match(/NULLIF\([^)]*->>'[^']+', ''\)::numeric/g) ?? [];
    expect(guardedCasts.length).toBe(3);
  });

  it("qualifies every properties access with the given table alias", () => {
    const sql = dealAmountHomeCurrencySql("co");
    expect(sql).toContain("co.properties->>'amount_in_home_currency'");
    expect(sql).toContain("co.properties->>'amount'");
    expect(sql).toContain("co.properties->>'hs_exchange_rate'");
    // No bare (unqualified) properties reads leaked through.
    expect(sql).not.toMatch(/(?<![.\w])properties->>/);
  });

  it("reads a bare properties column when no alias is given", () => {
    const sql = dealAmountHomeCurrencySql();
    expect(sql).toContain("properties->>'amount_in_home_currency'");
    expect(sql).not.toContain(".properties");
  });
});
