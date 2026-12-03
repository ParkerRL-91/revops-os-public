import { describe, expect, it } from "vitest";
import { computeVariables, RESERVED_VARIABLE_NAMES } from "./tokens";
import { GOLDEN_DEALS } from "../__fixtures__/golden-deals";
import { assembleDealContext } from "../context";

const sample = GOLDEN_DEALS.find((d) => d.key === "annual-36-sample")!;
const { lineItems } = assembleDealContext({ deal: {}, company: null, contactIds: [], lineItems: sample.lines.map((l) => ({ id: l.id, properties: l.properties })) });

describe("term tokens", () => {
  it("derives the term from the lines when the deal has no contract dates, and totals by term", () => {
    const vars = computeVariables({ deal: { deal_currency_code: "USD" }, lineItems });
    expect(vars).toMatchObject({
      term_start: "2027-04-01",
      term_end: "2030-03-31",
      term_months: 36,
      is_multi_year: true,
      total_amount_formatted: "$195,001.35",
      tcv_formatted: "$195,001.35",
      acv_formatted: "$77,000.45",
      arr_formatted: "$59,000.45",
      one_time_formatted: "$18,000.00",
      billing_frequency: "annually",
    });
  });

  it("keeps the deal's contract dates when both are set", () => {
    const vars = computeVariables({ deal: { contract_start_date: "2027-01-01", contract_end_date: "2027-12-31" }, lineItems });
    expect(vars).toMatchObject({ term_start: "2027-01-01", term_end: "2027-12-31", term_months: 12, is_multi_year: false });
  });

  it("follows the dominant frequency, and says annually with no recurring line", () => {
    const monthly = [{ amount: 100, recurringBillingPeriod: "monthly", termMonths: 12 }, { amount: 50, recurringBillingPeriod: "annually", termMonths: 12 }];
    expect(computeVariables({ deal: {}, lineItems: monthly }).billing_frequency).toBe("monthly");
    expect(computeVariables({ deal: {}, lineItems: [{ amount: 5, recurringBillingPeriod: null }] }).billing_frequency).toBe("annually");
  });

  it("reserves the new names", () => {
    expect(RESERVED_VARIABLE_NAMES).toEqual(expect.arrayContaining(["tcv_formatted", "acv_formatted", "arr_formatted", "one_time_formatted", "billing_frequency"]));
  });
});
