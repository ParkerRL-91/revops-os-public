import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUnsafe = vi.fn();
vi.mock("@/lib/db", () => ({
  client: { unsafe: mockUnsafe },
}));

const {
  getRecentQuarters,
  getRecentPeriods,
  quarterToDateRange,
  computeRepAttainment,
  deriveRampMonth,
  lookupRampScheduleStep,
  effectiveQuotaWithRamp,
  prorateQuota,
  aggregateRollups,
  classifyAttainment,
} = await import("./attainment");
const { DEFAULT_QUOTA_CONFIG } = await import("@/lib/config/registry");
const { DEFAULT_ORG_SETTINGS } = await import("@/lib/fiscal");

beforeEach(() => {
  mockUnsafe.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-15T00:00:00Z")); // Q2-2026 → periods: Q3-2025..Q2-2026
});

describe("getRecentQuarters", () => {
  it("returns 4 quarters ending with the current quarter", () => {
    // April 5, 2026 → Q2-2026
    const result = getRecentQuarters(4, new Date("2026-04-05"));
    expect(result).toEqual(["Q3-2025", "Q4-2025", "Q1-2026", "Q2-2026"]);
  });

  it("handles January (Q1) correctly", () => {
    const result = getRecentQuarters(4, new Date("2026-01-15"));
    expect(result).toEqual(["Q2-2025", "Q3-2025", "Q4-2025", "Q1-2026"]);
  });

  it("handles December (Q4) correctly", () => {
    const result = getRecentQuarters(4, new Date("2025-12-31"));
    expect(result).toEqual(["Q1-2025", "Q2-2025", "Q3-2025", "Q4-2025"]);
  });

  it("returns fewer quarters when count < 4", () => {
    // July 15 is solidly in Q3
    const result = getRecentQuarters(2, new Date(2026, 6, 15));
    expect(result).toEqual(["Q2-2026", "Q3-2026"]);
  });

  it("wraps around year boundary correctly", () => {
    const result = getRecentQuarters(6, new Date("2026-03-15"));
    expect(result).toEqual([
      "Q4-2024",
      "Q1-2025",
      "Q2-2025",
      "Q3-2025",
      "Q4-2025",
      "Q1-2026",
    ]);
  });
});

describe("quarterToDateRange", () => {
  it("returns correct range for Q1", () => {
    const range = quarterToDateRange("Q1-2026");
    expect(range.start).toBe("2026-01-01");
    expect(range.end).toBe("2026-03-31");
  });

  it("returns correct range for Q2", () => {
    const range = quarterToDateRange("Q2-2026");
    expect(range.start).toBe("2026-04-01");
    expect(range.end).toBe("2026-06-30");
  });

  it("returns correct range for Q3", () => {
    const range = quarterToDateRange("Q3-2025");
    expect(range.start).toBe("2025-07-01");
    expect(range.end).toBe("2025-09-30");
  });

  it("returns correct range for Q4", () => {
    const range = quarterToDateRange("Q4-2025");
    expect(range.start).toBe("2025-10-01");
    expect(range.end).toBe("2025-12-31");
  });

  it("throws for invalid format", () => {
    expect(() => quarterToDateRange("2026-Q2")).toThrow("Invalid quarter format");
    expect(() => quarterToDateRange("Q5-2026")).not.toThrow(); // technically allows Q5 — the DB just won't match
  });
});

