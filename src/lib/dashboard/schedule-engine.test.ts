import { describe, it, expect } from "vitest";
import { computeNextDelivery, isScheduleDue, validateSchedule } from "./schedule-engine";

describe("computeNextDelivery", () => {
  describe("daily", () => {
    it("returns today if delivery hour has not passed", () => {
      const after = new Date("2026-03-15T06:00:00Z");
      const next = computeNextDelivery({ frequency: "daily", deliveryHour: 8 }, after);
      expect(next.toISOString()).toBe("2026-03-15T08:00:00.000Z");
    });

    it("returns tomorrow if delivery hour has passed", () => {
      const after = new Date("2026-03-15T10:00:00Z");
      const next = computeNextDelivery({ frequency: "daily", deliveryHour: 8 }, after);
      expect(next.toISOString()).toBe("2026-03-16T08:00:00.000Z");
    });

    it("returns tomorrow if exactly at delivery time", () => {
      const after = new Date("2026-03-15T08:00:00Z");
      const next = computeNextDelivery({ frequency: "daily", deliveryHour: 8 }, after);
      expect(next.toISOString()).toBe("2026-03-16T08:00:00.000Z");
    });
  });

  describe("weekly", () => {
    it("returns next Monday if today is Wednesday", () => {
      // 2026-03-18 is a Wednesday
      const after = new Date("2026-03-18T10:00:00Z");
      const next = computeNextDelivery({ frequency: "weekly", dayOfWeek: 1, deliveryHour: 9 }, after);
      expect(next.getUTCDay()).toBe(1); // Monday
      expect(next > after).toBe(true);
    });

    it("returns today if target day and before hour", () => {
      // 2026-03-16 is a Monday
      const after = new Date("2026-03-16T07:00:00Z");
      const next = computeNextDelivery({ frequency: "weekly", dayOfWeek: 1, deliveryHour: 9 }, after);
      expect(next.toISOString()).toBe("2026-03-16T09:00:00.000Z");
    });

    it("returns next week if target day but after hour", () => {
      // 2026-03-16 is a Monday
      const after = new Date("2026-03-16T10:00:00Z");
      const next = computeNextDelivery({ frequency: "weekly", dayOfWeek: 1, deliveryHour: 9 }, after);
      expect(next.toISOString()).toBe("2026-03-23T09:00:00.000Z");
    });

    it("defaults to Monday when dayOfWeek is null", () => {
      const after = new Date("2026-03-18T10:00:00Z");
      const next = computeNextDelivery({ frequency: "weekly", dayOfWeek: null, deliveryHour: 9 }, after);
      expect(next.getUTCDay()).toBe(1);
    });
  });

  describe("monthly", () => {
    it("returns this month if day has not passed", () => {
      const after = new Date("2026-03-10T10:00:00Z");
      const next = computeNextDelivery({ frequency: "monthly", dayOfMonth: 15, deliveryHour: 10 }, after);
      expect(next.getUTCDate()).toBe(15);
      expect(next.getUTCMonth()).toBe(2); // March
    });

    it("returns next month if day has passed", () => {
      const after = new Date("2026-03-20T10:00:00Z");
      const next = computeNextDelivery({ frequency: "monthly", dayOfMonth: 15, deliveryHour: 10 }, after);
      expect(next.getUTCDate()).toBe(15);
      expect(next.getUTCMonth()).toBe(3); // April
    });

    it("clamps day 31 in February to 28", () => {
      // 2026-02-01
      const after = new Date("2026-02-01T00:00:00Z");
      const next = computeNextDelivery({ frequency: "monthly", dayOfMonth: 31, deliveryHour: 10 }, after);
      expect(next.getUTCDate()).toBe(28);
      expect(next.getUTCMonth()).toBe(1); // February
    });

    it("clamps day 31 in April to 30", () => {
      const after = new Date("2026-04-01T00:00:00Z");
      const next = computeNextDelivery({ frequency: "monthly", dayOfMonth: 31, deliveryHour: 10 }, after);
      expect(next.getUTCDate()).toBe(30);
      expect(next.getUTCMonth()).toBe(3); // April
    });

    it("wraps from December to January", () => {
      const after = new Date("2026-12-20T10:00:00Z");
      const next = computeNextDelivery({ frequency: "monthly", dayOfMonth: 15, deliveryHour: 10 }, after);
      expect(next.getUTCMonth()).toBe(0); // January
      expect(next.getUTCFullYear()).toBe(2027);
    });
  });
});

describe("isScheduleDue", () => {
  it("returns true when nextDelivery is in the past", () => {
    const now = new Date("2026-03-15T10:00:00Z");
    const next = new Date("2026-03-15T08:00:00Z");
    expect(isScheduleDue(next, now)).toBe(true);
  });

  it("returns false when nextDelivery is in the future", () => {
    const now = new Date("2026-03-15T06:00:00Z");
    const next = new Date("2026-03-15T08:00:00Z");
    expect(isScheduleDue(next, now)).toBe(false);
  });

  it("returns true when exactly at delivery time", () => {
    const now = new Date("2026-03-15T08:00:00Z");
    const next = new Date("2026-03-15T08:00:00Z");
    expect(isScheduleDue(next, now)).toBe(true);
  });

  it("returns false for null nextDelivery", () => {
    expect(isScheduleDue(null, new Date())).toBe(false);
  });
});

describe("validateSchedule", () => {
  it("validates a valid daily schedule", () => {
    expect(validateSchedule({
      name: "Daily Report",
      frequency: "daily",
      deliveryHour: 8,
      recipients: ["a@b.com"],
    })).toEqual({ valid: true });
  });

  it("validates a valid weekly schedule", () => {
    expect(validateSchedule({
      name: "Weekly",
      frequency: "weekly",
      dayOfWeek: 1,
      deliveryHour: 9,
      recipients: ["a@b.com"],
    })).toEqual({ valid: true });
  });

  it("rejects missing name", () => {
    const result = validateSchedule({ frequency: "daily", deliveryHour: 8 });
    expect(result.valid).toBe(false);
  });

  it("rejects invalid frequency", () => {
    const result = validateSchedule({ name: "Test", frequency: "hourly", deliveryHour: 8 });
    expect(result.valid).toBe(false);
  });

  it("rejects weekly without dayOfWeek", () => {
    const result = validateSchedule({ name: "Test", frequency: "weekly", deliveryHour: 8 });
    expect(result.valid).toBe(false);
  });

  it("rejects monthly without dayOfMonth", () => {
    const result = validateSchedule({ name: "Test", frequency: "monthly", deliveryHour: 8 });
    expect(result.valid).toBe(false);
  });

  it("rejects invalid delivery hour", () => {
    const result = validateSchedule({ name: "Test", frequency: "daily", deliveryHour: 25 });
    expect(result.valid).toBe(false);
  });
});
