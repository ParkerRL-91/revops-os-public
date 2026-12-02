import { describe, it, expect } from "vitest";
import { buildRenewalProposal, lastDayOfMonth, projectRenewalsForDeals, type ProjectedRenewalInput } from "./engine";
import type { RenewalInputDeal, RenewalInputLineItem } from "./types";

// ─── Helpers ─────────────────────────────────────────────────────

function makeDeal(overrides: Partial<RenewalInputDeal> = {}): RenewalInputDeal {
  return {
    hubspotId: "deal-001",
    dealName: "Acme Corp — Support",
    closeDate: "2023-03-15",
    billingStartDate: null,
    amount: 120000,
    pipeline: "default",
    dealStage: "closedwon",
    ownerId: "owner-1",
    currency: "EUR",
    ...overrides,
  };
}

function makeLineItem(overrides: Partial<RenewalInputLineItem> = {}): RenewalInputLineItem {
  return {
    hubspotId: "li-001",
    name: "Support License",
    quantity: 1,
    price: 120000,
    amount: 120000,
    billingPeriod: "P12M",
    billingStartDate: null,
    termMonths: null,
    ...overrides,
  };
}

// ─── lastDayOfMonth ───────────────────────────────────────────────
//
// mrr-engine convention: endDate = last day of the month that (effectiveStart + term) falls in.
// e.g. effectiveStart Apr 1 2023, +12mo = Apr 1 2024 → last day Apr 2024 = Apr 30 2024
// Renewal billing start = firstOfNextMonth(endDate) = May 1 2024

describe("lastDayOfMonth", () => {
  it("returns last day of March", () => {
    expect(lastDayOfMonth(new Date("2026-03-01")).toISOString().split("T")[0]).toBe("2026-03-31");
  });

  it("returns last day of April", () => {
    expect(lastDayOfMonth(new Date("2026-04-15")).toISOString().split("T")[0]).toBe("2026-04-30");
  });

  it("returns last day of February (non-leap year 2025)", () => {
    expect(lastDayOfMonth(new Date("2025-02-01")).toISOString().split("T")[0]).toBe("2025-02-28");
  });

  it("returns last day of February (leap year 2024)", () => {
    expect(lastDayOfMonth(new Date("2024-02-01")).toISOString().split("T")[0]).toBe("2024-02-29");
  });
});

// ─── buildRenewalProposal ─────────────────────────────────────────
//
// Date convention (same as mrr-engine.ts):
//   effectiveStart = first of next month after closeDate
//   endDate = last day of (effectiveStart + termMonths)
//   renewalBillingStart = first day after endDate (first of next month)
//   renewalCloseDate = endDate (same as original end)

describe("buildRenewalProposal — 12-month term", () => {
  // closeDate 2023-03-15 → effectiveStart Apr 1 2023 → +12mo → Apr 1 2024 → endDate Apr 30 2024
  // renewalBillingStart = May 1 2024, renewalCloseDate = Apr 30 2024

  it("computes renewal billing start as first of month after original end", () => {
    const deal = makeDeal({ closeDate: "2023-03-15" });
    const lineItems = [makeLineItem({ billingPeriod: "P12M" })];
    const proposal = buildRenewalProposal(deal, lineItems, 1);
    expect(proposal.renewalBillingStart).toBe("2024-05-01");
  });

  it("sets renewal close date equal to original end date", () => {
    const deal = makeDeal({ closeDate: "2023-03-15" });
    const proposal = buildRenewalProposal(deal, [makeLineItem({ billingPeriod: "P12M" })], 1);
    expect(proposal.renewalDeal.closedate).toBe("2024-04-30");
  });

  it("computes renewal end date = last day of (renewal billing start + term)", () => {
    const deal = makeDeal({ closeDate: "2023-03-15" });
    const proposal = buildRenewalProposal(deal, [makeLineItem({ billingPeriod: "P12M" })], 1);
    // Renewal: May 1 2024 + 12mo = May 1 2025 → last day May 2025 = May 31 2025
    expect(proposal.renewalEndDate).toBe("2025-05-31");
  });

  it("names the first renewal with '— Renewal' suffix", () => {
    const deal = makeDeal();
    const proposal = buildRenewalProposal(deal, [makeLineItem()], 1);
    expect(proposal.renewalDeal.dealname).toBe("Acme Corp — Support — Renewal");
  });

  it("names the second renewal with number suffix", () => {
    const deal = makeDeal();
    const proposal = buildRenewalProposal(deal, [makeLineItem()], 2);
    expect(proposal.renewalDeal.dealname).toBe("Acme Corp — Support — Renewal 2");
  });
});

