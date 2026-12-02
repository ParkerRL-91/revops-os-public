import { describe, it, expect, vi, beforeEach } from "vitest";

const { unsafeMock, findFirstOrgMock } = vi.hoisted(() => {
  return {
    unsafeMock: vi.fn(),
    findFirstOrgMock: vi.fn(async () => null as { orgConfig: unknown } | null),
  };
});

vi.mock("@/lib/db", () => ({
  client: { unsafe: unsafeMock },
  db: {
    query: {
      organizations: { findFirst: findFirstOrgMock },
    },
  },
  schema: {
    organizations: { id: "id" },
  },
}));

vi.mock("@/lib/db/schema", () => ({
  organizations: { id: "id" },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn(() => ({ __op: "eq" })),
}));

import { composeRevenueIntelligence } from "./composer";

// A deal row shaped like the raw SQL result from fetchDeals()'s query.
function dealRow(overrides: Record<string, unknown> = {}) {
  return {
    hubspot_id: "deal-1",
    dealname: "Multi-currency Deal",
    deal_amount: "1000",
    deal_amount_home_currency: "1300",
    closedate: "2026-05-01",
    dealstage: "negotiation",
    owner_id: "owner-1",
    is_closed_won: "false",
    probability: "50",
    pipeline: "default",
    currency_code: "EUR",
    billing_period: null,
    term_months: null,
    billing_start_date: null,
    ...overrides,
  };
}

beforeEach(() => {
  unsafeMock.mockReset();
  findFirstOrgMock.mockReset();
  findFirstOrgMock.mockResolvedValue(null);
});

describe("composeRevenueIntelligence — weightedAmount FX reconciliation", () => {
  it("sums per-deal weightedAmount to exactly the aggregate weightedPipelineAmount for a non-1 fxRate fixture", async () => {
    // fetchDeals query
    unsafeMock.mockResolvedValueOnce([
      dealRow({
        hubspot_id: "deal-1",
        deal_amount: "1000",
        deal_amount_home_currency: "1300", // fxRate = 1.3
        probability: "50",
        is_closed_won: "false",
      }),
      dealRow({
        hubspot_id: "deal-2",
        deal_amount: "2000",
        deal_amount_home_currency: "2600", // fxRate = 1.3
        probability: "25",
        is_closed_won: "false",
      }),
    ]);
    // fetchLineItemsForDeals: associations query
    unsafeMock.mockResolvedValueOnce([]);

    const result = await composeRevenueIntelligence("org-1");

    const summedWeighted = result.pipeline.deals.reduce(
      (sum, d) => sum + d.weightedAmount,
      0
    );

    expect(result.pipeline.weightedPipelineAmount).toBeCloseTo(summedWeighted, 6);
    // Sanity: fxRate is actually applied (not left at 1)
    expect(result.pipeline.deals[0].weightedAmount).toBeCloseTo(1000 * 1.3 * 0.5, 6);
    expect(result.pipeline.deals[1].weightedAmount).toBeCloseTo(2000 * 1.3 * 0.25, 6);
  });
});

describe("composeRevenueIntelligence — default currency fallback", () => {
  it("falls back to the hardcoded default when organizations.orgConfig.orgSettings has no defaultCurrency", async () => {
    findFirstOrgMock.mockResolvedValue(null);

    unsafeMock.mockResolvedValueOnce([
      dealRow({ hubspot_id: "deal-1", currency_code: null }),
    ]);
    unsafeMock.mockResolvedValueOnce([]);

    const result = await composeRevenueIntelligence("org-1");

    expect(result.pipeline.deals[0].currencyCode).toBe("USD");
  });

  it("reads the default currency from organizations.orgConfig.orgSettings.defaultCurrency", async () => {
    findFirstOrgMock.mockResolvedValue({
      orgConfig: { orgSettings: { defaultCurrency: "GBP" } },
    });

    unsafeMock.mockResolvedValueOnce([
      dealRow({ hubspot_id: "deal-1", currency_code: null }),
    ]);
    unsafeMock.mockResolvedValueOnce([]);

    const result = await composeRevenueIntelligence("org-1");

    expect(result.pipeline.deals[0].currencyCode).toBe("GBP");
  });
});