describe("computeRepAttainment", () => {
  // With system time frozen at 2026-06-15 (Q2-2026), periods are:
  // ["Q3-2025", "Q4-2025", "Q1-2026", "Q2-2026"], currentPeriod = "Q2-2026"

  it("computes attainment as actual / effectiveQuota for a non-ramp rep", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", quarter: "Q2-2026", total_amount: "50000" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      {
        owner_id: "rep-1",
        period: "Q2-2026",
        total_quota: "100000",
        ramp_months: null,
        ramp_current_month: null,
      },
    ]);

    const result = await computeRepAttainment("org-1");

    expect(result.reps).toHaveLength(1);
    const rep = result.reps[0];
    const q2 = rep.quarters.find((q) => q.period === "Q2-2026")!;
    expect(q2.quota).toBe(100000);
    expect(q2.effectiveQuota).toBe(100000);
    expect(q2.actual).toBe(50000);
    expect(q2.attainment).toBeCloseTo(0.5);
    expect(q2.isRamp).toBe(false);
    expect(rep.isCurrentlyRamping).toBe(false);
  });

  it("ramp-adjusts quota using rampCurrentMonth / rampMonths and flags isRamp", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", quarter: "Q2-2026", total_amount: "30000" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      {
        owner_id: "rep-1",
        period: "Q2-2026",
        total_quota: "90000",
        ramp_months: "3",
        ramp_current_month: "1",
      },
    ]);

    const result = await computeRepAttainment("org-1");

    const rep = result.reps[0];
    const q2 = rep.quarters.find((q) => q.period === "Q2-2026")!;
    // effectiveQuota = 90000 * (1/3) = 30000
    expect(q2.effectiveQuota).toBe(30000);
    expect(q2.isRamp).toBe(true);
    expect(q2.attainment).toBeCloseTo(1.0);
    expect(rep.isCurrentlyRamping).toBe(true);
  });

  it("treats a quarter with zero effective quota as having zero attainment and excludes it from the rolling average", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", quarter: "Q1-2026", total_amount: "10000" },
      { owner_id: "rep-1", quarter: "Q2-2026", total_amount: "40000" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      // Q1-2026 has no quota row at all → effectiveQuota 0, attainment 0, excluded from avg
      {
        owner_id: "rep-1",
        period: "Q2-2026",
        total_quota: "40000",
        ramp_months: null,
        ramp_current_month: null,
      },
    ]);

    const result = await computeRepAttainment("org-1");
    const rep = result.reps[0];

    const q1 = rep.quarters.find((q) => q.period === "Q1-2026")!;
    expect(q1.effectiveQuota).toBe(0);
    expect(q1.attainment).toBe(0);

    // Only Q2-2026 (effectiveQuota 40000, attainment 1.0) counts toward avgAttainment
    expect(rep.avgAttainment).toBeCloseTo(1.0);
  });

  it("computes calibratedExpected as current-period effective quota times rolling average attainment", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", quarter: "Q1-2026", total_amount: "80000" },
      { owner_id: "rep-1", quarter: "Q2-2026", total_amount: "0" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", period: "Q1-2026", total_quota: "100000", ramp_months: null, ramp_current_month: null },
      { owner_id: "rep-1", period: "Q2-2026", total_quota: "100000", ramp_months: null, ramp_current_month: null },
    ]);

    const result = await computeRepAttainment("org-1");
    const rep = result.reps[0];

    // avgAttainment across quarters with quota > 0: Q1 (0.8) + Q2 (0) over 2 quarters = 0.4
    expect(rep.avgAttainment).toBeCloseTo(0.4);
    // calibratedExpected = currentEffectiveQuota (100000) * avgAttainment (0.4) = 40000
    expect(rep.calibratedExpected).toBe(40000);
  });

  it("returns null calibratedExpected when the rep has no quota for the current period", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", quarter: "Q1-2026", total_amount: "50000" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", period: "Q1-2026", total_quota: "50000", ramp_months: null, ramp_current_month: null },
      // no Q2-2026 (current period) quota row
    ]);

    const result = await computeRepAttainment("org-1");
    const rep = result.reps[0];
    expect(rep.calibratedExpected).toBeNull();
  });

  it("computes team average attainment across non-ramp reps only, excluding ramp reps and zero-attainment reps", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-full", quarter: "Q2-2026", total_amount: "120000" }, // 120%
      { owner_id: "rep-ramp", quarter: "Q2-2026", total_amount: "10000" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-full", period: "Q2-2026", total_quota: "100000", ramp_months: null, ramp_current_month: null },
      { owner_id: "rep-ramp", period: "Q2-2026", total_quota: "60000", ramp_months: "3", ramp_current_month: "1" },
    ]);

    const result = await computeRepAttainment("org-1");

    const fullRep = result.reps.find((r) => r.ownerId === "rep-full")!;
    const rampRep = result.reps.find((r) => r.ownerId === "rep-ramp")!;
    expect(fullRep.isCurrentlyRamping).toBe(false);
    expect(rampRep.isCurrentlyRamping).toBe(true);

    // Team average should reflect only rep-full (1.2), not the ramping rep
    expect(result.teamAvgAttainment).toBeCloseTo(1.2);
  });

  it("sorts fully-ramped reps before ramping reps, and by descending avgAttainment within each group", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-low", quarter: "Q2-2026", total_amount: "50000" }, // 50%
      { owner_id: "rep-high", quarter: "Q2-2026", total_amount: "150000" }, // 150%
      { owner_id: "rep-ramp", quarter: "Q2-2026", total_amount: "10000" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-low", period: "Q2-2026", total_quota: "100000", ramp_months: null, ramp_current_month: null },
      { owner_id: "rep-high", period: "Q2-2026", total_quota: "100000", ramp_months: null, ramp_current_month: null },
      { owner_id: "rep-ramp", period: "Q2-2026", total_quota: "60000", ramp_months: "3", ramp_current_month: "1" },
    ]);

    const result = await computeRepAttainment("org-1");

    expect(result.reps.map((r) => r.ownerId)).toEqual(["rep-high", "rep-low", "rep-ramp"]);
  });

  it("includes reps that have a quota but no closed-won deals in the period", async () => {
    mockUnsafe.mockResolvedValueOnce([]); // no deal rows at all
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", period: "Q2-2026", total_quota: "100000", ramp_months: null, ramp_current_month: null },
    ]);

    const result = await computeRepAttainment("org-1");

    expect(result.reps).toHaveLength(1);
    const rep = result.reps[0];
    const q2 = rep.quarters.find((q) => q.period === "Q2-2026")!;
    expect(q2.actual).toBe(0);
    expect(q2.attainment).toBe(0);
  });

  // ─── Backward-compat guard ────────────────
  // Calling with no orgSettings/quotaConfig arguments — every pre-existing
  // caller — must issue the exact same closed-won SQL, over the exact same
  // 4-quarter window, as before this change.

  it("with no config args, queries hubspot_owner_id credited closed-won deals over the default 4-quarter window", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", quarter: "Q2-2026", total_amount: "50000" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", period: "Q2-2026", total_quota: "100000", ramp_months: null, ramp_current_month: null },
    ]);

    const result = await computeRepAttainment("org-1");

    expect(result.periods).toEqual(["Q3-2025", "Q4-2025", "Q1-2026", "Q2-2026"]);
    const [dealSql, dealParams] = mockUnsafe.mock.calls[0];
    expect(dealSql).toContain(`properties->>'hubspot_owner_id'`);
    expect(dealSql).not.toContain("rev_rec_schedules");
    expect(dealParams).toEqual(["org-1", "2025-07-01", "2026-06-30"]);
  });

  it("explicit DEFAULT_ORG_SETTINGS/DEFAULT_QUOTA_CONFIG produces byte-identical output to omitting both", async () => {
    const dealRows = [{ owner_id: "rep-1", quarter: "Q2-2026", total_amount: "50000" }];
    const quotaRows = [
      { owner_id: "rep-1", period: "Q2-2026", total_quota: "100000", ramp_months: null, ramp_current_month: null },
    ];

    mockUnsafe.mockResolvedValueOnce(dealRows).mockResolvedValueOnce(quotaRows);
    const withDefaultsOmitted = await computeRepAttainment("org-1");

    mockUnsafe.mockReset();
    mockUnsafe.mockResolvedValueOnce(dealRows).mockResolvedValueOnce(quotaRows);
    const withDefaultsExplicit = await computeRepAttainment("org-1", DEFAULT_ORG_SETTINGS, DEFAULT_QUOTA_CONFIG);

    expect(withDefaultsExplicit).toEqual(withDefaultsOmitted);
  });

  // ─── Config-driven behavior ────────────────

  it("recognized_revenue basis queries rev_rec_schedules recognized allocations instead of closed-won deals", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", period_key: "2026-06", total_amount: "20000" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", period: "Q2-2026", total_quota: "100000", ramp_months: null, ramp_current_month: null },
    ]);

    const result = await computeRepAttainment("org-1", DEFAULT_ORG_SETTINGS, {
      ...DEFAULT_QUOTA_CONFIG,
      attainmentBasis: "recognized_revenue",
    });

    const [dealSql] = mockUnsafe.mock.calls[0];
    expect(dealSql).toContain("rev_rec_schedules");
    expect(dealSql).toContain("(alloc->>'recognized')::boolean = true");

    const rep = result.reps.find((r) => r.ownerId === "rep-1")!;
    const q2 = rep.quarters.find((q) => q.period === "Q2-2026")!;
    expect(q2.actual).toBe(20000);
  });

  it("uses a custom creditingProperty instead of hubspot_owner_id for the closed_won basis", async () => {
    mockUnsafe.mockResolvedValueOnce([]);
    mockUnsafe.mockResolvedValueOnce([]);

    await computeRepAttainment("org-1", DEFAULT_ORG_SETTINGS, {
      ...DEFAULT_QUOTA_CONFIG,
      creditingProperty: "deal_owner_override",
    });

    const [dealSql] = mockUnsafe.mock.calls[0];
    expect(dealSql).toContain(`properties->>'deal_owner_override'`);
    expect(dealSql).not.toContain(`properties->>'hubspot_owner_id'`);
  });

  it("sanitizes a malicious creditingProperty before interpolation (defense in depth)", async () => {
    mockUnsafe.mockResolvedValueOnce([]);
    mockUnsafe.mockResolvedValueOnce([]);

    await computeRepAttainment("org-1", DEFAULT_ORG_SETTINGS, {
      ...DEFAULT_QUOTA_CONFIG,
      creditingProperty: "owner'; DROP TABLE quotas; --",
    });

    const [dealSql] = mockUnsafe.mock.calls[0];
    expect(dealSql).not.toContain("DROP TABLE");
    expect(dealSql).not.toContain(";--");
  });

  it("filters by pipelineScope for the closed_won basis when non-empty", async () => {
    mockUnsafe.mockResolvedValueOnce([]);
    mockUnsafe.mockResolvedValueOnce([]);

    await computeRepAttainment("org-1", DEFAULT_ORG_SETTINGS, {
      ...DEFAULT_QUOTA_CONFIG,
      pipelineScope: ["12345"],
    });

    const [dealSql, dealParams] = mockUnsafe.mock.calls[0];
    expect(dealSql).toContain(`properties->>'pipeline' = ANY($4)`);
    expect(dealParams).toEqual(["org-1", "2025-07-01", "2026-06-30", ["12345"]]);
  });

  it("includes ramp reps in the team average when rampExcludedFromTeamAverage is false", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-full", quarter: "Q2-2026", total_amount: "100000" }, // 100%
      { owner_id: "rep-ramp", quarter: "Q2-2026", total_amount: "30000" }, // 100% of effective
    ]);
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-full", period: "Q2-2026", total_quota: "100000", ramp_months: null, ramp_current_month: null },
      { owner_id: "rep-ramp", period: "Q2-2026", total_quota: "90000", ramp_months: "3", ramp_current_month: "1" },
    ]);

    const result = await computeRepAttainment("org-1", DEFAULT_ORG_SETTINGS, {
      ...DEFAULT_QUOTA_CONFIG,
      rampExcludedFromTeamAverage: false,
    });

    // Both reps at 100% attainment — team average includes the ramp rep now.
    expect(result.teamAvgAttainment).toBeCloseTo(1.0);
  });
});

