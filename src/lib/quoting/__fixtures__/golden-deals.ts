/**
 * Golden deal shapes for contract-term math. Each shape is a set of HubSpot line items as HubSpot
 * holds them (raw properties), with HubSpot's figures per line (`amount`, `hs_tcv`, `hs_acv`,
 * `hs_arr`) and for the deal (sum of the lines; the deal `amount` equals `hs_tcv` when the portal
 * derives it from the lines). Every deal, name and SKU here is fictional.
 *
 * The figures are hand-computed from HubSpot's documented line-item calculations, independently of
 * term.ts: amount = price x quantity less discounts; hs_tcv = amount x periods in the term; hs_acv =
 * amount x periods per year for terms of 12 months or more, else hs_tcv; hs_arr = amount x periods
 * per year for recurring lines, 0 for one-time; deal totals are sums of the lines.
 */

export type CoverageCell =
  | "annually:36m:recurring"
  | "annually:36m:full-discount"
  | "annually:36m:negative-absolute-discount"
  | "annually:12m:year-line-ramp"
  | "annually:12m:year-line-uplift"
  | "annually:12m:recurring"
  | "monthly:12m:recurring"
  | "monthly:36m:recurring"
  | "monthly:6m:sub-year"
  | "quarterly:24m:recurring"
  | "per_six_months:36m:recurring"
  | "one-time:none:one-time"
  | "one-time:none:absolute-discount"
  | "one-time:none:full-discount"
  | "deal:one-time-only";

/** Every cell of the billing frequency x term length x line type matrix the suite must cover. */
export const COVERAGE_MATRIX: CoverageCell[] = [
  "annually:36m:recurring",
  "annually:36m:full-discount",
  "annually:36m:negative-absolute-discount",
  "annually:12m:year-line-ramp",
  "annually:12m:year-line-uplift",
  "annually:12m:recurring",
  "monthly:12m:recurring",
  "monthly:36m:recurring",
  "monthly:6m:sub-year",
  "quarterly:24m:recurring",
  "per_six_months:36m:recurring",
  "one-time:none:one-time",
  "one-time:none:absolute-discount",
  "one-time:none:full-discount",
  "deal:one-time-only",
];

export interface GoldenLine {
  id: string;
  /** HubSpot line-item properties, as batch/read returns them. */
  properties: Record<string, string | null>;
  hubspot: { amount: number; hs_tcv: number; hs_acv: number; hs_arr: number };
}

export interface GoldenDeal {
  key: string;
  description: string;
  currency: string;
  covers: CoverageCell[];
  lines: GoldenLine[];
  /** HubSpot's deal-level figures. */
  hubspot: { hs_tcv: number; hs_acv: number; hs_arr: number; oneTime: number };
}

const recurring = (
  id: string,
  name: string,
  sku: string,
  quantity: number,
  price: number,
  frequency: string,
  period: string,
  start: string,
  hubspot: GoldenLine["hubspot"],
  extra: Record<string, string> = {}
): GoldenLine => ({
  id,
  properties: {
    name,
    hs_sku: sku,
    hs_product_id: `9${id}`,
    quantity: String(quantity),
    price: String(price),
    amount: String(hubspot.amount),
    recurringbillingfrequency: frequency,
    hs_recurring_billing_period: period,
    hs_recurring_billing_start_date: start,
    ...extra,
  },
  hubspot,
});

const oneTime = (id: string, name: string, sku: string, quantity: number, price: number, amount: number, extra: Record<string, string> = {}): GoldenLine => ({
  id,
  properties: { name, hs_sku: sku, hs_product_id: `9${id}`, quantity: String(quantity), price: String(price), amount: String(amount), recurringbillingfrequency: null, ...extra },
  hubspot: { amount, hs_tcv: amount, hs_acv: amount, hs_arr: 0 },
});

