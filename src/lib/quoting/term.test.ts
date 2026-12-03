import { describe, expect, it } from "vitest";
import {
  addMonths,
  contractTerm,
  formatContractTerm,
  frequencyAdverb,
  frequencyLabel,
  groupYearLines,
  lineTerm,
  monthsBetween,
  normalizeFrequency,
  parsePeriodMonths,
  parseYearName,
  resolveTermMonths,
  termEnd,
  termTotals,
  toDay,
  yearSchedule,
  type TermLineInput,
} from "./term";

/**
 * A fictional 36-month deal (USD). Amounts are the per-period `amount` HubSpot would hold per line;
 * recurring lines are annual with hs_recurring_billing_period P36M from 2027-04-01. Figures worked by
 * hand from HubSpot's formulas: recurring per year 59,000.45 (ARR); TCV = 59,000.45 x 3 + 18,000
 * one-time = 195,001.35; ACV = 59,000.45 + 18,000 = 77,000.45.
 */
const SAMPLE_DEAL_LINES: Array<TermLineInput & { name: string; sku: string; quantity: number; price: number; hsTcv: number }> = [
  { name: "Team seats", sku: "SEAT-T", quantity: 4, price: 6000, amount: 12000, frequency: "annually", termMonths: 36, startDate: "2027-04-01", hsTcv: 36000 },
  { name: "Platform fee", sku: "PLAT", quantity: 1, price: 30000, amount: 30000, frequency: "annually", termMonths: 36, startDate: "2027-04-01", hsTcv: 90000 },
  { name: "Reporting add-on", sku: "RPT", quantity: 1, price: 5000, amount: 0, frequency: "annually", termMonths: 36, startDate: "2027-04-01", hsTcv: 0 },
  { name: "Automation add-on", sku: "AUTO", quantity: 1, price: 8000, amount: 0, frequency: "annually", termMonths: 36, startDate: "2027-04-01", hsTcv: 0 },
  { name: "Viewer seats", sku: "VWR", quantity: 12, price: 250, amount: 3000, frequency: "annually", termMonths: 36, startDate: "2027-04-01", hsTcv: 9000 },
  { name: "Editor seats", sku: "EDT", quantity: 20, price: 900, amount: 18000, frequency: "annually", termMonths: 36, startDate: "2027-04-01", hsTcv: 54000 },
  { name: "Discount Total", sku: "DISC", quantity: 1, price: 1, amount: -3999.55, frequency: "annually", termMonths: 36, startDate: "2027-04-01", hsTcv: -11998.65 },
  { name: "Implementation", sku: "IMPL", quantity: 1, price: 30000, amount: 18000, frequency: null, termMonths: null, startDate: null, hsTcv: 18000 },
  { name: "Training", sku: "TRN", quantity: 1, price: 15000, amount: 0, frequency: null, termMonths: null, startDate: null, hsTcv: 0 },
];

describe("term totals on a multi-year deal", () => {
  it("produces HubSpot's hs_tcv, hs_acv and hs_arr to the cent", () => {
    const totals = termTotals(SAMPLE_DEAL_LINES);
    expect(totals.tcv).toBe(195001.35);
    expect(totals.acv).toBe(77000.45);
    expect(totals.arr).toBe(59000.45);
    expect(totals.oneTime).toBe(18000);
    expect(totals.recurringAnnual).toBe(59000.45);
    expect(totals.multiPeriod).toBe(true);
  });

  it("matches HubSpot's hs_tcv on every line, the negative discount line included", () => {
    for (const line of SAMPLE_DEAL_LINES) expect(lineTerm(line).termCents / 100).toBe(line.hsTcv);
  });

  it("states the contract term and a year-by-year schedule that sums to the TCV", () => {
    const term = contractTerm(SAMPLE_DEAL_LINES)!;
    expect(term).toEqual({ start: "2027-04-01", end: "2030-03-31", months: 36 });
    expect(formatContractTerm(term)).toBe("36 months · 1 Apr 2027 – 31 Mar 2030");
    const years = yearSchedule(SAMPLE_DEAL_LINES);
    expect(years.map((y) => [y.year, y.recurring, y.oneTime, y.total])).toEqual([
      [1, 59000.45, 18000, 77000.45],
      [2, 59000.45, 0, 59000.45],
      [3, 59000.45, 0, 59000.45],
    ]);
    expect(years[1].start).toBe("2028-04-01");
    expect(years[1].end).toBe("2029-03-31");
    expect(Math.round(years.reduce((s, y) => s + y.total * 100, 0))).toBe(19500135);
  });
});