describe("getRecentPeriods", () => {
  it("delegates to getRecentQuarters for the quarterly cadence", () => {
    const viaHelper = getRecentPeriods("quarterly", 4, new Date("2026-04-05"));
    const viaLegacy = getRecentQuarters(4, new Date("2026-04-05"));
    expect(viaHelper).toEqual(viaLegacy);
  });

  it("generates monthly period labels ending with the current month", () => {
    const result = getRecentPeriods("monthly", 3, new Date(2026, 5, 15)); // June 2026
    expect(result).toEqual(["Apr-2026", "May-2026", "Jun-2026"]);
  });

  it("generates yearly period labels ending with the current year", () => {
    const result = getRecentPeriods("yearly", 3, new Date(2026, 5, 15));
    expect(result).toEqual(["2024", "2025", "2026"]);
  });

  it("wraps monthly periods across a year boundary", () => {
    const result = getRecentPeriods("monthly", 4, new Date(2026, 0, 15)); // January 2026
    expect(result).toEqual(["Oct-2025", "Nov-2025", "Dec-2025", "Jan-2026"]);
  });
});

// ─── ramp schedules, roll-ups, proration, tiers ────

describe("deriveRampMonth", () => {
  it("returns null when repStartDate is missing", () => {
    expect(deriveRampMonth(null, "2026-06-30")).toBeNull();
  });

  it("derives ramp month 1 for the start month itself", () => {
    expect(deriveRampMonth("2026-04-15", "2026-04-30")).toBe(1);
  });

  it("derives ramp month across month boundaries", () => {
    expect(deriveRampMonth("2026-04-15", "2026-06-30")).toBe(3);
  });

  it("returns null for a reference date before the start date", () => {
    expect(deriveRampMonth("2026-06-01", "2026-01-01")).toBeNull();
  });
});

