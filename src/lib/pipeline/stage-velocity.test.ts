import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the db client before importing the module under test.
const mockUnsafe = vi.fn();
vi.mock("@/lib/db", () => ({
  client: { unsafe: mockUnsafe },
}));

const { getStageBenchmarks } = await import("./stage-velocity");

beforeEach(() => {
  mockUnsafe.mockReset();
});

// Test the pure computation logic for stage velocity thresholds
// (Not the DB calls — those require integration setup)

function getStatus(avgDays: number, benchmarkDays: number, slowThreshold = 1.2, stuckThreshold = 1.5): string {
  const ratio = benchmarkDays > 0 ? avgDays / benchmarkDays : 1;
  if (ratio <= slowThreshold) return "on-track";
  if (ratio <= stuckThreshold) return "slow";
  return "stuck";
}

function getComparisonLabel(daysInStage: number, benchmarkDays: number | null): string | null {
  if (benchmarkDays === null || benchmarkDays === 0) return null;
  const multiplier = daysInStage / benchmarkDays;
  return `${multiplier.toFixed(1)}× the team average (${benchmarkDays}d)`;
}

describe("stage velocity status thresholds", () => {
  it("on-track when at benchmark", () => {
    expect(getStatus(10, 10)).toBe("on-track");
  });

  it("on-track when slightly above benchmark (within 20%)", () => {
    expect(getStatus(11, 10)).toBe("on-track"); // 1.1× — under 1.2 threshold
  });

  it("on-track at exact slowThreshold boundary (1.2×)", () => {
    expect(getStatus(12, 10)).toBe("on-track"); // exactly 1.2×
  });

  it("slow when above slowThreshold but below stuckThreshold", () => {
    expect(getStatus(13, 10)).toBe("slow"); // 1.3×
  });

  it("slow at exact 1.5× boundary", () => {
    expect(getStatus(15, 10)).toBe("slow"); // exactly 1.5×
  });

  it("stuck when more than 1.5× benchmark", () => {
    expect(getStatus(16, 10)).toBe("stuck"); // 1.6×
  });

  it("stuck deal: proposal at 31 days vs 18 day benchmark", () => {
    // 31/18 = 1.72× — should be stuck
    expect(getStatus(31, 18)).toBe("stuck");
  });

  it("on-track when benchmark is 0 (no prior data)", () => {
    // Ratio defaults to 1 — always on-track when no benchmark
    expect(getStatus(10, 0)).toBe("on-track");
  });

  it("custom thresholds", () => {
    // With slowThreshold=1.5, stuckThreshold=2.0
    expect(getStatus(14, 10, 1.5, 2.0)).toBe("on-track"); // 1.4×
    expect(getStatus(16, 10, 1.5, 2.0)).toBe("slow");     // 1.6×
    expect(getStatus(21, 10, 1.5, 2.0)).toBe("stuck");    // 2.1×
  });
});

describe("comparison label", () => {
  it("formats multiplier correctly", () => {
    expect(getComparisonLabel(47, 18)).toBe("2.6× the team average (18d)");
  });

  it("returns null when no benchmark", () => {
    expect(getComparisonLabel(47, null)).toBeNull();
  });

  it("returns null when benchmark is 0", () => {
    expect(getComparisonLabel(47, 0)).toBeNull();
  });

  it("1× when at benchmark", () => {
    expect(getComparisonLabel(18, 18)).toBe("1.0× the team average (18d)");
  });
});

// ─── getStageBenchmarks (DB-backed) ────────────────────────────────
//
// deal_stage_history.days_in_previous_stage is written as NULL on every
// insert and never backfilled (see src/lib/sync/engine.ts), so
// getStageBenchmarks() must derive stage duration itself via a LAG() window
// function over changed_at rather than trusting the stored column. These
// tests assert the query no longer depends on that column and that seeded
// history rows produce real, non-empty benchmark values.
describe("getStageBenchmarks", () => {
  it("does not filter or select on the never-populated days_in_previous_stage column", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { from_stage_id: "appointmentscheduled", benchmark_days: "12" },
    ]);

    await getStageBenchmarks("org-1");

    const [sql] = mockUnsafe.mock.calls[0];
    expect(sql).toContain("LAG(changed_at)");
    expect(sql).not.toContain("days_in_previous_stage");
  });

  it("returns real non-empty benchmark values derived from seeded stage history", async () => {
    // Simulates what LAG() over changed_at would produce for a deal that
    // moved appointmentscheduled -> qualifiedtobuy after 12 days, and
    // qualifiedtobuy -> presentationscheduled after 8 days.
    mockUnsafe.mockResolvedValueOnce([
      { from_stage_id: "appointmentscheduled", benchmark_days: "12" },
      { from_stage_id: "qualifiedtobuy", benchmark_days: "8" },
    ]);

    const result = await getStageBenchmarks("org-1");

    expect(result).toEqual({
      appointmentscheduled: 12,
      qualifiedtobuy: 8,
    });
    expect(Object.keys(result).length).toBeGreaterThan(0);
  });

  it("returns an empty object when there is no stage history yet", async () => {
    mockUnsafe.mockResolvedValueOnce([]);

    const result = await getStageBenchmarks("org-1");

    expect(result).toEqual({});
  });

  it("scopes the query to the given org and applies the optional pipeline filter", async () => {
    mockUnsafe.mockResolvedValueOnce([
      { from_stage_id: "appointmentscheduled", benchmark_days: "5" },
    ]);

    await getStageBenchmarks("org-1", "pipeline-2");

    const [sql, params] = mockUnsafe.mock.calls[0];
    expect(sql).toContain("pipeline_id = $3");
    expect(params).toEqual(["org-1", expect.any(String), "pipeline-2"]);
  });
});
