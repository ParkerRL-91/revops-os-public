import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the db client before importing the module
const mockUnsafe = vi.fn();
vi.mock("@/lib/db", () => ({
  client: { unsafe: mockUnsafe },
}));

import type { SlippingDeal, PushEvent } from "./slipping-deals";

// Import after mocks
const { getSlippingDeals, getDealPushHistory } = await import("./slipping-deals");

beforeEach(() => {
  mockUnsafe.mockReset();
});

describe("getSlippingDeals", () => {
  it("returns empty when no closedate changes exist", async () => {
    // Push rows query
    mockUnsafe.mockResolvedValueOnce([]);
    // Last week summary query
    mockUnsafe.mockResolvedValueOnce([]);

    const result = await getSlippingDeals({ orgId: "org-1" });

    expect(result.deals).toEqual([]);
    expect(result.summary.count).toBe(0);
    expect(result.summary.totalAmount).toBe(0);
  });

  it("identifies a deal pushed once", async () => {
    // Push rows (closedate changes)
    mockUnsafe.mockResolvedValueOnce([
      {
        hubspot_id: "deal-100",
        old_value: "2026-04-01T00:00:00Z",
        new_value: "2026-05-01T00:00:00Z",
        changed_at: "2026-03-20T10:00:00Z",
      },
    ]);

    // Deal metadata query
    mockUnsafe.mockResolvedValueOnce([
      {
        hubspot_id: "deal-100",
        deal_name: "Acme Corp Deal",
        owner_id: "owner-1",
        amount: "50000",
        closedate: "2026-05-01T00:00:00Z",
        company_name: "Acme Corp",
      },
    ]);

    // Last week summary
    mockUnsafe.mockResolvedValueOnce([]);

    const result = await getSlippingDeals({ orgId: "org-1" });

    expect(result.deals).toHaveLength(1);
    const deal = result.deals[0];
    expect(deal.dealHubspotId).toBe("deal-100");
    expect(deal.dealName).toBe("Acme Corp Deal");
    expect(deal.company).toBe("Acme Corp");
    expect(deal.pushCount).toBe(1);
    expect(deal.daysPushed).toBe(30); // April to May = 30 days
    expect(deal.amount).toBe(50000);
    expect(result.summary.count).toBe(1);
    expect(result.summary.totalAmount).toBe(50000);
  });

  it("does not count pull-ins (earlier dates) as pushes", async () => {
    mockUnsafe.mockResolvedValueOnce([
      {
        hubspot_id: "deal-200",
        old_value: "2026-06-01T00:00:00Z",
        new_value: "2026-05-01T00:00:00Z", // pulled in, not pushed
        changed_at: "2026-03-20T10:00:00Z",
      },
    ]);

    // Last week summary
    mockUnsafe.mockResolvedValueOnce([]);

    const result = await getSlippingDeals({ orgId: "org-1" });
    expect(result.deals).toHaveLength(0);
  });

  it("deduplicates same-day pushes", async () => {
    mockUnsafe.mockResolvedValueOnce([
      {
        hubspot_id: "deal-300",
        old_value: "2026-04-01T00:00:00Z",
        new_value: "2026-04-15T00:00:00Z",
        changed_at: "2026-03-20T09:00:00Z",
      },
      {
        hubspot_id: "deal-300",
        old_value: "2026-04-15T00:00:00Z",
        new_value: "2026-05-01T00:00:00Z",
        changed_at: "2026-03-20T15:00:00Z", // same day as above
      },
    ]);

    // Deal metadata
    mockUnsafe.mockResolvedValueOnce([
      {
        hubspot_id: "deal-300",
        deal_name: "Test Deal",
        owner_id: "owner-1",
        amount: "10000",
        closedate: "2026-05-01T00:00:00Z",
        company_name: null,
      },
    ]);

    // Last week summary
    mockUnsafe.mockResolvedValueOnce([]);

    const result = await getSlippingDeals({ orgId: "org-1" });
    expect(result.deals).toHaveLength(1);
    // Two changes same day = 1 push
    expect(result.deals[0].pushCount).toBe(1);
  });

  it("respects minPushes filter", async () => {
    // Deal with only 1 push
    mockUnsafe.mockResolvedValueOnce([
      {
        hubspot_id: "deal-400",
        old_value: "2026-04-01T00:00:00Z",
        new_value: "2026-05-01T00:00:00Z",
        changed_at: "2026-03-10T10:00:00Z",
      },
    ]);

    // Last week summary
    mockUnsafe.mockResolvedValueOnce([]);

    const result = await getSlippingDeals({ orgId: "org-1", minPushes: 2 });
    expect(result.deals).toHaveLength(0);
  });

  it("counts multiple pushes on different days", async () => {
    mockUnsafe.mockResolvedValueOnce([
      {
        hubspot_id: "deal-500",
        old_value: "2026-03-15T00:00:00Z",
        new_value: "2026-04-01T00:00:00Z",
        changed_at: "2026-03-10T10:00:00Z",
      },
      {
        hubspot_id: "deal-500",
        old_value: "2026-04-01T00:00:00Z",
        new_value: "2026-05-01T00:00:00Z",
        changed_at: "2026-03-25T10:00:00Z", // different day
      },
      {
        hubspot_id: "deal-500",
        old_value: "2026-05-01T00:00:00Z",
        new_value: "2026-06-01T00:00:00Z",
        changed_at: "2026-04-01T10:00:00Z", // different day
      },
    ]);

    // Deal metadata
    mockUnsafe.mockResolvedValueOnce([
      {
        hubspot_id: "deal-500",
        deal_name: "Chronic Slipper",
        owner_id: "owner-2",
        amount: "75000",
        closedate: "2026-06-01T00:00:00Z",
        company_name: "SlowCo",
      },
    ]);

    // Last week summary
    mockUnsafe.mockResolvedValueOnce([]);

    const result = await getSlippingDeals({ orgId: "org-1" });
    expect(result.deals).toHaveLength(1);
    expect(result.deals[0].pushCount).toBe(3);
    expect(result.deals[0].company).toBe("SlowCo");
  });

  it("excludes closed deals", async () => {
    mockUnsafe.mockResolvedValueOnce([
      {
        hubspot_id: "deal-600",
        old_value: "2026-04-01T00:00:00Z",
        new_value: "2026-05-01T00:00:00Z",
        changed_at: "2026-03-20T10:00:00Z",
      },
    ]);

    // Deal metadata returns empty (deal is closed, filtered by WHERE clause)
    mockUnsafe.mockResolvedValueOnce([]);

    // Last week summary
    mockUnsafe.mockResolvedValueOnce([]);

    const result = await getSlippingDeals({ orgId: "org-1" });
    expect(result.deals).toHaveLength(0);
  });
});