describe("lookupRampScheduleStep", () => {
  const schedule = [
    { month: 1, percentOfQuota: 25 },
    { month: 2, percentOfQuota: 60 },
    { month: 3, percentOfQuota: 100 },
  ];

  it("returns 0 before the first step", () => {
    expect(lookupRampScheduleStep(schedule, 0)).toBe(0);
  });

  it("holds a step's value until the next step", () => {
    expect(lookupRampScheduleStep(schedule, 1)).toBe(25);
    expect(lookupRampScheduleStep(schedule, 2)).toBe(60);
  });

  it("returns 100 once past the final step's month", () => {
    expect(lookupRampScheduleStep(schedule, 3)).toBe(100);
    expect(lookupRampScheduleStep(schedule, 12)).toBe(100);
  });

  it("returns 100 for an empty schedule (opt-in only)", () => {
    expect(lookupRampScheduleStep([], 1)).toBe(100);
  });

  it("sorts unordered steps before lookup", () => {
    const unordered = [
      { month: 3, percentOfQuota: 100 },
      { month: 1, percentOfQuota: 25 },
      { month: 2, percentOfQuota: 60 },
    ];
    expect(lookupRampScheduleStep(unordered, 2)).toBe(60);
  });
});

describe("effectiveQuotaWithRamp (backward-compat guard)", () => {
  it("uses the linear formula when no schedule/repStartDate is present — today's only behavior", () => {
    const result = effectiveQuotaWithRamp(
      90000,
      { rampMonths: 3, rampCurrentMonth: 1 },
      { rampSchedule: null, repStartDate: null, referenceDate: "2026-06-30" }
    );
    expect(result.effectiveQuota).toBeCloseTo(30000);
    expect(result.isRamp).toBe(true);
  });

  it("falls through to linear when rampSchedule is present but repStartDate is missing", () => {
    const result = effectiveQuotaWithRamp(
      90000,
      { rampMonths: 3, rampCurrentMonth: 1 },
      {
        rampSchedule: [{ month: 1, percentOfQuota: 25 }],
        repStartDate: null,
        referenceDate: "2026-06-30",
      }
    );
    expect(result.effectiveQuota).toBeCloseTo(30000); // linear branch, not the schedule
  });

  it("falls through to linear when rampSchedule is an empty array", () => {
    const result = effectiveQuotaWithRamp(
      100000,
      { rampMonths: null, rampCurrentMonth: null },
      { rampSchedule: [], repStartDate: "2026-01-01", referenceDate: "2026-06-30" }
    );
    expect(result.effectiveQuota).toBe(100000);
    expect(result.isRamp).toBe(false);
  });

  it("no ramp inputs at all resolves to full quota, isRamp false", () => {
    const result = effectiveQuotaWithRamp(
      100000,
      { rampMonths: null, rampCurrentMonth: null },
      { rampSchedule: null, repStartDate: null, referenceDate: "2026-06-30" }
    );
    expect(result.effectiveQuota).toBe(100000);
    expect(result.isRamp).toBe(false);
  });

  it("uses the declarative step schedule when both rampSchedule and repStartDate are present", () => {
    const result = effectiveQuotaWithRamp(
      100000,
      { rampMonths: null, rampCurrentMonth: null },
      {
        rampSchedule: [
          { month: 1, percentOfQuota: 25 },
          { month: 2, percentOfQuota: 60 },
          { month: 3, percentOfQuota: 100 },
        ],
        repStartDate: "2026-05-15", // ramp month 2 by 2026-06-30
        referenceDate: "2026-06-30",
      }
    );
    expect(result.effectiveQuota).toBe(60000);
    expect(result.isRamp).toBe(true);
  });
});

