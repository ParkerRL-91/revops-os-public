import { describe, it, expect, vi, beforeEach } from "vitest";
import { currentQuarter, periodBounds } from "./coverage";
import { DEFAULT_ORG_SETTINGS } from "@/lib/fiscal";

describe("currentQuarter", () => {
  it("returns Q1 for January", () => {
    const date = new Date("2026-01-15");
    expect(currentQuarter(date)).toBe("Q1-2026");
  });

  it("returns Q2 for April", () => {
    const date = new Date("2026-04-05");
    expect(currentQuarter(date)).toBe("Q2-2026");
  });

  it("returns Q3 for September", () => {
    const date = new Date("2026-09-30");
    expect(currentQuarter(date)).toBe("Q3-2026");
  });

  it("returns Q4 for December", () => {
    const date = new Date("2026-12-01");
    expect(currentQuarter(date)).toBe("Q4-2026");
  });
});

describe("periodBounds", () => {
  it("Q1 starts Jan 1 and ends Mar 31", () => {
    const { start, end } = periodBounds("Q1-2026");
    expect(start.getMonth()).toBe(0); // January
    expect(start.getDate()).toBe(1);
    expect(end.getMonth()).toBe(2); // March
    expect(end.getDate()).toBe(31);
  });

  it("Q2 starts Apr 1 and ends Jun 30", () => {
    const { start, end } = periodBounds("Q2-2026");
    expect(start.getMonth()).toBe(3); // April
    expect(start.getDate()).toBe(1);
    expect(end.getMonth()).toBe(5); // June
    expect(end.getDate()).toBe(30);
  });

  it("Q3 starts Jul 1 and ends Sep 30", () => {
    const { start, end } = periodBounds("Q3-2026");
    expect(start.getMonth()).toBe(6);
    expect(start.getDate()).toBe(1);
    expect(end.getMonth()).toBe(8);
    expect(end.getDate()).toBe(30);
  });

  it("Q4 starts Oct 1 and ends Dec 31", () => {
    const { start, end } = periodBounds("Q4-2026");
    expect(start.getMonth()).toBe(9);
    expect(start.getDate()).toBe(1);
    expect(end.getMonth()).toBe(11);
    expect(end.getDate()).toBe(31);
  });

  it("falls back to current quarter for invalid period", () => {
    const today = new Date();
    const { start } = periodBounds("INVALID");
    const expectedStart = periodBounds(currentQuarter(today)).start;
    expect(start.getFullYear()).toBe(expectedStart.getFullYear());
    expect(start.getMonth()).toBe(expectedStart.getMonth());
  });

  // ─── Backward-compat + cadence mismatch fix ──

  it("defaults to calendar quarters when no orgSettings is passed (backward-compat)", () => {
    const { start, end } = periodBounds("Q2-2026");
    expect(start).toEqual(new Date(2026, 3, 1));
    expect(end.getFullYear()).toBe(2026);
    expect(end.getMonth()).toBe(5);
    expect(end.getDate()).toBe(30);
  });

  it("explicit DEFAULT_ORG_SETTINGS produces identical bounds to omitting orgSettings", () => {
    const withDefault = periodBounds("Q2-2026");
    const explicit = periodBounds("Q2-2026", DEFAULT_ORG_SETTINGS);
    expect(explicit.start).toEqual(withDefault.start);
    expect(explicit.end.getTime()).toBe(withDefault.end.getTime());
  });

  it("now parses a monthly period label — previously fell through to the current-quarter fallback", () => {
    const { start, end } = periodBounds("Jun-2026");
    expect(start).toEqual(new Date(2026, 5, 1));
    expect(end.getFullYear()).toBe(2026);
    expect(end.getMonth()).toBe(5);
    expect(end.getDate()).toBe(30);
  });

  it("now parses a yearly period label — previously fell through to the current-quarter fallback", () => {
    const { start, end } = periodBounds("2026");
    expect(start).toEqual(new Date(2026, 0, 1));
    expect(end.getFullYear()).toBe(2026);
    expect(end.getMonth()).toBe(11);
    expect(end.getDate()).toBe(31);
  });

  it("shifts quarter bounds for a non-January fiscal year start", () => {
    const { start, end } = periodBounds("Q1-2026", { ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 4 });
    expect(start).toEqual(new Date(2026, 3, 1)); // April
    expect(end.getMonth()).toBe(5); // June
  });

  it("still falls back to current quarter for a genuinely unparseable string with fiscal settings applied", () => {
    const { start } = periodBounds("INVALID", { ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 4 });
    const expectedStart = periodBounds(currentQuarter(), { ...DEFAULT_ORG_SETTINGS, fiscalYearStartMonth: 4 }).start;
    expect(start).toEqual(expectedStart);
  });
});

describe("computeCoverage — pipelineScope", () => {
  const mockUnsafe = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    mockUnsafe.mockReset();
    mockUnsafe.mockResolvedValue([]);
  });

  it("omits the pipeline filter and param when pipelineScope is empty (default)", async () => {
    vi.doMock("@/lib/db", () => ({ client: { unsafe: mockUnsafe } }));
    const { computeCoverage, periodBounds } = await import("./coverage");

    await computeCoverage({ orgId: "org-1", period: "Q2-2026", teamQuota: 100000 });

    const { start, end } = periodBounds("Q2-2026");
    const [sql, params] = mockUnsafe.mock.calls[0];
    expect(sql).not.toContain("pipeline");
    expect(params).toEqual(["org-1", start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)]);
  });

  it("adds a parameterized pipeline filter when quotaConfig.pipelineScope is set", async () => {
    vi.doMock("@/lib/db", () => ({ client: { unsafe: mockUnsafe } }));
    const { computeCoverage, periodBounds } = await import("./coverage");
    const { DEFAULT_QUOTA_CONFIG } = await import("@/lib/config/registry");

    await computeCoverage({
      orgId: "org-1",
      period: "Q2-2026",
      teamQuota: 100000,
      quotaConfig: { ...DEFAULT_QUOTA_CONFIG, pipelineScope: ["12345"] },
    });

    const { start, end } = periodBounds("Q2-2026");
    const [sql, params] = mockUnsafe.mock.calls[0];
    expect(sql).toContain(`properties->>'pipeline' = ANY($4)`);
    expect(params).toEqual([
      "org-1",
      start.toISOString().slice(0, 10),
      end.toISOString().slice(0, 10),
      ["12345"],
    ]);
  });
});
