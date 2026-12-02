import { describe, it, expect } from "vitest";
import { isSchedulerStale, STALE_THRESHOLD_MS, type CronHeartbeats } from "./heartbeat";

describe("isSchedulerStale", () => {
  const now = new Date("2026-07-03T12:00:00.000Z");

  it("treats no heartbeats as stale (scheduler never configured)", () => {
    expect(isSchedulerStale({}, now)).toBe(true);
  });

  it("is fresh when the newest heartbeat is within the threshold", () => {
    const hb: CronHeartbeats = {
      "/api/recipes/cron": new Date(now.getTime() - 5 * 60 * 1000).toISOString(),
      "/api/data-quality/cron": new Date(now.getTime() - 90 * 60 * 1000).toISOString(),
    };
    expect(isSchedulerStale(hb, now)).toBe(false);
  });

  it("is stale when even the newest heartbeat is older than the threshold", () => {
    const old = new Date(now.getTime() - STALE_THRESHOLD_MS - 60 * 1000).toISOString();
    const hb: CronHeartbeats = {
      "/api/recipes/cron": old,
      "/api/notifications/detect": old,
    };
    expect(isSchedulerStale(hb, now)).toBe(true);
  });

  it("uses the single newest heartbeat, not the oldest, to decide freshness", () => {
    const hb: CronHeartbeats = {
      // A daily job that legitimately hasn't run in 20h.
      "/api/notifications/digest": new Date(now.getTime() - 20 * 60 * 60 * 1000).toISOString(),
      // A 15-min job that ran 3 min ago proves the scheduler is alive.
      "/api/recipes/cron": new Date(now.getTime() - 3 * 60 * 1000).toISOString(),
    };
    expect(isSchedulerStale(hb, now)).toBe(false);
  });

  it("ignores unparseable timestamps", () => {
    const hb: CronHeartbeats = { "/api/recipes/cron": "not-a-date" };
    expect(isSchedulerStale(hb, now)).toBe(true);
  });

  it("boundary: exactly at the threshold is not yet stale", () => {
    const hb: CronHeartbeats = {
      "/api/recipes/cron": new Date(now.getTime() - STALE_THRESHOLD_MS).toISOString(),
    };
    expect(isSchedulerStale(hb, now)).toBe(false);
  });
});
