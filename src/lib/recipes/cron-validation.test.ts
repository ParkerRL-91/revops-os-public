import { describe, expect, it } from "vitest";
import { describeCron, previewNextRun, validateCron, validateScheduleInput } from "./cron-validation";

describe("validateCron", () => {
  it.each(["0 * * * *", "0 6 * * *", "0 0 * * *", "0 6 * * 1", "*/5 * * * *", "0 8 * * 1-5", "0 8 1 * *", "0 */6 * * *"])(
    "accepts %s",
    (expr) => {
      expect(validateCron(expr)).toEqual({ ok: true });
    }
  );

  it.each([
    ["garbage", "not a cron"],
    ["empty", ""],
    ["whitespace only", "   "],
    ["six fields", "0 0 6 * * *"],
    ["four fields", "0 6 * *"],
    ["minute out of range", "61 * * * *"],
    ["hour out of range", "0 25 * * *"],
    ["alias", "@daily"],
    ["unschedulable date", "0 0 31 2 *"],
  ])("rejects %s", (_label, expr) => {
    const result = validateCron(expr);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
  });
});

describe("describeCron", () => {
  it("describes minute and hour intervals", () => {
    expect(describeCron("*/5 * * * *")).toBe("Every 5 minutes");
    expect(describeCron("0 */6 * * *")).toBe("Every 6 hours, on the hour");
    expect(describeCron("0 * * * *")).toBe("Every hour, on the hour");
  });

  it("describes daily, weekly and monthly shapes", () => {
    expect(describeCron("0 6 * * *")).toBe("Every day at 06:00 UTC");
    expect(describeCron("30 14 * * *")).toBe("Every day at 14:30 UTC");
    expect(describeCron("0 6 * * 1")).toBe("Every Monday at 06:00 UTC");
    expect(describeCron("0 8 1 * *")).toBe("On day 1 of every month at 08:00 UTC");
  });

  it("falls back to the raw expression for other shapes", () => {
    expect(describeCron("0 8 * * 1-5")).toBe("Custom schedule (0 8 * * 1-5)");
  });
});

describe("previewNextRun", () => {
  it("returns the next UTC fire time after the reference date", () => {
    const from = new Date("2026-11-07T10:20:00.000Z");
    expect(previewNextRun("0 12 * * *", from)?.toISOString()).toBe("2026-11-07T12:00:00.000Z");
  });

  it("returns null for an invalid expression", () => {
    expect(previewNextRun("nope")).toBeNull();
  });
});

describe("validateScheduleInput", () => {
  it("accepts no schedule and a valid schedule", () => {
    expect(validateScheduleInput({ schedule: null, scheduleEnabled: false })).toBeNull();
    expect(validateScheduleInput({ schedule: undefined, scheduleEnabled: undefined })).toBeNull();
    expect(validateScheduleInput({ schedule: "0 6 * * *", scheduleEnabled: true })).toBeNull();
  });

  it("rejects an invalid cron whether or not the schedule is enabled", () => {
    expect(validateScheduleInput({ schedule: "not a cron", scheduleEnabled: true })).toMatch(/five fields/);
    expect(validateScheduleInput({ schedule: "61 * * * *", scheduleEnabled: false })).toMatch(/out-of-range/);
  });

  it("rejects enabling a schedule that has no cron", () => {
    expect(validateScheduleInput({ schedule: null, scheduleEnabled: true })).toMatch(/cron/);
    expect(validateScheduleInput({ schedule: "  ", scheduleEnabled: true })).toMatch(/cron/);
  });

  it("rejects a non-string schedule", () => {
    expect(validateScheduleInput({ schedule: 5, scheduleEnabled: false })).toMatch(/text/);
  });

  it("validates the schedule carried inside the recipe config", () => {
    expect(validateScheduleInput({ schedule: null, scheduleEnabled: false, config: { schedule: { cron: "bad", enabled: true } } })).toMatch(/five fields/);
    expect(validateScheduleInput({ schedule: null, scheduleEnabled: false, config: { schedule: { cron: "0 6 * * *", enabled: true } } })).toBeNull();
    expect(validateScheduleInput({ schedule: null, scheduleEnabled: false, config: { schedule: null } })).toBeNull();
  });
});
