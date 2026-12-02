import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the database client
vi.mock("@/lib/db", () => ({
  client: {
    unsafe: vi.fn(),
  },
}));

import { computeCohortRetention } from "./cohort-retention";
import { client } from "@/lib/db";

const mockUnsafe = client.unsafe as ReturnType<typeof vi.fn>;

describe("computeCohortRetention", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns empty cohorts when no deals exist", async () => {
    mockUnsafe.mockResolvedValueOnce([]);

    const result = await computeCohortRetention("org-1", "revenue");

    expect(result.type).toBe("revenue");
    expect(result.cohorts).toEqual([]);
  });

  it("computes revenue retention for a single cohort", async () => {
    // Two accounts in Q1 2024 cohort
    // Account A: $10,000 deal in Q1, another $5,000 deal in Q2 (expansion)
    // Account B: $8,000 deal in Q1, no further deals
    mockUnsafe.mockResolvedValueOnce([
      {
        account_id: "acc-1",
        account_name: "Acme Corp",
        deal_amount: "10000",
        close_date: "2024-02-15",
        deal_name: "Acme Initial",
      },
      {
        account_id: "acc-1",
        account_name: "Acme Corp",
        deal_amount: "5000",
        close_date: "2024-05-10",
        deal_name: "Acme Expansion",
      },
      {
        account_id: "acc-2",
        account_name: "Beta Inc",
        deal_amount: "8000",
        close_date: "2024-03-01",
        deal_name: "Beta Initial",
      },
    ]);

    const result = await computeCohortRetention("org-1", "revenue");

    expect(result.type).toBe("revenue");
    expect(result.cohorts.length).toBeGreaterThanOrEqual(1);

    const q1Cohort = result.cohorts.find((c) => c.cohortLabel === "Q1 2024");
    expect(q1Cohort).toBeDefined();
    expect(q1Cohort!.startingAccounts).toBe(2);
    expect(q1Cohort!.startingArr).toBe(18000); // 10000 + 8000
    expect(q1Cohort!.periods.length).toBeGreaterThan(0);

    // M0 period (end of cohort quarter): both accounts active with starting ARR
    const m0 = q1Cohort!.periods.find((p) => p.month === 0);
    expect(m0).toBeDefined();
    expect(m0!.accounts).toBe(2);
    expect(m0!.retention).toBe(1.0); // 18000/18000 = 100%
  });

  it("computes logo retention correctly", async () => {
    mockUnsafe.mockResolvedValueOnce([
      {
        account_id: "acc-1",
        account_name: "Acme Corp",
        deal_amount: "10000",
        close_date: "2024-01-15",
        deal_name: "Acme Deal",
      },
      {
        account_id: "acc-2",
        account_name: "Beta Inc",
        deal_amount: "5000",
        close_date: "2024-02-01",
        deal_name: "Beta Deal",
      },
    ]);

    const result = await computeCohortRetention("org-1", "logo");

    expect(result.type).toBe("logo");
    expect(result.cohorts.length).toBeGreaterThanOrEqual(1);

    const q1 = result.cohorts.find((c) => c.cohortLabel === "Q1 2024");
    expect(q1).toBeDefined();
    expect(q1!.startingAccounts).toBe(2);

    // M0 for logo: 2/2 accounts active = 100%
    const m0 = q1!.periods.find((p) => p.month === 0);
    expect(m0).toBeDefined();
    expect(m0!.retention).toBe(1.0);
    expect(m0!.accounts).toBe(2);
  });

  it("assigns accounts to correct quarter cohorts", async () => {
    mockUnsafe.mockResolvedValueOnce([
      {
        account_id: "acc-1",
        account_name: "Q1 Account",
        deal_amount: "5000",
        close_date: "2024-02-15",
        deal_name: "Q1 Deal",
      },
      {
        account_id: "acc-2",
        account_name: "Q3 Account",
        deal_amount: "7000",
        close_date: "2024-08-20",
        deal_name: "Q3 Deal",
      },
    ]);

    const result = await computeCohortRetention("org-1", "revenue");

    const labels = result.cohorts.map((c) => c.cohortLabel);
    expect(labels).toContain("Q1 2024");
    expect(labels).toContain("Q3 2024");
  });

  it("provides account details in drill-down data", async () => {
    mockUnsafe.mockResolvedValueOnce([
      {
        account_id: "acc-1",
        account_name: "Acme Corp",
        deal_amount: "10000",
        close_date: "2024-01-15",
        deal_name: "Acme Deal",
      },
    ]);

    const result = await computeCohortRetention("org-1", "revenue");

    const cohort = result.cohorts[0];
    expect(cohort).toBeDefined();

    const period = cohort.periods[0];
    expect(period.accountDetails.length).toBe(1);
    expect(period.accountDetails[0].accountId).toBe("acc-1");
    expect(period.accountDetails[0].accountName).toBe("Acme Corp");
    expect(period.accountDetails[0].startingArr).toBe(10000);
  });

  it("joins crm_objects for company name resolution using the plural 'companies' object_type", async () => {
    // Regression guard for a typo where the join used the singular 'company',
    // which never matches any row (company rows are stored as object_type
    // 'companies') and silently fell back to the deal name for every account.
    mockUnsafe.mockResolvedValueOnce([]);

    await computeCohortRetention("org-1", "revenue");

    expect(mockUnsafe).toHaveBeenCalledTimes(1);
    const [sql] = mockUnsafe.mock.calls[0];
    expect(sql).toContain("c.object_type = 'companies'");
    expect(sql).not.toContain("c.object_type = 'company'");
  });

  it("marks an account as churned once its only deal's term lapses with no renewal", async () => {
    // Account's only deal: $50,000, 1-year term, closed Q1 2024 (2024-02-15).
    // Term end = 2024-02-15 + 12 months = 2025-02-15.
    // At the M12 checkpoint (cutoff = end of Feb 2025), the contract has lapsed
    // with no renewal, so currentArr should be 0 and status should be 'churned'.
    mockUnsafe.mockResolvedValueOnce([
      {
        account_id: "acc-1",
        account_name: "Lapsed Co",
        deal_amount: "50000",
        close_date: "2024-02-15",
        deal_name: "Lapsed Deal",
        term_months: "12",
      },
    ]);

    const result = await computeCohortRetention("org-1", "revenue");

    const q1Cohort = result.cohorts.find((c) => c.cohortLabel === "Q1 2024");
    expect(q1Cohort).toBeDefined();

    const m12 = q1Cohort!.periods.find((p) => p.month === 12);
    expect(m12).toBeDefined();

    const detail = m12!.accountDetails.find((d) => d.accountId === "acc-1");
    expect(detail).toBeDefined();
    expect(detail!.currentArr).toBe(0);
    expect(detail!.status).toBe("churned");
  });

  it("annualizes a multi-year deal's TCV by contract term when it has no line items", async () => {
    // A 3-year deal with $36,000 TCV and no associated line items (line_item_arr
    // is null, as the SQL LEFT JOIN aggregate returns for deals with zero
    // associated line_items rows) should report $12,000 ARR (36000 / 3 years),
    // not $36,000 — treating deal TCV as ARR directly overstates multi-year
    // cohort ARR by the deal's term-in-years multiple.
    mockUnsafe.mockResolvedValueOnce([
      {
        account_id: "acc-1",
        account_name: "Triennial Co",
        deal_amount: "36000",
        line_item_arr: null,
        close_date: "2024-01-15",
        deal_name: "Triennial Deal",
        term_months: "36",
      },
    ]);

    const result = await computeCohortRetention("org-1", "revenue");

    const q1Cohort = result.cohorts.find((c) => c.cohortLabel === "Q1 2024");
    expect(q1Cohort).toBeDefined();
    expect(q1Cohort!.startingArr).toBe(12000);

    const m0 = q1Cohort!.periods.find((p) => p.month === 0);
    expect(m0!.accountDetails[0].startingArr).toBe(12000);
  });

  it("prefers summed line-item ACV over deal TCV when line items exist", async () => {
    // Same $36,000 TCV, 3-year deal, but this time it has associated line
    // items summing to $10,000 (already-annual ACV per HubSpot convention).
    // Line-item ACV should win over the deal-TCV/term fallback.
    mockUnsafe.mockResolvedValueOnce([
      {
        account_id: "acc-1",
        account_name: "Itemized Co",
        deal_amount: "36000",
        line_item_arr: "10000",
        close_date: "2024-01-15",
        deal_name: "Itemized Deal",
        term_months: "36",
      },
    ]);

    const result = await computeCohortRetention("org-1", "revenue");

    const q1Cohort = result.cohorts.find((c) => c.cohortLabel === "Q1 2024");
    expect(q1Cohort).toBeDefined();
    expect(q1Cohort!.startingArr).toBe(10000);
  });

  it("threads pipeline and owner filters into the SQL WHERE clause", async () => {
    mockUnsafe.mockResolvedValueOnce([]);

    await computeCohortRetention("org-1", "revenue", {
      pipeline: "pipeline-123",
      owner: "owner-456",
    });

    expect(mockUnsafe).toHaveBeenCalledTimes(1);
    const [sql, params] = mockUnsafe.mock.calls[0];
    expect(sql).toContain("d.properties->>'pipeline' = $2");
    expect(sql).toContain("d.properties->>'hubspot_owner_id' = $3");
    expect(params).toEqual(["org-1", "pipeline-123", "owner-456"]);
  });

  it("omits filter clauses entirely when no filters are passed", async () => {
    mockUnsafe.mockResolvedValueOnce([]);

    await computeCohortRetention("org-1", "revenue");

    const [sql, params] = mockUnsafe.mock.calls[0];
    expect(sql).not.toContain("d.properties->>'pipeline'");
    expect(sql).not.toContain("d.properties->>'hubspot_owner_id'");
    expect(params).toEqual(["org-1"]);
  });
});
