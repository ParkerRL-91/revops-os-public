import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockUnsafe = vi.fn();

vi.mock("@/lib/db", () => ({
  client: {
    unsafe: (...args: unknown[]) => mockUnsafe(...args),
  },
}));

import { computeNRR, computeAccountHealth } from "./nrr";

// Freeze time at 2026-04-06 UTC so all date comparisons are deterministic
const FROZEN_NOW = new Date("2026-04-06T12:00:00.000Z");

// Period start for TTM (12 months) = 2025-04-01
// Rows that should be active at 2025-04-01 AND 2026-04-06:
//   billing_start <= 2025-04-01  AND  end_date > 2025-04-01
//   billing_start <= 2026-04-06  AND  end_date > 2026-04-06

// Helper: a subscription active across the full TTM window
function activeRow(accountId: string, amount: number, accountName = "Acme Co") {
  return {
    account_id: accountId,
    account_name: accountName,
    amount: String(amount),
    term_months: "24",
    billing_start: "2025-01-01",  // before period start (2025-04-01)
    end_date: "2027-01-01",        // after now (2026-04-06)
  };
}

// Helper: a subscription that was active at period start but expired before now
function lapsedRow(accountId: string, amount: number, accountName = "Acme Co") {
  return {
    account_id: accountId,
    account_name: accountName,
    amount: String(amount),
    term_months: "12",
    billing_start: "2025-01-01",  // before period start ✓
    end_date: "2026-01-01",        // before now (2026-04-06) → lapsed ✓
  };
}

// Helper: a NEW subscription (started after period start, active now = expansion)
function newRow(accountId: string, amount: number, accountName = "Acme Co") {
  return {
    account_id: accountId,
    account_name: accountName,
    amount: String(amount),
    term_months: "12",
    billing_start: "2026-02-01",  // after period start → NOT in cohort start ARR
    end_date: "2027-02-01",        // after now → active now
  };
}