describe("buildRenewalProposal — 36-month term", () => {
  // closeDate 2023-01-10 → effectiveStart Feb 1 2023 → +36mo = Feb 1 2026 → endDate Feb 28 2026
  // renewalBillingStart = Mar 1 2026, renewalCloseDate = Feb 28 2026
  // renewal end = last day of (Mar 1 2026 + 36mo) = last day of Mar 2029 = Mar 31 2029

  it("computes correct renewal dates for P36M term", () => {
    const deal = makeDeal({ closeDate: "2023-01-10" });
    const lineItems = [makeLineItem({ billingPeriod: "P36M" })];
    const proposal = buildRenewalProposal(deal, lineItems, 1);

    expect(proposal.originalDeal.endDate).toBe("2026-02-28");
    expect(proposal.renewalBillingStart).toBe("2026-03-01");
    expect(proposal.renewalDeal.closedate).toBe("2026-02-28");
    expect(proposal.renewalEndDate).toBe("2029-03-31");
  });
});

describe("buildRenewalProposal — 60-month term", () => {
  // closeDate 2021-06-20 → effectiveStart Jul 1 2021 → +60mo = Jul 1 2026 → endDate Jul 31 2026
  // renewalBillingStart = Aug 1 2026
  // renewal end = last day of (Aug 1 2026 + 60mo) = last day of Aug 2031 = Aug 31 2031

  it("computes correct dates for P60M term", () => {
    const deal = makeDeal({ closeDate: "2021-06-20" });
    const lineItems = [makeLineItem({ billingPeriod: "P60M" })];
    const proposal = buildRenewalProposal(deal, lineItems, 1);

    expect(proposal.originalDeal.endDate).toBe("2026-07-31");
    expect(proposal.renewalBillingStart).toBe("2026-08-01");
    expect(proposal.renewalEndDate).toBe("2031-08-31");
  });
});

describe("buildRenewalProposal — no line items", () => {
  // closeDate 2023-06-01 → effectiveStart Jul 1 2023 → default 12mo → endDate Jul 31 2024
  // renewalBillingStart = Aug 1 2024

  it("defaults to 12-month term when no line items", () => {
    const deal = makeDeal({ closeDate: "2023-06-01" });
    const proposal = buildRenewalProposal(deal, [], 1);

    expect(proposal.originalDeal.termMonths).toBe(12);
    expect(proposal.renewalBillingStart).toBe("2024-08-01");
  });
});

describe("buildRenewalProposal — line item fields", () => {
  it("copies all line item fields to renewal", () => {
    const deal = makeDeal();
    const li = makeLineItem({
      billingPeriod: "P12M",
      productId: "prod-abc",
      discount: "1000",
      discountPercentage: "10",
      sku: "SKU-001",
      description: "Annual support license",
    });
    const proposal = buildRenewalProposal(deal, [li], 1);
    const rli = proposal.renewalLineItems[0];

    expect(rli.hs_product_id).toBe("prod-abc");
    expect(rli.discount).toBe("1000");
    expect(rli.hs_discount_percentage).toBe("10");
    expect(rli.hs_sku).toBe("SKU-001");
    expect(rli.description).toBe("Annual support license");
  });

  it("sets billing_start_date on line item to renewal billing start", () => {
    // closeDate 2023-03-15 → effectiveStart Apr 1 2023 → endDate Apr 30 2024
    // renewalBillingStart = May 1 2024
    const deal = makeDeal({ closeDate: "2023-03-15" });
    const proposal = buildRenewalProposal(deal, [makeLineItem({ billingPeriod: "P12M" })], 1);
    expect(proposal.renewalLineItems[0].hs_recurring_billing_start_date).toBe("2024-05-01");
  });
});

describe("buildRenewalProposal — February edge cases", () => {
  it("handles deal with end date in February (non-leap year)", () => {
    // closeDate 2025-01-05 → effectiveStart Feb 1 2025 → +12mo = Feb 1 2026 → endDate Feb 28 2026
    // renewalBillingStart = Mar 1 2026
    const deal = makeDeal({ closeDate: "2025-01-05" });
    const proposal = buildRenewalProposal(deal, [makeLineItem({ billingPeriod: "P12M" })], 1);

    expect(proposal.originalDeal.endDate).toBe("2026-02-28");
    expect(proposal.renewalBillingStart).toBe("2026-03-01");
    // Renewal: Mar 1 2026 + 12mo = Mar 1 2027 → last day Mar 2027 = Mar 31 2027
    expect(proposal.renewalEndDate).toBe("2027-03-31");
  });

  it("handles deal starting March (end date in March)", () => {
    // closeDate 2024-02-10 → effectiveStart Mar 1 2024 → +24mo = Mar 1 2026 → endDate Mar 31 2026
    // renewalBillingStart = Apr 1 2026
    const deal = makeDeal({ closeDate: "2024-02-10" });
    const proposal = buildRenewalProposal(deal, [makeLineItem({ billingPeriod: "P24M" })], 1);

    expect(proposal.originalDeal.endDate).toBe("2026-03-31");
    expect(proposal.renewalBillingStart).toBe("2026-04-01");
  });
});

