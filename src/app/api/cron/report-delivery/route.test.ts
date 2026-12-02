import { describe, it, expect, vi } from "vitest";
import { computeNextRun } from "@/lib/data-quality/engine";

vi.mock("@/lib/auth/with-tenant", () => ({
  withTenant: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: { query: { reports: { findMany: vi.fn() } } },
  client: {},
  schema: { reports: {}, recipes: {}, reportSnapshots: {} },
}));

const { isReportDue } = await import("./route");

describe("isReportDue", () => {
  it("is not due when scheduleEnabled is false", () => {
    const now = new Date("2026-07-01T09:00:00Z");
    expect(
      isReportDue({ scheduleEnabled: false, scheduleCron: "0 8 * * *", lastScheduleRunAt: null }, now)
    ).toBe(false);
  });

  it("is not due when scheduleCron is null", () => {
    const now = new Date("2026-07-01T09:00:00Z");
    expect(
      isReportDue({ scheduleEnabled: true, scheduleCron: null, lastScheduleRunAt: null }, now)
    ).toBe(false);
  });

  it("is due immediately for a newly-enabled schedule that has never run", () => {
    const now = new Date("2026-07-01T09:00:00Z");
    expect(
      isReportDue({ scheduleEnabled: true, scheduleCron: "0 8 * * *", lastScheduleRunAt: null }, now)
    ).toBe(true);
  });

  it("is not due when the cron's next fire time after the last run is still in the future", () => {
    // Daily at 8am, last ran moments ago -- next fire is ~24h out regardless of TZ.
    const lastRun = new Date("2026-07-01T08:00:00Z");
    const now = new Date(lastRun.getTime() + 60 * 60 * 1000); // +1h
    expect(
      isReportDue({ scheduleEnabled: true, scheduleCron: "0 8 * * *", lastScheduleRunAt: lastRun }, now)
    ).toBe(false);
  });

  it("is due once the cron's next fire time after the last run has passed", () => {
    const lastRun = new Date("2026-06-30T08:00:00Z");
    const now = new Date(lastRun.getTime() + 30 * 60 * 60 * 1000); // +30h, safely past the next daily fire in any TZ
    expect(
      isReportDue({ scheduleEnabled: true, scheduleCron: "0 8 * * *", lastScheduleRunAt: lastRun }, now)
    ).toBe(true);
  });

  it("respects weekly cadence", () => {
    const lastRun = new Date("2026-06-22T08:00:00Z"); // Monday
    const nextFire = computeNextRun("0 8 * * 1", lastRun)!;
    const justBefore = new Date(nextFire.getTime() - 60 * 1000);
    const oneWeekLater = new Date(nextFire.getTime() + 7 * 24 * 60 * 60 * 1000);

    expect(
      isReportDue({ scheduleEnabled: true, scheduleCron: "0 8 * * 1", lastScheduleRunAt: lastRun }, justBefore)
    ).toBe(false);
    expect(
      isReportDue({ scheduleEnabled: true, scheduleCron: "0 8 * * 1", lastScheduleRunAt: lastRun }, oneWeekLater)
    ).toBe(true);
  });

  it("is not due when the cron expression is invalid", () => {
    const now = new Date("2026-07-01T09:00:00Z");
    const lastRun = new Date("2026-06-30T08:00:00Z");
    expect(
      isReportDue({ scheduleEnabled: true, scheduleCron: "not a cron", lastScheduleRunAt: lastRun }, now)
    ).toBe(false);
  });
});