describe("lineTerm", () => {
  it("monthly: 12 periods a year; a 24-month term is 24 periods", () => {
    expect(lineTerm({ amount: 100, frequency: "monthly", termMonths: 24 })).toMatchObject({ termCents: 240000, annualCents: 120000, arrCents: 120000, periods: 24 });
  });

  it("quarterly over 36 months", () => {
    expect(lineTerm({ amount: 250.5, frequency: "quarterly", termMonths: 36 })).toMatchObject({ termCents: 300600, annualCents: 100200, arrCents: 100200 });
  });

  it("annual over 12 months: term value = annual value = amount", () => {
    expect(lineTerm({ amount: 1000, frequency: "annually", termMonths: 12 })).toMatchObject({ termCents: 100000, annualCents: 100000 });
  });

  it("sub-year term: ACV is the term value, ARR is still the annual run rate", () => {
    expect(lineTerm({ amount: 100, frequency: "monthly", termMonths: 6 })).toMatchObject({ termCents: 60000, annualCents: 60000, arrCents: 120000 });
  });

  it("multi-year frequency: one payment every three years over 36 months", () => {
    expect(lineTerm({ amount: 900, frequency: "per_three_years", termMonths: 36 })).toMatchObject({ termCents: 90000, annualCents: 30000, arrCents: 30000, periods: 1 });
  });

  it("an 18-month annual term is 1.5 periods", () => {
    expect(lineTerm({ amount: 1000.01, frequency: "annually", termMonths: 18 })).toMatchObject({ termCents: 150002, annualCents: 100001 });
  });

  it("rounds half away from zero, also for a negative amount", () => {
    expect(lineTerm({ amount: 0.01, frequency: "annually", termMonths: 6 }).termCents).toBe(1); // 0.5 cent
    expect(lineTerm({ amount: -0.01, frequency: "annually", termMonths: 6 }).termCents).toBe(-1);
  });

  it("a 100% discount line is zero everywhere", () => {
    expect(lineTerm({ amount: 0, frequency: "annually", termMonths: 36 })).toMatchObject({ termCents: 0, annualCents: 0, arrCents: 0 });
  });

  it("one-time: counted once in term and annual value, never in ARR", () => {
    expect(lineTerm({ amount: 25000, frequency: null, termMonths: 36 })).toMatchObject({ recurring: false, termMonths: null, termCents: 2500000, annualCents: 2500000, arrCents: 0 });
  });

  it("a recurring line with no term defaults to 12 months, or one whole period when longer", () => {
    expect(lineTerm({ amount: 10, frequency: "monthly" }).termCents).toBe(12000);
    expect(lineTerm({ amount: 10, frequency: "monthly", termMonths: 0 }).termCents).toBe(12000);
    expect(lineTerm({ amount: 10, frequency: "per_two_years" })).toMatchObject({ termMonths: 24, termCents: 1000 });
  });

  it("an unknown frequency or a malformed amount never yields NaN", () => {
    expect(lineTerm({ amount: Number.NaN, frequency: "annually", termMonths: 36 }).termCents).toBe(0);
    expect(lineTerm({ amount: 5, frequency: "fortnightly-ish", termMonths: 36 })).toMatchObject({ recurring: false, termCents: 500 });
  });
});

describe("term properties", () => {
  it("parses HubSpot periods", () => {
    expect(parsePeriodMonths("P36M")).toBe(36);
    expect(parsePeriodMonths("P3Y")).toBe(36);
    expect(parsePeriodMonths("P1Y6M")).toBe(18);
    expect(parsePeriodMonths("p12m")).toBe(12);
    for (const bad of [null, undefined, "", "36", "P", "PXM", "P0M"]) expect(parsePeriodMonths(bad as string)).toBeNull();
  });

  it("resolves the term: period, then hs_term_in_months, then the default; null for one-time", () => {
    expect(resolveTermMonths({ frequency: "annually", billingPeriod: "P36M", termInMonths: "12" })).toBe(36);
    expect(resolveTermMonths({ frequency: "annually", billingPeriod: null, termInMonths: "24" })).toBe(24);
    expect(resolveTermMonths({ frequency: "annually", billingPeriod: "junk", termInMonths: "" })).toBe(12);
    expect(resolveTermMonths({ frequency: null, billingPeriod: "P36M" })).toBeNull();
  });

  it("normalizes and labels frequencies", () => {
    expect(normalizeFrequency("Annually")).toBe("annually");
    expect(normalizeFrequency("semi-annually")).toBe("per_six_months");
    expect(normalizeFrequency("")).toBeNull();
    expect(frequencyLabel("monthly")).toBe("Monthly");
    expect(frequencyLabel(null)).toBe("One-time");
    expect(frequencyAdverb("per_six_months")).toBe("semi-annually");
  });
});

