import { describe, it, expect } from "vitest";
import { matchingRules, type AlertRule } from "./rule-dispatch";
import type { DetectedEvent } from "./event-detector";

function makeRule(overrides: Partial<AlertRule> = {}): AlertRule {
  return {
    id: "rule-1",
    enabled: true,
    channels: ["in_app"],
    config: {
      eventTypes: ["deal_stale"],
      severity: "warn_and_fail",
      cooldownMinutes: 60,
    },
    ...overrides,
  };
}

function makeEvent(overrides: Partial<DetectedEvent> = {}): DetectedEvent {
  return {
    eventType: "deal_stale",
    severity: "warning",
    entityType: "deals",
    entityId: "deal-1",
    title: "Stale Deal: Acme",
    details: {},
    ...overrides,
  };
}

describe("matchingRules", () => {
  it("matches a rule whose eventTypes include the event's type", () => {
    const rule = makeRule();
    const event = makeEvent();
    expect(matchingRules([rule], event)).toEqual([rule]);
  });

  it("does not match a rule for a different event type", () => {
    const rule = makeRule({ config: { eventTypes: ["deal_lost"], severity: "all" } });
    const event = makeEvent({ eventType: "deal_stale" });
    expect(matchingRules([rule], event)).toEqual([]);
  });

  it("matches when the rule covers multiple event types", () => {
    const rule = makeRule({ config: { eventTypes: ["deal_lost", "deal_stale"], severity: "all" } });
    expect(matchingRules([rule], makeEvent({ eventType: "deal_lost" }))).toEqual([rule]);
    expect(matchingRules([rule], makeEvent({ eventType: "deal_stale" }))).toEqual([rule]);
  });

  it("skips disabled rules", () => {
    const rule = makeRule({ enabled: false });
    expect(matchingRules([rule], makeEvent())).toEqual([]);
  });

  it("respects severity threshold 'fail' (error only)", () => {
    const rule = makeRule({ config: { eventTypes: ["deal_lost"], severity: "fail" } });
    expect(matchingRules([rule], makeEvent({ eventType: "deal_lost", severity: "warning" }))).toEqual([]);
    expect(matchingRules([rule], makeEvent({ eventType: "deal_lost", severity: "error" }))).toEqual([rule]);
  });

  it("respects severity threshold 'warn_and_fail' (warning or error)", () => {
    const rule = makeRule({ config: { eventTypes: ["deal_stale"], severity: "warn_and_fail" } });
    expect(matchingRules([rule], makeEvent({ severity: "info" }))).toEqual([]);
    expect(matchingRules([rule], makeEvent({ severity: "warning" }))).toEqual([rule]);
    expect(matchingRules([rule], makeEvent({ severity: "error" }))).toEqual([rule]);
  });

  it("severity threshold 'all' matches any severity", () => {
    const rule = makeRule({ config: { eventTypes: ["deal_new"], severity: "all" } });
    expect(matchingRules([rule], makeEvent({ eventType: "deal_new", severity: "info" }))).toEqual([rule]);
  });

  it("matches multiple rules independently", () => {
    const ruleA = makeRule({ id: "a", config: { eventTypes: ["deal_stale"], severity: "all" } });
    const ruleB = makeRule({ id: "b", config: { eventTypes: ["deal_stale"], severity: "fail" } });
    const event = makeEvent({ severity: "warning" });
    expect(matchingRules([ruleA, ruleB], event)).toEqual([ruleA]);
  });

  it("returns empty array when no rules provided", () => {
    expect(matchingRules([], makeEvent())).toEqual([]);
  });
});
