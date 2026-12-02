import { describe, it, expect } from "vitest";
import {
  resolveRampSchedule,
  resolveRoleCost,
  validateRampSchedule,
  validateMonthlyCost,
  EMPTY_ROLE_OVERRIDES,
  type RoleOverrideMap,
} from "./role-overrides";

const ORG_HIRE_RAMP_FACTORS = [0, 0.5, 1.0];
const ORG_ROLE_COSTS = { ae: 12000, sdr: 7000, default: 10000 };

// ─── Guard 1: backward-compat / defaults-equivalence ─────────────

describe("resolveRampSchedule — backward-compat guard", () => {
  it("falls back to the org policy array when the map is empty", () => {
    expect(resolveRampSchedule("ae", EMPTY_ROLE_OVERRIDES, ORG_HIRE_RAMP_FACTORS)).toBe(ORG_HIRE_RAMP_FACTORS);
  });

  it("falls back to the org policy array when the role has no entry", () => {
    const map: RoleOverrideMap = new Map([["sdr", { rampSchedule: [0, 1], monthlyCost: null }]]);
    expect(resolveRampSchedule("ae", map, ORG_HIRE_RAMP_FACTORS)).toBe(ORG_HIRE_RAMP_FACTORS);
  });

  it("falls back to the org policy array when the role's entry has rampSchedule: null", () => {
    const map: RoleOverrideMap = new Map([["ae", { rampSchedule: null, monthlyCost: 15000 }]]);
    expect(resolveRampSchedule("ae", map, ORG_HIRE_RAMP_FACTORS)).toBe(ORG_HIRE_RAMP_FACTORS);
  });

  it("uses the role's own rampSchedule when set", () => {
    const map: RoleOverrideMap = new Map([["ae", { rampSchedule: [0, 0.25, 0.5, 1], monthlyCost: null }]]);
    expect(resolveRampSchedule("ae", map, ORG_HIRE_RAMP_FACTORS)).toEqual([0, 0.25, 0.5, 1]);
  });
});

describe("resolveRoleCost — backward-compat guard", () => {
  it("falls back to the org role cost when the map is empty", () => {
    expect(resolveRoleCost("ae", EMPTY_ROLE_OVERRIDES, ORG_ROLE_COSTS)).toBe(12000);
  });

  it("falls back to the org 'default' cost for a role key absent from both the map and roleCosts", () => {
    expect(resolveRoleCost("csm", EMPTY_ROLE_OVERRIDES, ORG_ROLE_COSTS)).toBe(10000);
  });

  it("falls back to the org role cost when the role's entry has monthlyCost: null", () => {
    const map: RoleOverrideMap = new Map([["ae", { rampSchedule: [0, 1], monthlyCost: null }]]);
    expect(resolveRoleCost("ae", map, ORG_ROLE_COSTS)).toBe(12000);
  });

  it("uses the role's own monthlyCost when set, even when it is 0", () => {
    const map: RoleOverrideMap = new Map([["ae", { rampSchedule: null, monthlyCost: 0 }]]);
    expect(resolveRoleCost("ae", map, ORG_ROLE_COSTS)).toBe(0);
  });

  it("uses the role's own monthlyCost when set to a non-zero override", () => {
    const map: RoleOverrideMap = new Map([["ae", { rampSchedule: null, monthlyCost: 25000 }]]);
    expect(resolveRoleCost("ae", map, ORG_ROLE_COSTS)).toBe(25000);
  });
});

// ─── Guard 3: validation / safe-degradation ────────────────────────

describe("validateRampSchedule", () => {
  it("accepts null (clearing the override)", () => {
    expect(validateRampSchedule(null)).toEqual({ ok: true, value: null });
  });

  it("accepts undefined (clearing the override)", () => {
    expect(validateRampSchedule(undefined)).toEqual({ ok: true, value: null });
  });

  it("accepts a valid array of 0-1 ramp factors", () => {
    expect(validateRampSchedule([0, 0.5, 1])).toEqual({ ok: true, value: [0, 0.5, 1] });
  });

  it("rejects an empty array", () => {
    const result = validateRampSchedule([]);
    expect(result.ok).toBe(false);
  });

  it("rejects a non-array", () => {
    const result = validateRampSchedule("not-an-array");
    expect(result.ok).toBe(false);
  });

  it("rejects a value outside [0, 1]", () => {
    const result = validateRampSchedule([0, 0.5, 1.5]);
    expect(result.ok).toBe(false);
  });

  it("rejects a negative value", () => {
    const result = validateRampSchedule([-0.1, 1]);
    expect(result.ok).toBe(false);
  });

  it("rejects NaN/Infinity entries", () => {
    expect(validateRampSchedule([NaN, 1]).ok).toBe(false);
    expect(validateRampSchedule([Infinity, 1]).ok).toBe(false);
  });

  it("rejects non-numeric entries", () => {
    const result = validateRampSchedule([0, "1"]);
    expect(result.ok).toBe(false);
  });
});

describe("validateMonthlyCost", () => {
  it("accepts null (clearing the override)", () => {
    expect(validateMonthlyCost(null)).toEqual({ ok: true, value: null });
  });

  it("accepts undefined (clearing the override)", () => {
    expect(validateMonthlyCost(undefined)).toEqual({ ok: true, value: null });
  });

  it("accepts zero", () => {
    expect(validateMonthlyCost(0)).toEqual({ ok: true, value: 0 });
  });

  it("accepts a positive number", () => {
    expect(validateMonthlyCost(15000)).toEqual({ ok: true, value: 15000 });
  });

  it("rejects a negative number", () => {
    expect(validateMonthlyCost(-500).ok).toBe(false);
  });

  it("rejects NaN/Infinity", () => {
    expect(validateMonthlyCost(NaN).ok).toBe(false);
    expect(validateMonthlyCost(Infinity).ok).toBe(false);
  });

  it("rejects a non-numeric value", () => {
    expect(validateMonthlyCost("15000").ok).toBe(false);
  });
});