describe("computeNRR", () => {
  beforeEach(() => {
    vi.resetAllMocks(); // resets mock implementations AND clears the mockResolvedValueOnce queue
    vi.useFakeTimers();
    vi.setSystemTime(FROZEN_NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns empty result when no line items exist", async () => {
    mockUnsafe.mockResolvedValueOnce([]); // line items
    mockUnsafe.mockResolvedValueOnce([]); // trend

    const result = await computeNRR("org-1", 12);

    expect(result.nrr).toBe(0);
    expect(result.grr).toBe(0);
    expect(result.logoRetention).toBe(0);
    expect(result.cohortSize).toBe(0);
    expect(result.startingArr).toBe(0);
    expect(result.pendingArr).toBe(0);
    expect(result.pendingAccounts).toBe(0);
    expect(result.trend).toEqual([]);
  });

  it("computes 100% NRR when all subscriptions are continuously active", async () => {
    mockUnsafe.mockResolvedValueOnce([
      activeRow("acct-1", 1000),
      activeRow("acct-2", 2000),
    ]);
    // No lapsed accounts → no open deals query
    mockUnsafe.mockResolvedValueOnce([]); // trend

    const result = await computeNRR("org-1", 12);

    expect(result.nrr).toBe(1);
    expect(result.grr).toBe(1);
    expect(result.logoRetention).toBe(1);
    expect(result.startingArr).toBe(3000);
    expect(result.currentArr).toBe(3000);
    expect(result.expansion).toBe(0);
    expect(result.contraction).toBe(0);
    expect(result.churn).toBe(0);
    expect(result.cohortSize).toBe(2);
    expect(result.activeAccounts).toBe(2);
  });

  it("computes churn when billing lapsed and no open renewal deal exists", async () => {
    mockUnsafe.mockResolvedValueOnce([
      lapsedRow("acct-1", 1000), // lapsed — billing ended Jan 2026
      activeRow("acct-2", 2000), // still active
    ]);
    mockUnsafe.mockResolvedValueOnce([]); // open deals → none for acct-1
    mockUnsafe.mockResolvedValueOnce([]); // trend

    const result = await computeNRR("org-1", 12);

    expect(result.startingArr).toBe(3000);
    expect(result.churn).toBe(1000);
    expect(result.grr).toBeCloseTo(2000 / 3000, 4);
    expect(result.nrr).toBeCloseTo(2000 / 3000, 4);
    expect(result.logoRetention).toBeCloseTo(1 / 2, 4);
    expect(result.pendingArr).toBe(0);
    expect(result.pendingAccounts).toBe(0);
  });

  it("does not count lapsed account as churned when open renewal deal exists", async () => {
    mockUnsafe.mockResolvedValueOnce([
      lapsedRow("acct-1", 5000),
    ]);
    mockUnsafe.mockResolvedValueOnce([{ account_id: "acct-1" }]); // open deal exists
    mockUnsafe.mockResolvedValueOnce([]); // trend

    const result = await computeNRR("org-1", 12);

    expect(result.churn).toBe(0);
    expect(result.pendingArr).toBe(5000);
    expect(result.pendingAccounts).toBe(1);
    // Retained at starting ARR → NRR/GRR = 100%
    expect(result.nrr).toBe(1);
    expect(result.grr).toBe(1);
    expect(result.activeAccounts).toBe(1);
  });

  it("computes expansion when account adds more ARR in the same period", async () => {
    mockUnsafe.mockResolvedValueOnce([
      activeRow("acct-1", 1000), // active across full window
      newRow("acct-1", 500),     // same account adds a new line item mid-period
    ]);
    // No lapsed accounts
    mockUnsafe.mockResolvedValueOnce([]); // trend

    const result = await computeNRR("org-1", 12);

    // arrStart = 1000 (newRow started after period start, not counted)
    // arrNow = 1000 + 500 = 1500
    expect(result.startingArr).toBe(1000);
    expect(result.expansion).toBe(500);
    expect(result.churn).toBe(0);
    expect(result.nrr).toBeCloseTo(1500 / 1000, 4);
    expect(result.grr).toBe(1);
    expect(result.logoRetention).toBe(1);
  });

  it("floors GRR at 0 when full churn with no open deals", async () => {
    mockUnsafe.mockResolvedValueOnce([
      lapsedRow("acct-1", 1000),
    ]);
    mockUnsafe.mockResolvedValueOnce([]); // open deals → none
    mockUnsafe.mockResolvedValueOnce([]); // trend

    const result = await computeNRR("org-1", 12);

    expect(result.grr).toBe(0);
    expect(result.nrr).toBe(0);
    expect(result.churn).toBe(1000);
    expect(result.logoRetention).toBe(0);
    expect(result.pendingArr).toBe(0);
    expect(result.pendingAccounts).toBe(0);
  });

  it("correctly separates pending and confirmed churn across multiple accounts", async () => {
    mockUnsafe.mockResolvedValueOnce([
      lapsedRow("acct-1", 5000), // will have open deal → pending
      lapsedRow("acct-2", 3000), // no open deal → churned
      activeRow("acct-3", 2000), // still active
    ]);
    mockUnsafe.mockResolvedValueOnce([
      { account_id: "acct-1" }, // only acct-1 has open deal
    ]);
    mockUnsafe.mockResolvedValueOnce([]); // trend

    const result = await computeNRR("org-1", 12);

    expect(result.startingArr).toBe(10000);
    expect(result.churn).toBe(3000);           // acct-2 churned
    expect(result.pendingArr).toBe(5000);      // acct-1 pending
    expect(result.pendingAccounts).toBe(1);
    expect(result.activeAccounts).toBe(2);     // acct-1 (pending) + acct-3
    expect(result.grr).toBeCloseTo(7000 / 10000, 4); // (10000 - 3000) / 10000
  });
});

describe("computeAccountHealth", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(FROZEN_NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns no accounts when no line items exist", async () => {
    mockUnsafe.mockResolvedValueOnce([]); // line items

    const result = await computeAccountHealth("org-1", 12);

    expect(result.periodMonths).toBe(12);
    expect(result.accounts).toEqual([]);
  });

  it("classifies a fully retained account with a mid-range health score", async () => {
    mockUnsafe.mockResolvedValueOnce([
      activeRow("acct-1", 1000, "Acme Co"),
    ]);
    // no lapsed accounts → no open-deals query

    const result = await computeAccountHealth("org-1", 12);

    expect(result.accounts).toHaveLength(1);
    const acct = result.accounts[0];
    expect(acct.accountId).toBe("acct-1");
    expect(acct.accountName).toBe("Acme Co");
    expect(acct.status).toBe("retained");
    expect(acct.startingArr).toBe(1000);
    expect(acct.currentArr).toBe(1000);
    expect(acct.arrDelta).toBe(0);
    expect(acct.healthScore).toBe(60);
  });

  it("classifies expansion accounts with a health score above retained baseline", async () => {
    mockUnsafe.mockResolvedValueOnce([
      activeRow("acct-1", 1000, "Acme Co"),
      newRow("acct-1", 1000, "Acme Co"), // doubles ARR → full expansion credit
    ]);

    const result = await computeAccountHealth("org-1", 12);

    const acct = result.accounts.find((a) => a.accountId === "acct-1")!;
    expect(acct.status).toBe("expansion");
    expect(acct.startingArr).toBe(1000);
    expect(acct.currentArr).toBe(2000);
    expect(acct.arrDelta).toBe(1000);
    expect(acct.healthScore).toBe(100);
  });

  it("classifies contraction accounts with a health score below retained baseline", async () => {
    mockUnsafe.mockResolvedValueOnce([
      {
        account_id: "acct-1",
        account_name: "Shrinking Co",
        amount: "1000",
        term_months: "24",
        billing_start: "2025-01-01",
        end_date: "2027-01-01",
      },
      {
        // A second, smaller-value line item lapses mid-period, netting
        // arrNow below arrStart for the account (contraction).
        account_id: "acct-1",
        account_name: "Shrinking Co",
        amount: "500",
        term_months: "6",
        billing_start: "2025-01-01",
        end_date: "2025-07-01",
      },
    ]);

    const result = await computeAccountHealth("org-1", 12);

    const acct = result.accounts.find((a) => a.accountId === "acct-1")!;
    expect(acct.status).toBe("contraction");
    expect(acct.startingArr).toBe(1500);
    expect(acct.currentArr).toBe(1000);
    expect(acct.arrDelta).toBe(-500);
    expect(acct.healthScore).toBeLessThan(60);
    expect(acct.healthScore).toBeGreaterThanOrEqual(10);
  });

  it("classifies churned accounts with a health score of 0", async () => {
    mockUnsafe.mockResolvedValueOnce([lapsedRow("acct-1", 1000, "Gone Co")]);
    mockUnsafe.mockResolvedValueOnce([]); // no open renewal deal

    const result = await computeAccountHealth("org-1", 12);

    const acct = result.accounts.find((a) => a.accountId === "acct-1")!;
    expect(acct.status).toBe("churned");
    expect(acct.healthScore).toBe(0);
    expect(acct.hasOpenRenewalDeal).toBe(false);
  });

  it("classifies lapsed accounts with an open renewal deal as pending_renewal", async () => {
    mockUnsafe.mockResolvedValueOnce([lapsedRow("acct-1", 1000, "Renewing Co")]);
    mockUnsafe.mockResolvedValueOnce([{ account_id: "acct-1" }]); // open deal exists

    const result = await computeAccountHealth("org-1", 12);

    const acct = result.accounts.find((a) => a.accountId === "acct-1")!;
    expect(acct.status).toBe("pending_renewal");
    expect(acct.healthScore).toBe(50);
    expect(acct.hasOpenRenewalDeal).toBe(true);
  });

  it("sorts accounts by health score ascending so at-risk accounts surface first", async () => {
    mockUnsafe.mockResolvedValueOnce([
      activeRow("acct-healthy", 1000, "Healthy Co"),
      newRow("acct-healthy", 1000, "Healthy Co"), // expansion → high score
      lapsedRow("acct-churned", 500, "Churned Co"), // churn → score 0
    ]);
    mockUnsafe.mockResolvedValueOnce([]); // no open deals for acct-churned

    const result = await computeAccountHealth("org-1", 12);

    expect(result.accounts[0].accountId).toBe("acct-churned");
    expect(result.accounts[result.accounts.length - 1].accountId).toBe(
      "acct-healthy"
    );
    expect(
      result.accounts.every(
        (a, i) => i === 0 || a.healthScore >= result.accounts[i - 1].healthScore
      )
    ).toBe(true);
  });
});

