import { describe, it, expect, vi, beforeEach } from "vitest";

const { unsafeMock, findManyChecksMock, updateSetMock, updateMock, insertMock, findFirstOrgMock } = vi.hoisted(() => {
  const updateSetMock = vi.fn((_setValues: Record<string, unknown>) => ({ where: vi.fn() }));
  return {
    unsafeMock: vi.fn(),
    findManyChecksMock: vi.fn(),
    updateSetMock,
    updateMock: vi.fn(() => ({ set: updateSetMock })),
    insertMock: vi.fn(() => ({ values: vi.fn() })),
    findFirstOrgMock: vi.fn(async (): Promise<{ orgConfig: unknown } | null> => null),
  };
});

vi.mock("@/lib/db", () => ({
  client: { unsafe: unsafeMock },
  db: {
    query: {
      organizations: { findFirst: findFirstOrgMock },
      dataQualityChecks: { findMany: findManyChecksMock },
    },
    update: updateMock,
    insert: insertMock,
  },
  schema: {
    organizations: { id: "id" },
    dataQualityChecks: { id: "id", orgId: "orgId", enabled: "enabled", scheduleEnabled: "scheduleEnabled", nextRunAt: "nextRunAt" },
    dataQualityResults: {},
  },
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((field: string, value: unknown) => ({ __op: "eq", field, value })),
  and: vi.fn((...conditions: unknown[]) => ({ __op: "and", conditions })),
  lte: vi.fn((field: string, value: unknown) => ({ __op: "lte", field, value })),
}));

import {
  computeNextRun,
  SCHEDULE_PRESETS,
  runDataQualityChecks,
  executeScheduledChecks,
  type CheckConfig,
  type DataQualitySettings,
} from "./engine";

describe("Data Quality Scheduling", () => {
  describe("computeNextRun", () => {
    it("returns a future date for hourly schedule", () => {
      const now = new Date("2026-04-03T10:30:00Z");
      const next = computeNextRun("0 * * * *", now);
      expect(next).not.toBeNull();
      expect(next!.getTime()).toBeGreaterThan(now.getTime());
      // Should be at :00 of the next hour
      expect(next!.getMinutes()).toBe(0);
    });

    it("returns a future date for daily at 6 AM", () => {
      const now = new Date("2026-04-03T10:00:00Z");
      const next = computeNextRun("0 6 * * *", now);
      expect(next).not.toBeNull();
      expect(next!.getHours()).toBe(6);
      expect(next!.getMinutes()).toBe(0);
    });

    it("returns a future date for weekly Monday", () => {
      const now = new Date("2026-04-03T10:00:00Z"); // Thursday
      const next = computeNextRun("0 6 * * 1", now);
      expect(next).not.toBeNull();
      // Should be next Monday
      expect(next!.getDay()).toBe(1); // Monday
    });

    it("returns null for invalid cron expression", () => {
      const result = computeNextRun("not a cron expression");
      expect(result).toBeNull();
    });

    it("returns null for empty string", () => {
      const result = computeNextRun("");
      expect(result).toBeNull();
    });

    it("handles midnight correctly", () => {
      const now = new Date("2026-04-03T23:59:00Z");
      const next = computeNextRun("0 0 * * *", now);
      expect(next).not.toBeNull();
      expect(next!.getHours()).toBe(0);
      expect(next!.getMinutes()).toBe(0);
    });

    it("produces next run after the reference date, not before", () => {
      const now = new Date("2026-04-03T06:30:00Z");
      const next = computeNextRun("0 6 * * *", now);
      expect(next).not.toBeNull();
      // Next occurrence should be tomorrow at 6 AM since we're past 6 AM today
      expect(next!.getTime()).toBeGreaterThan(now.getTime());
    });
  });

  describe("SCHEDULE_PRESETS", () => {
    it("has at least 4 presets", () => {
      expect(SCHEDULE_PRESETS.length).toBeGreaterThanOrEqual(4);
    });

    it("all presets have valid cron expressions", () => {
      for (const preset of SCHEDULE_PRESETS) {
        const next = computeNextRun(preset.value);
        expect(next).not.toBeNull();
      }
    });

    it("all presets have labels and values", () => {
      for (const preset of SCHEDULE_PRESETS) {
        expect(preset.label).toBeTruthy();
        expect(preset.value).toBeTruthy();
      }
    });
  });
});