describe("buildRenewalProposal — metadata", () => {
  it("sets dealtype to existingbusiness", () => {
    const proposal = buildRenewalProposal(makeDeal(), [makeLineItem()], 1);
    expect(proposal.renewalDeal.dealtype).toBe("existingbusiness");
  });

  it("copies pipeline, owner, currency from original deal", () => {
    const deal = makeDeal({ pipeline: "enterprise", ownerId: "owner-42", currency: "USD" });
    const proposal = buildRenewalProposal(deal, [makeLineItem()], 1);
    expect(proposal.renewalDeal.pipeline).toBe("enterprise");
    expect(proposal.renewalDeal.hubspot_owner_id).toBe("owner-42");
    expect(proposal.renewalDeal.deal_currency_code).toBe("USD");
  });

  it("sets renewalNumber in proposal", () => {
    expect(buildRenewalProposal(makeDeal(), [makeLineItem()], 3).renewalNumber).toBe(3);
  });
});

// ─── projectRenewalsForDeals ─────────────────────────────────────

describe("projectRenewalsForDeals", () => {
  function makeProjInput(overrides: Partial<ProjectedRenewalInput> = {}): ProjectedRenewalInput {
    return {
      dealId: "deal-001",
      dealName: "Test Deal",
      amount: 120000,
      closeDate: "2026-06-15",
      probability: 50,
      termMonths: 12,
      billingStartDate: null,
      fxRate: 1,
      ...overrides,
    };
  }

  it("projects a renewal for a recurring deal", () => {
    const results = projectRenewalsForDeals([makeProjInput()]);
    expect(results).toHaveLength(1);
    expect(results[0].dealId).toBe("deal-001");
    expect(results[0].renewalAmount).toBe(120000);
    expect(results[0].isFromPipeline).toBe(true);
  });

  it("weights renewal amount by probability", () => {
    const results = projectRenewalsForDeals([makeProjInput({ probability: 50 })]);
    expect(results[0].weightedAmount).toBe(60000);
  });

  it("skips non-recurring deals (termMonths <= 1)", () => {
    const results = projectRenewalsForDeals([makeProjInput({ termMonths: 1 })]);
    expect(results).toHaveLength(0);
  });

  it("skips deals with zero probability", () => {
    const results = projectRenewalsForDeals([makeProjInput({ probability: 0 })]);
    expect(results).toHaveLength(0);
  });

  it("calculates renewal date as billingStart + termMonths", () => {
    const results = projectRenewalsForDeals([
      makeProjInput({ billingStartDate: "2026-07-01", termMonths: 12 }),
    ]);
    expect(results[0].renewalDate).toBe("2027-07-01");
  });

  it("uses first-of-next-month when no billingStartDate", () => {
    // closeDate is June 15 → first of next month = July 1
    // July 1 + 12 months = July 1 2027
    const results = projectRenewalsForDeals([
      makeProjInput({ closeDate: "2026-06-15", billingStartDate: null, termMonths: 12 }),
    ]);
    expect(results[0].renewalDate).toBe("2027-07-01");
  });

  it("applies fxRate to renewal amount", () => {
    const results = projectRenewalsForDeals([
      makeProjInput({ amount: 100000, fxRate: 1.35 }),
    ]);
    expect(results[0].renewalAmount).toBe(135000);
  });

  it("marks 100% probability deals as not from pipeline", () => {
    const results = projectRenewalsForDeals([makeProjInput({ probability: 100 })]);
    expect(results[0].isFromPipeline).toBe(false);
  });

  it("sorts results by renewal date", () => {
    const results = projectRenewalsForDeals([
      makeProjInput({ dealId: "d2", billingStartDate: "2027-01-01", termMonths: 12 }),
      makeProjInput({ dealId: "d1", billingStartDate: "2026-07-01", termMonths: 12 }),
    ]);
    expect(results[0].dealId).toBe("d1");
    expect(results[1].dealId).toBe("d2");
  });

  it("handles multiple deals", () => {
    const results = projectRenewalsForDeals([
      makeProjInput({ dealId: "d1", probability: 80 }),
      makeProjInput({ dealId: "d2", probability: 30 }),
      makeProjInput({ dealId: "d3", probability: 100 }),
    ]);
    expect(results).toHaveLength(3);
  });
});
