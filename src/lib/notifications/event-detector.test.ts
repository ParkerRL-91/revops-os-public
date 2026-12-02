import { describe, it, expect } from "vitest";
import { classifySeverity, type EventType } from "./event-detector";
import { isInQuietHours } from "./dispatcher";

// ─── classifySeverity ───────────────────────────────────────────

describe("classifySeverity", () => {
  it("deal_lost is P0 (error)", () => {
    expect(classifySeverity("deal_lost")).toBe("error");
  });

  it("goal_target_miss is P0 (error)", () => {
    expect(classifySeverity("goal_target_miss")).toBe("error");
  });

  it("deal_stale is P1 (warning)", () => {
    expect(classifySeverity("deal_stale")).toBe("warning");
  });

  it("deal_close_date_slip is P1 (warning)", () => {
    expect(classifySeverity("deal_close_date_slip")).toBe("warning");
  });

  it("forecast_deviation is P1 (warning)", () => {
    expect(classifySeverity("forecast_deviation")).toBe("warning");
  });

  it("deal_new is P2 (info)", () => {
    expect(classifySeverity("deal_new")).toBe("info");
  });

  it("deal_amount_change is P2 (info)", () => {
    expect(classifySeverity("deal_amount_change")).toBe("info");
  });

  it("deal_stage_change defaults to info", () => {
    expect(classifySeverity("deal_stage_change")).toBe("info");
  });

  it("deal_stage_change with regression is warning", () => {
    expect(classifySeverity("deal_stage_change", { direction: "regression" })).toBe("warning");
  });

  it("unknown event type defaults to info", () => {
    expect(classifySeverity("unknown_type" as EventType)).toBe("info");
  });
});

// ─── isInQuietHours ─────────────────────────────────────────────

describe("isInQuietHours", () => {
  it("returns false when quiet hours not set", () => {
    expect(isInQuietHours(null, null, 12)).toBe(false);
  });

  it("returns false when start is null", () => {
    expect(isInQuietHours(null, 6, 3)).toBe(false);
  });

  it("returns false when end is null", () => {
    expect(isInQuietHours(22, null, 23)).toBe(false);
  });

  // Standard range: 22-06
  it("returns true during quiet hours (22:00 check at 23:00)", () => {
    expect(isInQuietHours(22, 6, 23)).toBe(true);
  });

  it("returns true during quiet hours (22:00 check at 2:00)", () => {
    expect(isInQuietHours(22, 6, 2)).toBe(true);
  });

  it("returns false outside quiet hours (22:00 check at 10:00)", () => {
    expect(isInQuietHours(22, 6, 10)).toBe(false);
  });

  it("returns false at boundary end (22:00 check at 06:00)", () => {
    expect(isInQuietHours(22, 6, 6)).toBe(false);
  });

  it("returns true at boundary start (22:00 check at 22:00)", () => {
    expect(isInQuietHours(22, 6, 22)).toBe(true);
  });

  // Non-wrapping range: 09-17
  it("returns true during daytime quiet hours (09-17, check at 12)", () => {
    expect(isInQuietHours(9, 17, 12)).toBe(true);
  });

  it("returns false outside daytime quiet hours (09-17, check at 20)", () => {
    expect(isInQuietHours(9, 17, 20)).toBe(false);
  });

  it("returns true at start of daytime quiet hours (09-17, check at 9)", () => {
    expect(isInQuietHours(9, 17, 9)).toBe(true);
  });

  it("returns false at end of daytime quiet hours (09-17, check at 17)", () => {
    expect(isInQuietHours(9, 17, 17)).toBe(false);
  });
});
