import { describe, it, expect } from "vitest";
import {
  parseBillingPeriodToMonths,
  calculateLineItemMrr,
  calculateSubscriptionDates,
  buildSubscriptionSummary,
  type LineItemData,
} from "./mrr-engine";

// ─── parseBillingPeriodToMonths ─────────────────────────────────

describe("parseBillingPeriodToMonths", () => {
  it("parses monthly period", () => {
    expect(parseBillingPeriodToMonths("P1M")).toBe(1);
  });

  it("parses quarterly period", () => {
    expect(parseBillingPeriodToMonths("P3M")).toBe(3);
  });

  it("parses semi-annual period", () => {
    expect(parseBillingPeriodToMonths("P6M")).toBe(6);
  });

  it("parses annual period (P12M)", () => {
    expect(parseBillingPeriodToMonths("P12M")).toBe(12);
  });

  it("parses annual period (P1Y)", () => {
    expect(parseBillingPeriodToMonths("P1Y")).toBe(12);
  });

  it("parses multi-year period", () => {
    expect(parseBillingPeriodToMonths("P2Y")).toBe(24);
  });

  it("handles lowercase", () => {
    expect(parseBillingPeriodToMonths("p12m")).toBe(12);
  });

  it("returns null for null input", () => {
    expect(parseBillingPeriodToMonths(null)).toBeNull();
  });

  it("returns null for unrecognized format", () => {
    expect(parseBillingPeriodToMonths("weekly")).toBeNull();
  });
});

// ─── calculateLineItemMrr ───────────────────────────────────────
//
// Excel methodology: amount = ACV (annual contract value).
// MRR = amount / 12 always — billing period is the contract term, not payment frequency.
// Any billing period string → recurring. No billing period → one-time.

describe("calculateLineItemMrr", () => {
  it("normalizes annual billing to MRR (P12M, ACV=1200 → MRR=100)", () => {
    const result = calculateLineItemMrr(1200, "P12M");
    expect(result.mrr).toBe(100);
    expect(result.isRecurring).toBe(true);
  });

  it("normalizes P1M billing to MRR (ACV=1200 → MRR=100)", () => {
    // amount is ACV not monthly price; P1M is the billing frequency/term string
    const result = calculateLineItemMrr(1200, "P1M");
    expect(result.mrr).toBe(100);
    expect(result.isRecurring).toBe(true);
  });

  it("normalizes quarterly billing to MRR (P3M, ACV=1200 → MRR=100)", () => {
    const result = calculateLineItemMrr(1200, "P3M");
    expect(result.mrr).toBe(100);
    expect(result.isRecurring).toBe(true);
  });

  it("normalizes semi-annual billing to MRR (P6M, ACV=1200 → MRR=100)", () => {
    const result = calculateLineItemMrr(1200, "P6M");
    expect(result.mrr).toBe(100);
    expect(result.isRecurring).toBe(true);
  });

  it("treats null billing period as one-time (MRR = 0)", () => {
    const result = calculateLineItemMrr(500, null);
    expect(result.mrr).toBe(0);
    expect(result.isRecurring).toBe(false);
  });

  it("handles negative amounts (recurring discounts)", () => {
    const result = calculateLineItemMrr(-120, "P12M");
    expect(result.mrr).toBe(-10);
    expect(result.isRecurring).toBe(true);
  });

  it("handles $0 amount", () => {
    const result = calculateLineItemMrr(0, "P1M");
    expect(result.mrr).toBe(0);
    expect(result.isRecurring).toBe(true);
  });
});

// ─── calculateSubscriptionDates ─────────────────────────────────

describe("calculateSubscriptionDates", () => {
  const closeDate = new Date("2026-01-15");

  it("uses max term_in_months from line items", () => {
    const lineItems: LineItemData[] = [
      { hubspotId: "1", name: "A", amount: 1200, billingPeriod: "P1M", billingStartDate: null, termMonths: 6, quantity: 1, price: 1200 },
      { hubspotId: "2", name: "B", amount: 1200, billingPeriod: "P12M", billingStartDate: null, termMonths: 12, quantity: 1, price: 1200 },
    ];
    const result = calculateSubscriptionDates(closeDate, null, lineItems);
    expect(result.termMonths).toBe(12);
  });

  it("falls back to billing period when no term_in_months", () => {
    const lineItems: LineItemData[] = [
      { hubspotId: "1", name: "A", amount: 1200, billingPeriod: "P6M", billingStartDate: null, termMonths: null, quantity: 1, price: 1200 },
    ];
    const result = calculateSubscriptionDates(closeDate, null, lineItems);
    expect(result.termMonths).toBe(6);
  });

  it("defaults to 12 months when no term data at all", () => {
    const lineItems: LineItemData[] = [
      { hubspotId: "1", name: "A", amount: 1200, billingPeriod: null, billingStartDate: null, termMonths: null, quantity: 1, price: 1200 },
    ];
    const result = calculateSubscriptionDates(closeDate, null, lineItems);
    expect(result.termMonths).toBe(12);
  });

  it("defaults to 12 months for empty line items array", () => {
    const result = calculateSubscriptionDates(closeDate, null, []);
    expect(result.termMonths).toBe(12);
  });

  it("uses explicit billingStartDate over first-of-next-month", () => {
    const lineItems: LineItemData[] = [];
    const result = calculateSubscriptionDates(closeDate, "2026-03-01", lineItems);
    // Explicit start date should be used directly
    expect(result.effectiveStart.getUTCFullYear()).toBe(2026);
    expect(result.effectiveStart.getUTCMonth()).toBe(2); // March = 2 (0-indexed)
  });

  it("defaults effectiveStart to first-of-next-month(closeDate) when no billingStartDate", () => {
    const result = calculateSubscriptionDates(closeDate, null, []);
    // closeDate = Jan 15 → effectiveStart = Feb 1
    expect(result.effectiveStart.getUTCFullYear()).toBe(2026);
    expect(result.effectiveStart.getUTCMonth()).toBe(1); // Feb = 1 (0-indexed)
    expect(result.effectiveStart.getUTCDate()).toBe(1);
  });
});