describe("getDealPushHistory", () => {
  it("returns all closedate changes for a deal", async () => {
    mockUnsafe.mockResolvedValueOnce([
      {
        old_value: "2026-03-01T00:00:00Z",
        new_value: "2026-04-01T00:00:00Z",
        changed_at: "2026-02-15T10:00:00Z",
      },
      {
        old_value: "2026-04-01T00:00:00Z",
        new_value: "2026-03-15T00:00:00Z", // pull-in
        changed_at: "2026-03-01T10:00:00Z",
      },
      {
        old_value: "2026-03-15T00:00:00Z",
        new_value: "2026-05-01T00:00:00Z",
        changed_at: "2026-03-10T10:00:00Z",
      },
    ]);

    const history = await getDealPushHistory("org-1", "deal-abc");
    expect(history).toHaveLength(3);
    // First event: push (31 days forward)
    expect(history[0].daysMoved).toBe(31);
    // Second event: pull-in (negative = -17 days)
    expect(history[1].daysMoved).toBe(-17);
    // Third event: push (47 days forward)
    expect(history[2].daysMoved).toBe(47);
  });

  it("returns empty for deal with no closedate changes", async () => {
    mockUnsafe.mockResolvedValueOnce([]);
    const history = await getDealPushHistory("org-1", "deal-none");
    expect(history).toEqual([]);
  });
});