// org-configured category weights/severity/enabled must actually change scoring.
describe("runDataQualityChecks — org-configured scoring settings", () => {
  beforeEach(() => {
    unsafeMock.mockReset();
  });

  function makeFilterCheck(id: string, category: string, severity: string) {
    return {
      id,
      name: id,
      description: null,
      category,
      objectType: "deals",
      severity,
      checkConfig: { type: "filter", objectType: "deals", filters: [{ field: "amount", operator: "is_empty" }], match: "all" } as CheckConfig,
      builtIn: false,
    };
  }

  it("a category weight change changes the overall score", async () => {
    // completeness check: 50% score (5 total, fail count varies per call below)
    // consistency check: 100% score (no failures)
    let call = 0;
    unsafeMock.mockImplementation((sql: string) => {
      call++;
      if (/COALESCE\(properties/.test(sql)) return Promise.resolve([]); // sample rows
      // Call sequence per check: total, failed. Check 1 = completeness (50% score), check 2 = consistency (100%).
      if (call === 1) return Promise.resolve([{ cnt: 10 }]); // completeness total
      if (call === 2) return Promise.resolve([{ cnt: 5 }]); // completeness failed -> score 50
      if (call === 3) return Promise.resolve([]); // completeness sample
      if (call === 4) return Promise.resolve([{ cnt: 10 }]); // consistency total
      if (call === 5) return Promise.resolve([{ cnt: 0 }]); // consistency failed -> score 100
      return Promise.resolve([]); // consistency sample
    });

    const checks = [
      makeFilterCheck("c1", "completeness", "warning"),
      makeFilterCheck("c2", "consistency", "warning"),
    ];

    const baseline = await runDataQualityChecks("org1", checks, null);
    // No settings: both checks weighted equally (both "warning" -> weight 2) => (50+100)/2 = 75
    expect(baseline.overallScore).toBe(75);

    unsafeMock.mockClear();
    call = 0;
    unsafeMock.mockImplementation((sql: string) => {
      call++;
      if (/COALESCE\(properties/.test(sql)) return Promise.resolve([]);
      if (call === 1) return Promise.resolve([{ cnt: 10 }]);
      if (call === 2) return Promise.resolve([{ cnt: 5 }]);
      if (call === 3) return Promise.resolve([]);
      if (call === 4) return Promise.resolve([{ cnt: 10 }]);
      if (call === 5) return Promise.resolve([{ cnt: 0 }]);
      return Promise.resolve([]);
    });

    const settings: DataQualitySettings = {
      categories: {
        completeness: { enabled: true, severity: "warning", weight: 90 },
        consistency: { enabled: true, severity: "warning", weight: 10 },
      },
    };

    const weighted = await runDataQualityChecks("org1", checks, settings);
    // completeness (score 50) now dominates at weight 90 vs consistency (score 100) at weight 10:
    // (50*90 + 100*10) / 100 = 55
    expect(weighted.overallScore).toBe(55);
    expect(weighted.overallScore).not.toBe(baseline.overallScore);
  });

  it("a disabled category is excluded from the run entirely", async () => {
    unsafeMock.mockImplementation((sql: string) => {
      if (/COALESCE\(properties/.test(sql)) return Promise.resolve([]);
      return Promise.resolve([{ cnt: 10 }]);
    });

    const checks = [
      makeFilterCheck("c1", "completeness", "warning"),
      makeFilterCheck("c2", "consistency", "warning"),
    ];

    const settings: DataQualitySettings = {
      categories: {
        completeness: { enabled: true, severity: "warning", weight: 50 },
        consistency: { enabled: false, severity: "warning", weight: 50 },
      },
    };

    const result = await runDataQualityChecks("org1", checks, settings);
    expect(result.results).toHaveLength(1);
    expect(result.results[0].checkId).toBe("c1");
  });

  it("a category severity override changes the effective severity used for weighting", async () => {
    unsafeMock.mockImplementation((sql: string) => {
      if (/COALESCE\(properties/.test(sql)) return Promise.resolve([]);
      return Promise.resolve([{ cnt: 10 }]); // total=10, failed=10 for every call -> score 0
    });

    const checks = [makeFilterCheck("c1", "completeness", "info")];
    const settings: DataQualitySettings = {
      categories: {
        completeness: { enabled: true, severity: "error", weight: 50 },
      },
    };

    const result = await runDataQualityChecks("org1", checks, settings);
    expect(result.results[0].severity).toBe("error");
  });
});

// scheduled check runs must persist real success/error state, not silently
// disappear into logs — src/app/api/automation/status/route.ts and the Data Quality
// page both need lastRunStatus/lastRunError to reflect what actually happened.
describe("executeScheduledChecks — persisted run status", () => {
  beforeEach(() => {
    unsafeMock.mockReset();
    findManyChecksMock.mockReset();
    updateMock.mockClear();
    updateSetMock.mockClear();
    insertMock.mockClear();
    findFirstOrgMock.mockClear();
  });

  it("marks a check that threw during execution as lastRunStatus 'error' with the real message", async () => {
    const dueCheck = {
      id: "check-err",
      orgId: "org1",
      name: "Broken check",
      description: null,
      category: "completeness",
      objectType: "deals",
      severity: "warning",
      checkConfig: { type: "built_in", check: "deal_missing_amount" } as CheckConfig,
      builtIn: true,
      schedule: "0 * * * *",
      scheduleEnabled: true,
      alertConfig: null,
    };
    findManyChecksMock.mockResolvedValue([dueCheck]);
    unsafeMock.mockRejectedValue(new Error("relation crm_objects does not exist"));

    await executeScheduledChecks("org1");

    expect(updateSetMock).toHaveBeenCalledTimes(1);
    const setArg = updateSetMock.mock.calls[0][0];
    expect(setArg.lastRunStatus).toBe("error");
    expect(setArg.lastRunError).toContain("relation crm_objects does not exist");
  });

  it("marks a successful check run as lastRunStatus 'success' with no error", async () => {
    const dueCheck = {
      id: "check-ok",
      orgId: "org1",
      name: "Working check",
      description: null,
      category: "completeness",
      objectType: "deals",
      severity: "warning",
      checkConfig: { type: "filter", objectType: "deals", filters: [{ field: "amount", operator: "is_empty" }], match: "all" } as CheckConfig,
      builtIn: false,
      schedule: "0 * * * *",
      scheduleEnabled: true,
      alertConfig: null,
    };
    findManyChecksMock.mockResolvedValue([dueCheck]);
    unsafeMock.mockImplementation((sql: string) => {
      if (/COALESCE\(properties/.test(sql)) return Promise.resolve([]);
      return Promise.resolve([{ cnt: 0 }]);
    });

    await executeScheduledChecks("org1");

    expect(updateSetMock).toHaveBeenCalledTimes(1);
    const setArg = updateSetMock.mock.calls[0][0];
    expect(setArg.lastRunStatus).toBe("success");
    expect(setArg.lastRunError).toBeNull();
  });

  // review fix: a check whose category is disabled is filtered out of
  // runDataQualityChecks' results entirely, so it never actually ran. It must not be
  // stamped lastRunStatus: "success" with a fresh lastRunAt.
  it("marks a check whose category is disabled as 'skipped', without touching lastRunAt", async () => {
    const dueCheck = {
      id: "check-disabled-category",
      orgId: "org1",
      name: "Disabled category check",
      description: null,
      category: "consistency",
      objectType: "deals",
      severity: "warning",
      checkConfig: { type: "filter", objectType: "deals", filters: [{ field: "amount", operator: "is_empty" }], match: "all" } as CheckConfig,
      builtIn: false,
      schedule: "0 * * * *",
      scheduleEnabled: true,
      alertConfig: null,
    };
    findManyChecksMock.mockResolvedValue([dueCheck]);
    findFirstOrgMock.mockResolvedValue({
      orgConfig: {
        dataQuality: {
          categories: {
            consistency: { enabled: false, severity: "warning", weight: 50 },
          },
        },
      },
    });
    // Should never be called — the check is filtered out before any SQL runs.
    unsafeMock.mockRejectedValue(new Error("should not be called for a disabled-category check"));

    await executeScheduledChecks("org1");

    expect(unsafeMock).not.toHaveBeenCalled();
    expect(updateSetMock).toHaveBeenCalledTimes(1);
    const setArg = updateSetMock.mock.calls[0][0];
    expect(setArg.lastRunStatus).toBe("skipped");
    expect(setArg.lastRunError).toBeTruthy();
    expect(setArg.lastRunAt).toBeUndefined();
  });

  // P2.4 backstop: the schedule PUT route now refuses to re-arm
  // nextRunAt on a disabled check, but this query is the last line of defense
  // in case nextRunAt ever ends up populated on a disabled check some other
  // way — the due-check query itself must filter on enabled=true so cron never
  // executes a disabled check.
  it("filters the due-check query on enabled=true", async () => {
    findManyChecksMock.mockResolvedValue([]);

    await executeScheduledChecks("org1");

    expect(findManyChecksMock).toHaveBeenCalledTimes(1);
    const queryArg = findManyChecksMock.mock.calls[0][0] as { where: { conditions: { field?: string; value?: unknown }[] } };
    const enabledCondition = queryArg.where.conditions.find((c) => c.field === "enabled");
    expect(enabledCondition).toBeDefined();
    expect(enabledCondition?.value).toBe(true);
  });
});