describe("dates", () => {
  it("adds months with month-end clamping and finds the term end", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2027-11-30", 3)).toBe("2028-02-29");
    expect(termEnd("2027-04-01", 36)).toBe("2030-03-31");
    expect(termEnd("2026-01-01", 12)).toBe("2026-12-31");
  });

  it("counts whole months", () => {
    expect(monthsBetween("2027-04-01", "2030-04-01")).toBe(36);
    expect(monthsBetween("2027-04-01", "2028-03-31")).toBe(11);
    expect(monthsBetween("2026-01-31", "2026-02-28")).toBe(1);
  });

  it("reads HubSpot dates", () => {
    expect(toDay("2027-04-01")).toBe("2027-04-01");
    expect(toDay("2027-04-01T00:00:00.000Z")).toBe("2027-04-01");
    expect(toDay("1806537600000")).toBe("2027-04-01");
    expect(toDay("2026-02-30")).toBeNull();
    expect(toDay("")).toBeNull();
  });
});

describe("yearSchedule", () => {
  it("places a later-starting line in its own contract years and keeps one-time fees in Year 1", () => {
    const years = yearSchedule([
      { amount: 1000, frequency: "annually", termMonths: 36, startDate: "2026-01-01" },
      { amount: 500, frequency: "annually", termMonths: 12, startDate: "2027-01-01" },
      { amount: 200, frequency: null },
    ]);
    expect(years.map((y) => y.total)).toEqual([1200, 1500, 1000]);
  });

  it("spreads a monthly line that starts mid-year over the months it covers", () => {
    const years = yearSchedule([
      { amount: 1000, frequency: "annually", termMonths: 24, startDate: "2026-01-01" },
      { amount: 10, frequency: "monthly", termMonths: 12, startDate: "2026-07-01" },
    ]);
    expect(years.map((y) => y.recurring)).toEqual([1060, 1060]);
  });

  it("with no dated line is a single year holding everything", () => {
    expect(yearSchedule([{ amount: 5, frequency: null }])).toEqual([{ year: 1, start: null, end: null, recurring: 0, oneTime: 5, total: 5 }]);
  });
});

describe("groupYearLines", () => {
  const line = (id: string, name: string, start: string | null, productId = "p1", frequency: string | null = "annually") => ({ id, productId, name, startDate: start, frequency });

  it("groups consecutive yearly lines of one product", () => {
    const groups = groupYearLines([
      line("3", "Platform – Year 3", "2029-04-01"),
      line("1", "Platform – Year 1", "2027-04-01"),
      line("2", "Platform - Year 2", "2028-04-01"),
      line("9", "Other", "2027-04-01", "p2"),
    ]);
    expect(groups.get("1")).toEqual({ group: "y_1", index: 0, count: 3, base: "Platform" });
    expect(groups.get("3")).toEqual({ group: "y_1", index: 2, count: 3, base: "Platform" });
    expect(groups.has("9")).toBe(false);
  });

  it("leaves sets that do not fit ungrouped", () => {
    expect(groupYearLines([line("1", "P – Year 1", "2027-04-01"), line("2", "P – Year 3", "2028-04-01")]).size).toBe(0);
    expect(groupYearLines([line("1", "P – Year 1", "2027-04-01"), line("2", "P – Year 2", "2028-04-02")]).size).toBe(0);
    expect(groupYearLines([line("1", "P – Year 1", "2027-04-01"), line("2", "P – Year 2", "2028-04-01"), line("3", "P", "2027-04-01")]).size).toBe(0);
    expect(groupYearLines([line("1", "P – Year 1", "2027-04-01")]).size).toBe(0);
    expect(groupYearLines([line("1", "P – Year 1", "2027-04-01", "p1", null), line("2", "P – Year 2", "2028-04-01", "p1", null)]).size).toBe(0);
  });

  it("parses year names", () => {
    expect(parseYearName("Users 11-25 – Year 2")).toEqual({ base: "Users 11-25", year: 2 });
    expect(parseYearName("Users 11-25")).toBeNull();
  });
});