describe("prorateQuota (backward-compat guard)", () => {
  const period = { start: "2026-04-01", end: "2026-06-30" };

  it("never scales under policy 'none', even with effectivity dates set", () => {
    const result = prorateQuota(
      100000,
      "none",
      { effectiveFrom: "2026-05-01", effectiveTo: "2026-06-30" },
      period
    );
    expect(result).toBe(100000);
  });

  it("does not scale under 'calendar_days' when no effectivity dates are set", () => {
    const result = prorateQuota(100000, "calendar_days", { effectiveFrom: null, effectiveTo: null }, period);
    expect(result).toBe(100000);
  });

  it("scales by active-days fraction under 'calendar_days' with effectivity dates", () => {
    // Q2-2026 is 91 days (Apr 1 - Jun 30). Active from May 1 - Jun 30 = 61 days.
    const result = prorateQuota(
      91000,
      "calendar_days",
      { effectiveFrom: "2026-05-01", effectiveTo: null },
      period
    );
    expect(result).toBeCloseTo((91000 * 61) / 91, 0);
  });

  it("clamps effectivity dates to the period boundaries", () => {
    const result = prorateQuota(
      100000,
      "calendar_days",
      { effectiveFrom: "2020-01-01", effectiveTo: "2099-01-01" },
      period
    );
    expect(result).toBe(100000); // clamped to the full period, no scaling
  });
});