const yearLine = (id: string, product: string, k: number, quantity: number, price: number, start: string): GoldenLine => {
  const amount = Math.round(quantity * price * 100) / 100;
  return {
    id,
    properties: {
      name: `Seats – Year ${k}`,
      hs_sku: "SEAT",
      hs_product_id: product,
      quantity: String(quantity),
      price: String(price),
      amount: String(amount),
      recurringbillingfrequency: "annually",
      hs_recurring_billing_period: "P12M",
      hs_recurring_billing_start_date: start,
    },
    hubspot: { amount, hs_tcv: amount, hs_acv: amount, hs_arr: amount },
  };
};

const A36 = "2027-04-01";

export const GOLDEN_DEALS: GoldenDeal[] = [
  {
    key: "annual-36-sample",
    description:
      "Seven 36-month annual lines (one at 50% off, two at 100% discount, one negative 'Discount Total'), two one-time lines (one with an absolute discount, one at 100% discount)",
    currency: "USD",
    covers: [
      "annually:36m:recurring",
      "annually:36m:full-discount",
      "annually:36m:negative-absolute-discount",
      "one-time:none:one-time",
      "one-time:none:absolute-discount",
      "one-time:none:full-discount",
    ],
    lines: [
      // 4 x 6,000 = 24,000 less 50% = 12,000 a year; 3 years = 36,000.
      recurring("101", "Team seats", "SEAT-T", 4, 6000, "annually", "P36M", A36, { amount: 12000, hs_tcv: 36000, hs_acv: 12000, hs_arr: 12000 }, { hs_discount_percentage: "50" }),
      recurring("102", "Platform fee", "PLAT", 1, 30000, "annually", "P36M", A36, { amount: 30000, hs_tcv: 90000, hs_acv: 30000, hs_arr: 30000 }),
      recurring("103", "Reporting add-on", "RPT", 1, 5000, "annually", "P36M", A36, { amount: 0, hs_tcv: 0, hs_acv: 0, hs_arr: 0 }, { hs_discount_percentage: "100" }),
      recurring("104", "Automation add-on", "AUTO", 1, 8000, "annually", "P36M", A36, { amount: 0, hs_tcv: 0, hs_acv: 0, hs_arr: 0 }, { hs_discount_percentage: "100" }),
      recurring("105", "Viewer seats", "VWR", 12, 250, "annually", "P36M", A36, { amount: 3000, hs_tcv: 9000, hs_acv: 3000, hs_arr: 3000 }),
      recurring("106", "Editor seats", "EDT", 20, 900, "annually", "P36M", A36, { amount: 18000, hs_tcv: 54000, hs_acv: 18000, hs_arr: 18000 }),
      // Price 1 less a 4,000.55 per-unit discount: -3,999.55 a year; 3 years = -11,998.65.
      recurring("107", "Discount Total", "DISC", 1, 1, "annually", "P36M", A36, { amount: -3999.55, hs_tcv: -11998.65, hs_acv: -3999.55, hs_arr: -3999.55 }, { discount: "4000.55" }),
      // 30,000 less a 12,000 discount, counted once.
      oneTime("108", "Implementation", "IMPL", 1, 30000, 18000, { discount: "12000" }),
      oneTime("109", "Training", "TRN", 1, 15000, 0, { hs_discount_percentage: "100" }),
    ],
    // Recurring per year: 12,000 + 30,000 + 3,000 + 18,000 - 3,999.55 = 59,000.45 (ARR).
    // TCV = 59,000.45 x 3 + 18,000 = 195,001.35. ACV = 59,000.45 + 18,000 = 77,000.45.
    hubspot: { hs_tcv: 195001.35, hs_acv: 77000.45, hs_arr: 59000.45, oneTime: 18000 },
  },
  {
    key: "monthly-12",
    description: "One monthly subscription for 12 months",
    currency: "USD",
    covers: ["monthly:12m:recurring"],
    lines: [recurring("201", "Workspace", "WS", 10, 50, "monthly", "P12M", "2027-01-01", { amount: 500, hs_tcv: 6000, hs_acv: 6000, hs_arr: 6000 })],
    hubspot: { hs_tcv: 6000, hs_acv: 6000, hs_arr: 6000, oneTime: 0 },
  },
  {
    key: "monthly-36-with-setup",
    description: "A 36-month monthly subscription and a one-time setup fee",
    currency: "USD",
    covers: ["monthly:36m:recurring", "one-time:none:one-time"],
    lines: [
      recurring("301", "Workspace", "WS", 5, 80, "monthly", "P36M", "2027-02-01", { amount: 400, hs_tcv: 14400, hs_acv: 4800, hs_arr: 4800 }),
      oneTime("302", "Setup", "SETUP", 1, 1000, 1000),
    ],
    hubspot: { hs_tcv: 15400, hs_acv: 5800, hs_arr: 4800, oneTime: 1000 },
  },
  {
    key: "quarterly-24",
    description: "A quarterly line over 24 months next to a plain 12-month annual line",
    currency: "GBP",
    covers: ["quarterly:24m:recurring", "annually:12m:recurring"],
    lines: [
      recurring("401", "Support plan", "SUP", 1, 2500, "quarterly", "P24M", "2027-03-01", { amount: 2500, hs_tcv: 20000, hs_acv: 10000, hs_arr: 10000 }),
      recurring("402", "Hosting", "HOST", 1, 1200, "annually", "P12M", "2027-03-01", { amount: 1200, hs_tcv: 1200, hs_acv: 1200, hs_arr: 1200 }),
    ],
    hubspot: { hs_tcv: 21200, hs_acv: 11200, hs_arr: 11200, oneTime: 0 },
  },
  {
    key: "semiannual-36",
    description: "A line billed every six months over 36 months",
    currency: "EUR",
    covers: ["per_six_months:36m:recurring"],
    lines: [recurring("501", "License", "LIC", 2, 3000, "per_six_months", "P36M", "2027-01-15", { amount: 6000, hs_tcv: 36000, hs_acv: 12000, hs_arr: 12000 })],
    hubspot: { hs_tcv: 36000, hs_acv: 12000, hs_arr: 12000, oneTime: 0 },
  },
  {
    key: "monthly-6-sub-year",
    description: "A six-month monthly pilot: ACV is the term value, ARR the annual run rate",
    currency: "USD",
    covers: ["monthly:6m:sub-year"],
    lines: [recurring("601", "Pilot", "PILOT", 1, 1200, "monthly", "P6M", "2027-01-01", { amount: 1200, hs_tcv: 7200, hs_acv: 7200, hs_arr: 14400 })],
    hubspot: { hs_tcv: 7200, hs_acv: 7200, hs_arr: 14400, oneTime: 0 },
  },
  {
    key: "ramp-year-lines",
    description: "A ramp written as one P12M line per year with growing quantities (HubSpot sums the lines' hs_acv, so the deal ACV equals its TCV)",
    currency: "USD",
    covers: ["annually:12m:year-line-ramp"],
    lines: [
      yearLine("701", "8701", 1, 10, 1000, "2027-01-01"),
      yearLine("702", "8701", 2, 15, 1000, "2028-01-01"),
      yearLine("703", "8701", 3, 20, 1000, "2029-01-01"),
    ],
    hubspot: { hs_tcv: 45000, hs_acv: 45000, hs_arr: 45000, oneTime: 0 },
  },
  {
    key: "uplift-year-lines",
    description: "Three P12M year lines with a 3% yearly uplift on the unit price",
    currency: "USD",
    covers: ["annually:12m:year-line-uplift"],
    lines: [
      yearLine("801", "8801", 1, 10, 1000, "2027-06-01"),
      yearLine("802", "8801", 2, 10, 1030, "2028-06-01"),
      yearLine("803", "8801", 3, 10, 1060.9, "2029-06-01"),
    ],
    hubspot: { hs_tcv: 30909, hs_acv: 30909, hs_arr: 30909, oneTime: 0 },
  },
  {
    key: "one-time-only",
    description: "Services only: two one-time lines, one with a 10% discount",
    currency: "USD",
    covers: ["deal:one-time-only", "one-time:none:one-time"],
    lines: [oneTime("901", "Consulting", "CONS", 1, 5000, 5000), oneTime("902", "Workshop", "WKS", 1, 2500, 2250, { hs_discount_percentage: "10" })],
    hubspot: { hs_tcv: 7250, hs_acv: 7250, hs_arr: 0, oneTime: 7250 },
  },
];