describe("computeNRR filters", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(FROZEN_NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("threads pipeline and owner filters into the cohort SQL WHERE clause", async () => {
    // An empty cohort short-circuits computeNRR before the trend query runs.
    mockUnsafe.mockResolvedValueOnce([]); // cohort query

    await computeNRR("org-1", 12, { pipeline: "pipeline-123", owner: "owner-456" });

    expect(mockUnsafe).toHaveBeenCalledTimes(1);

    const [cohortSql, cohortParams] = mockUnsafe.mock.calls[0];
    expect(cohortSql).toContain("d.properties->>'pipeline' = $2");
    expect(cohortSql).toContain("d.properties->>'hubspot_owner_id' = $3");
    expect(cohortParams).toEqual(["org-1", "pipeline-123", "owner-456"]);
  });

  it("threads pipeline and owner filters into the trend SQL WHERE clause when cohort has data", async () => {
    mockUnsafe.mockResolvedValueOnce([activeRow("acct-1", 1000)]); // cohort query
    mockUnsafe.mockResolvedValueOnce([]); // trend query (no lapsed accounts, so no open-deals query)

    await computeNRR("org-1", 12, { pipeline: "pipeline-123", owner: "owner-456" });

    expect(mockUnsafe).toHaveBeenCalledTimes(2);

    const [trendSql, trendParams] = mockUnsafe.mock.calls[1];
    expect(trendSql).toContain("d.properties->>'pipeline' = $2");
    expect(trendSql).toContain("d.properties->>'hubspot_owner_id' = $3");
    expect(trendParams).toEqual(["org-1", "pipeline-123", "owner-456"]);
  });

  it("omits filter clauses entirely when no filters are passed", async () => {
    mockUnsafe.mockResolvedValueOnce([]); // cohort query

    await computeNRR("org-1", 12);

    const [cohortSql, cohortParams] = mockUnsafe.mock.calls[0];
    expect(cohortSql).not.toContain("d.properties->>'pipeline'");
    expect(cohortSql).not.toContain("d.properties->>'hubspot_owner_id'");
    expect(cohortParams).toEqual(["org-1"]);
  });
});