describe("aggregateRollups (backward-compat guard)", () => {
  const reps = [
    { ownerId: "rep-1", quota: 100000, actual: 90000 },
    { ownerId: "rep-2", quota: 50000, actual: 60000 },
    { ownerId: "rep-3", quota: 30000, actual: 0 },
  ];

  it("returns [] when no rollups are configured — today's two-level rep/team behavior only", () => {
    expect(aggregateRollups(reps, [])).toEqual([]);
  });

  it("aggregates quota and actual across a group's member reps", () => {
    const result = aggregateRollups(reps, [
      { id: "grp-1", name: "West", memberOwnerIds: ["rep-1", "rep-2"] },
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].quota).toBe(150000);
    expect(result[0].actual).toBe(150000);
    expect(result[0].attainment).toBeCloseTo(1.0);
  });

  it("returns zero attainment for a group with zero aggregate quota", () => {
    const result = aggregateRollups(reps, [{ id: "grp-empty", name: "Empty", memberOwnerIds: [] }]);
    expect(result[0].attainment).toBe(0);
  });
});

describe("classifyAttainment (presentation-only, no engine impact)", () => {
  const tiers = [
    { id: "at-risk", label: "At Risk", minAttainment: 0, color: "red" },
    { id: "on-track", label: "On Track", minAttainment: 0.7, color: "amber" },
    { id: "exceeding", label: "Exceeding", minAttainment: 1.0, color: "green" },
  ];

  it("returns null when no tiers are configured — UI keeps its pre-existing styling", () => {
    expect(classifyAttainment(0.5, [])).toBeNull();
  });

  it("classifies into the highest matching tier", () => {
    expect(classifyAttainment(0.5, tiers)?.id).toBe("at-risk");
    expect(classifyAttainment(0.85, tiers)?.id).toBe("on-track");
    expect(classifyAttainment(1.2, tiers)?.id).toBe("exceeding");
  });
});