// ─── buildSubscriptionSummary ───────────────────────────────────

describe("buildSubscriptionSummary", () => {
  const now = new Date("2026-06-15");

  it("calculates active subscription correctly", () => {
    const deals = [
      {
        hubspotId: "deal-1",
        dealName: "SaaS Annual",
        closeDate: "2026-01-01",
        exchangeRate: 1,
        currency: "USD",
        companyName: "Acme Corp",
        companyId: "comp-1",
        dealAmount: 12000,
      },
    ];
    const lineItems = new Map<string, LineItemData[]>();
    lineItems.set("deal-1", [
      { hubspotId: "li-1", name: "Annual License", amount: 12000, billingPeriod: "P12M", billingStartDate: null, termMonths: 12, quantity: 1, price: 12000 },
    ]);

    const result = buildSubscriptionSummary(deals, lineItems, now);

    expect(result.totalMrr).toBe(1000);
    expect(result.totalArr).toBe(12000);
    expect(result.activeSubscriptions).toBe(1);
    expect(result.expiredSubscriptions).toBe(0);
    expect(result.deals[0].isActive).toBe(true);
  });

  it("marks expired subscriptions correctly", () => {
    const deals = [
      {
        hubspotId: "deal-1",
        dealName: "Old Deal",
        closeDate: "2025-01-01",
        exchangeRate: 1,
        currency: "USD",
        companyName: "Old Corp",
        companyId: "comp-1",
        dealAmount: 6000,
      },
    ];
    const lineItems = new Map<string, LineItemData[]>();
    lineItems.set("deal-1", [
      { hubspotId: "li-1", name: "License", amount: 6000, billingPeriod: "P12M", billingStartDate: null, termMonths: 12, quantity: 1, price: 6000 },
    ]);

    const result = buildSubscriptionSummary(deals, lineItems, now);

    expect(result.totalMrr).toBe(0); // Expired = no MRR
    expect(result.activeSubscriptions).toBe(0);
    expect(result.expiredSubscriptions).toBe(1);
    expect(result.deals[0].isActive).toBe(false);
  });

  it("excludes $0 deals from MRR", () => {
    const deals = [
      {
        hubspotId: "deal-1",
        dealName: "Free Trial",
        closeDate: "2026-03-01",
        exchangeRate: 1,
        currency: "USD",
        companyName: "Trial Co",
        companyId: "comp-1",
        dealAmount: 0,
      },
    ];
    const lineItems = new Map<string, LineItemData[]>();
    lineItems.set("deal-1", [
      { hubspotId: "li-1", name: "Free License", amount: 0, billingPeriod: "P12M", billingStartDate: null, termMonths: 12, quantity: 1, price: 0 },
    ]);

    const result = buildSubscriptionSummary(deals, lineItems, now);
    expect(result.totalMrr).toBe(0);
  });

  it("handles mixed billing periods in one deal", () => {
    const deals = [
      {
        hubspotId: "deal-1",
        dealName: "Mixed Deal",
        closeDate: "2026-03-01",
        exchangeRate: 1,
        currency: "USD",
        companyName: "Mix Co",
        companyId: "comp-1",
        dealAmount: 0,
      },
    ];
    const lineItems = new Map<string, LineItemData[]>();
    lineItems.set("deal-1", [
      // ACV=1200 → MRR=100 (P1M is billing term/frequency, amount is still ACV)
      { hubspotId: "li-1", name: "Monthly", amount: 1200, billingPeriod: "P1M", billingStartDate: null, termMonths: 12, quantity: 1, price: 1200 },
      // ACV=1200 → MRR=100
      { hubspotId: "li-2", name: "Annual", amount: 1200, billingPeriod: "P12M", billingStartDate: null, termMonths: 12, quantity: 1, price: 1200 },
      // One-time: no MRR
      { hubspotId: "li-3", name: "Setup Fee", amount: 500, billingPeriod: null, billingStartDate: null, termMonths: null, quantity: 1, price: 500 },
    ]);

    const result = buildSubscriptionSummary(deals, lineItems, now);

    // 1200/12 + 1200/12 = 100 + 100 = 200 MRR
    expect(result.totalMrr).toBe(200);
    expect(result.totalOneTime).toBe(500);
  });

  it("applies exchange rate conversion", () => {
    const deals = [
      {
        hubspotId: "deal-1",
        dealName: "EUR Deal",
        closeDate: "2026-03-01",
        exchangeRate: 1.5, // EUR → USD at close date
        currency: "EUR",
        companyName: "Euro Co",
        companyId: "comp-1",
        dealAmount: 0,
      },
    ];
    const lineItems = new Map<string, LineItemData[]>();
    lineItems.set("deal-1", [
      { hubspotId: "li-1", name: "License", amount: 1200, billingPeriod: "P12M", billingStartDate: null, termMonths: 12, quantity: 1, price: 1200 },
    ]);

    const result = buildSubscriptionSummary(deals, lineItems, now);

    // 1200 * 1.5 = 1800 USD / 12 = 150 MRR
    expect(result.totalMrr).toBe(150);
  });

  it("groups by company and sums overlapping deals", () => {
    const deals = [
      {
        hubspotId: "deal-1",
        dealName: "Base Plan",
        closeDate: "2026-01-01",
        exchangeRate: 1,
        currency: "USD",
        companyName: "Big Co",
        companyId: "comp-1",
        dealAmount: 0,
      },
      {
        hubspotId: "deal-2",
        dealName: "Expansion",
        closeDate: "2026-04-01",
        exchangeRate: 1,
        currency: "USD",
        companyName: "Big Co",
        companyId: "comp-1",
        dealAmount: 0,
      },
    ];
    const lineItems = new Map<string, LineItemData[]>();
    lineItems.set("deal-1", [
      { hubspotId: "li-1", name: "Base", amount: 1200, billingPeriod: "P12M", billingStartDate: null, termMonths: 12, quantity: 1, price: 1200 },
    ]);
    lineItems.set("deal-2", [
      { hubspotId: "li-2", name: "Add-on", amount: 600, billingPeriod: "P12M", billingStartDate: null, termMonths: 12, quantity: 1, price: 600 },
    ]);

    const result = buildSubscriptionSummary(deals, lineItems, now);

    // Both deals active, same company
    expect(result.companies).toHaveLength(1);
    expect(result.companies[0].companyName).toBe("Big Co");
    expect(result.companies[0].totalMrr).toBe(150); // 1200/12 + 600/12 = 100 + 50
    expect(result.companies[0].activeDeals).toBe(2);
  });

  it("identifies renewing soon deals", () => {
    // closeDate: 2025-07-15, effectiveStart: 2025-08-01, term 12m, endDate: 2026-08-01
    // now: 2026-06-15 → active; endDate within 90 days → renewing_soon
    const deals = [
      {
        hubspotId: "deal-1",
        dealName: "Expiring Soon",
        closeDate: "2025-07-15",
        exchangeRate: 1,
        currency: "USD",
        companyName: "Soon Co",
        companyId: "comp-1",
        dealAmount: 0,
      },
    ];
    const lineItems = new Map<string, LineItemData[]>();
    lineItems.set("deal-1", [
      { hubspotId: "li-1", name: "License", amount: 1200, billingPeriod: "P12M", billingStartDate: null, termMonths: 12, quantity: 1, price: 1200 },
    ]);

    const result = buildSubscriptionSummary(deals, lineItems, now);

    expect(result.renewingSoon).toBe(1);
    expect(result.deals[0].isRenewingSoon).toBe(true);
    expect(result.deals[0].status).toBe("renewing_soon");
  });

  it("handles deals with no line items as one-time", () => {
    const deals = [
      {
        hubspotId: "deal-1",
        dealName: "No Items Deal",
        closeDate: "2026-03-01",
        exchangeRate: 1,
        currency: "USD",
        companyName: "No Items Co",
        companyId: "comp-1",
        dealAmount: 5000,
      },
    ];

    const result = buildSubscriptionSummary(deals, new Map(), now);

    expect(result.totalMrr).toBe(0);
    expect(result.totalOneTime).toBe(5000);
    // Deal is still "active" (within term) even though all revenue is one-time
    expect(result.activeSubscriptions).toBe(1);
  });

  it("handles recurring discount (negative line item)", () => {
    const deals = [
      {
        hubspotId: "deal-1",
        dealName: "Discounted Deal",
        closeDate: "2026-03-01",
        exchangeRate: 1,
        currency: "USD",
        companyName: "Discount Co",
        companyId: "comp-1",
        dealAmount: 0,
      },
    ];
    const lineItems = new Map<string, LineItemData[]>();
    lineItems.set("deal-1", [
      { hubspotId: "li-1", name: "License", amount: 1200, billingPeriod: "P12M", billingStartDate: null, termMonths: 12, quantity: 1, price: 1200 },
      { hubspotId: "li-2", name: "10% Discount", amount: -120, billingPeriod: "P12M", billingStartDate: null, termMonths: 12, quantity: 1, price: -120 },
    ]);

    const result = buildSubscriptionSummary(deals, lineItems, now);

    // 1200/12 - 120/12 = 100 - 10 = 90
    expect(result.totalMrr).toBe(90);
  });
});
