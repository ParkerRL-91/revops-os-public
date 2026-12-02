import { describe, it, expect } from "vitest";
import {
  isClosedWonStage,
  isClosedLostStage,
  isOpenStage,
  MODEL_FIELDS,
  REQUIRED_MODEL_FIELDS,
  MODEL_FIELD_KEYS,
  type StageClassificationConfig,
} from "../types";

describe("stage detection", () => {
  it("detects closed-won stages", () => {
    expect(isClosedWonStage("Closed Won (New Business)")).toBe(true);
    expect(isClosedWonStage("Closed Won (Renewal)")).toBe(true);
    expect(isClosedWonStage("closedwon")).toBe(true);
    expect(isClosedWonStage("CLOSED WON")).toBe(true);
  });

  it("detects closed-lost stages", () => {
    expect(isClosedLostStage("Closed Lost (New Business)")).toBe(true);
    expect(isClosedLostStage("Closed Lost (Renewal)")).toBe(true);
    expect(isClosedLostStage("closedlost")).toBe(true);
  });

  it("detects open stages", () => {
    expect(isOpenStage("Demo (New Business)")).toBe(true);
    expect(isOpenStage("Discovery (New Business)")).toBe(true);
    expect(isOpenStage("Contracting (New Business)")).toBe(true);
    expect(isOpenStage("Renewal Forecasted (Renewal)")).toBe(true);
  });

  it("open stage is neither won nor lost", () => {
    expect(isOpenStage("Closed Won (New Business)")).toBe(false);
    expect(isOpenStage("Closed Lost (Renewal)")).toBe(false);
  });

  it("handles empty string", () => {
    expect(isOpenStage("")).toBe(true);
    expect(isClosedWonStage("")).toBe(false);
    expect(isClosedLostStage("")).toBe(false);
  });
});

describe("stage classification config", () => {
  // ── Guard 1: backward-compat ──────────────────────────────────
  it("with no config, classifies identically to the previous pattern fallback", () => {
    const fixture = [
      "Closed Won (New Business)",
      "Closed Won (Renewal)",
      "closedwon",
      "CLOSED WON",
      "Closed Lost (New Business)",
      "closedlost",
      "Demo (New Business)",
      "Contracting (New Business)",
      "",
    ];
    for (const stage of fixture) {
      expect(isClosedWonStage(stage, undefined)).toBe(isClosedWonStage(stage));
      expect(isClosedLostStage(stage, undefined)).toBe(isClosedLostStage(stage));
      expect(isOpenStage(stage, undefined)).toBe(isOpenStage(stage));
    }
  });

  it("an empty overrides map classifies identically to no config at all", () => {
    const emptyConfig: StageClassificationConfig = { overrides: {} };
    const fixture = ["Closed Won (New Business)", "closedlost", "Discovery (New Business)"];
    for (const stage of fixture) {
      expect(isClosedWonStage(stage, emptyConfig)).toBe(isClosedWonStage(stage));
      expect(isClosedLostStage(stage, emptyConfig)).toBe(isClosedLostStage(stage));
      expect(isOpenStage(stage, emptyConfig)).toBe(isOpenStage(stage));
    }
  });

  // ── Guard 3: validation / safe degradation ────────────────────
  it("an override for a stage not present in the substring patterns still classifies correctly", () => {
    // A custom pipeline stage ID with no substring hint at all.
    const config: StageClassificationConfig = {
      overrides: { appointmentscheduled_final: "won" },
    };
    expect(isClosedWonStage("appointmentscheduled_final", config)).toBe(true);
    expect(isClosedLostStage("appointmentscheduled_final", config)).toBe(false);
    expect(isOpenStage("appointmentscheduled_final", config)).toBe(false);
  });

  it("an override takes precedence over a conflicting substring match", () => {
    // Stage ID happens to contain "closedwon" but the org has classified it as lost.
    const config: StageClassificationConfig = {
      overrides: { closedwon_but_actually_disqualified: "lost" },
    };
    expect(isClosedWonStage("closedwon_but_actually_disqualified", config)).toBe(false);
    expect(isClosedLostStage("closedwon_but_actually_disqualified", config)).toBe(true);
  });

  it("a stage absent from overrides still falls back to the pattern check", () => {
    const config: StageClassificationConfig = { overrides: { some_other_stage: "won" } };
    expect(isClosedWonStage("Closed Won (New Business)", config)).toBe(true);
    expect(isOpenStage("Discovery (New Business)", config)).toBe(true);
  });
});

describe("MODEL_FIELDS", () => {
  it("has required fields defined", () => {
    expect(REQUIRED_MODEL_FIELDS.length).toBeGreaterThan(0);
    expect(REQUIRED_MODEL_FIELDS).toContain("deal_amount");
    expect(REQUIRED_MODEL_FIELDS).toContain("deal_arr");
    expect(REQUIRED_MODEL_FIELDS).toContain("close_date");
    expect(REQUIRED_MODEL_FIELDS).toContain("deal_stage");
    expect(REQUIRED_MODEL_FIELDS).toContain("pipeline");
  });

  it("has all field keys matching the object", () => {
    expect(MODEL_FIELD_KEYS.length).toBe(Object.keys(MODEL_FIELDS).length);
  });

  it("each field has required properties", () => {
    for (const key of MODEL_FIELD_KEYS) {
      const field = MODEL_FIELDS[key];
      expect(field.label).toBeTruthy();
      expect(field.objectType).toBeTruthy();
      expect(typeof field.required).toBe("boolean");
    }
  });
});