describe("computeRepAttainment with rampSchedule/repStartDate/rollups/prorationPolicy (config round-trip + backward-compat)", () => {
  it("with no rampSchedule/repStartDate/effectivity columns on the row, resolves identically to the previous shape", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", quarter: "Q2-2026", total_amount: "50000" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      {
        owner_id: "rep-1",
        period: "Q2-2026",
        total_quota: "100000",
        ramp_months: null,
        ramp_current_month: null,
        // ramp_schedule/rep_start_date/effective_from/effective_to omitted,
        // matching a mock response written before these columns existed.
      },
    ]);

    const result = await computeRepAttainment("org-1");
    const rep = result.reps[0];
    const q2 = rep.quarters.find((q) => q.period === "Q2-2026")!;
    expect(q2.effectiveQuota).toBe(100000);
    expect(q2.attainment).toBeCloseTo(0.5);
    expect(result.rollups).toEqual([]);
  });

  it("a step ramp schedule with repStartDate computes effective quota by derived month instead of the linear counter", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", quarter: "Q2-2026", total_amount: "30000" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      {
        owner_id: "rep-1",
        period: "Q2-2026",
        total_quota: "100000",
        ramp_months: null,
        ramp_current_month: null,
        ramp_schedule: [
          { month: 1, percentOfQuota: 25 },
          { month: 2, percentOfQuota: 60 },
          { month: 3, percentOfQuota: 100 },
        ],
        rep_start_date: "2026-05-01", // ramp month 2 by end of Q2-2026 (2026-06-30)
      },
    ]);

    const result = await computeRepAttainment("org-1");
    const rep = result.reps[0];
    const q2 = rep.quarters.find((q) => q.period === "Q2-2026")!;
    expect(q2.effectiveQuota).toBe(60000);
    expect(q2.isRamp).toBe(true);
  });

  it("a configured roll-up group aggregates its members' current-period totals", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", quarter: "Q2-2026", total_amount: "100000" },
      { owner_id: "rep-2", quarter: "Q2-2026", total_amount: "50000" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", period: "Q2-2026", total_quota: "100000", ramp_months: null, ramp_current_month: null },
      { owner_id: "rep-2", period: "Q2-2026", total_quota: "50000", ramp_months: null, ramp_current_month: null },
    ]);

    const result = await computeRepAttainment("org-1", DEFAULT_ORG_SETTINGS, {
      ...DEFAULT_QUOTA_CONFIG,
      rollups: [{ id: "grp-west", name: "West", memberOwnerIds: ["rep-1", "rep-2"] }],
    });

    expect(result.rollups).toHaveLength(1);
    expect(result.rollups[0].quota).toBe(150000);
    expect(result.rollups[0].actual).toBe(150000);
    expect(result.rollups[0].attainment).toBeCloseTo(1.0);
  });

  it("proration scales quota by active-days fraction only when effectivity dates are set and policy is calendar_days", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", quarter: "Q2-2026", total_amount: "45500" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      {
        owner_id: "rep-1",
        period: "Q2-2026",
        total_quota: "91000",
        ramp_months: null,
        ramp_current_month: null,
        effective_from: "2026-05-01", // 61 of 91 days in Q2-2026
        effective_to: null,
      },
    ]);

    const result = await computeRepAttainment("org-1", DEFAULT_ORG_SETTINGS, {
      ...DEFAULT_QUOTA_CONFIG,
      prorationPolicy: "calendar_days",
    });

    const rep = result.reps[0];
    const q2 = rep.quarters.find((q) => q.period === "Q2-2026")!;
    expect(q2.effectiveQuota).toBeCloseTo((91000 * 61) / 91, -1);
    // attainment should be higher than actual/totalQuota since effectiveQuota shrank
    expect(q2.attainment).toBeGreaterThan(45500 / 91000);
  });

  it("default prorationPolicy 'none' reproduces current numbers even when effectivity dates happen to be set", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { owner_id: "rep-1", quarter: "Q2-2026", total_amount: "45500" },
    ]);
    mockUnsafe.mockResolvedValueOnce([
      {
        owner_id: "rep-1",
        period: "Q2-2026",
        total_quota: "91000",
        ramp_months: null,
        ramp_current_month: null,
        effective_from: "2026-05-01",
        effective_to: null,
      },
    ]);

    const result = await computeRepAttainment("org-1"); // DEFAULT_QUOTA_CONFIG: prorationPolicy "none"
    const rep = result.reps[0];
    const q2 = rep.quarters.find((q) => q.period === "Q2-2026")!;
    expect(q2.effectiveQuota).toBe(91000);
    expect(q2.attainment).toBeCloseTo(0.5, 1);
  });
});
