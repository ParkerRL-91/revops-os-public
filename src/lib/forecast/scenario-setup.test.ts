import { describe, it, expect } from "vitest";
import {
  computeScenarioSetupState,
  mergeTargets,
  nameProblems,
  storedKey,
  targetsForNewMarket,
  targetsForNewRole,
  uniqueKey,
  hasPositiveStaffing,
  SCENARIO_SETUP_STEPS,
  type ScenarioSetupInputs,
} from "./scenario-setup";

// A scenario that has been created, with segments/roles/assumptions seeded (the
// state immediately after POST /api/forecast/scenarios) but no staffing/outputs.
function seededScenario(
  overrides: Partial<ScenarioSetupInputs> = {}
): ScenarioSetupInputs {
  return {
    scenario: { id: "s1", lastComputedAt: null, updatedAt: "2026-01-01T00:00:00.000Z" },
    segmentCount: 2,
    roleCount: 3,
    assumptionCount: 2,
    staffing: [],
    hasOutputs: false,
    activeScenarioCount: 1,
    latestConfigChangeAt: null,
    ...overrides,
  };
}

function stepDone(state: ReturnType<typeof computeScenarioSetupState>, key: string) {
  return state.steps.find((s) => s.key === key)!.done;
}

describe("hasPositiveStaffing", () => {
  it("is false for no plans", () => {
    expect(hasPositiveStaffing([])).toBe(false);
  });
  it("is false when every month is zero", () => {
    expect(hasPositiveStaffing([{ headcountByMonth: { "2026-01": 0, "2026-02": 0 } }])).toBe(false);
  });
  it("is false for an empty headcount map", () => {
    expect(hasPositiveStaffing([{ headcountByMonth: {} }])).toBe(false);
  });
  it("is true when any month is positive", () => {
    expect(hasPositiveStaffing([{ headcountByMonth: { "2026-01": 0, "2026-03": 2 } }])).toBe(true);
  });
  it("ignores negative deltas (terminations) alone", () => {
    expect(hasPositiveStaffing([{ headcountByMonth: { "2026-01": -1 } }])).toBe(false);
  });
});

describe("computeScenarioSetupState", () => {
  it("exposes all five steps in order", () => {
    const s = computeScenarioSetupState(seededScenario());
    expect(s.steps.map((x) => x.key)).toEqual(
      SCENARIO_SETUP_STEPS.map((x) => x.key)
    );
    expect(s.totalSteps).toBe(5);
  });

  it("every step href carries ?mode=scenarios", () => {
    const s = computeScenarioSetupState(seededScenario());
    for (const step of s.steps) {
      expect(step.href).toContain("?mode=scenarios");
    }
  });

  it("no scenario → only create is pending, nothing complete", () => {
    const s = computeScenarioSetupState(
      seededScenario({ scenario: null, segmentCount: 0, roleCount: 0, assumptionCount: 0, activeScenarioCount: 0 })
    );
    expect(stepDone(s, "create")).toBe(false);
    expect(s.currentStepKey).toBe("create");
    expect(s.currentStepNumber).toBe(1);
    expect(s.complete).toBe(false);
    expect(s.doneCount).toBe(0);
  });

  it("seeded scenario with no staffing → next step is staffing (not assumptions)", () => {
    const s = computeScenarioSetupState(seededScenario());
    expect(stepDone(s, "create")).toBe(true);
    expect(stepDone(s, "assumptions")).toBe(true); // auto-seeded on create
    expect(stepDone(s, "staffing")).toBe(false);
    expect(s.currentStepKey).toBe("staffing");
    expect(s.currentStepNumber).toBe(3);
    expect(s.complete).toBe(false);
  });

  it("assumptions step is not done until segments, roles, and assumptions all exist", () => {
    const noSegments = computeScenarioSetupState(seededScenario({ segmentCount: 0 }));
    expect(stepDone(noSegments, "assumptions")).toBe(false);
    expect(noSegments.currentStepKey).toBe("assumptions");
  });

  it("staffing present but not computed → next step is compute, still incomplete", () => {
    const s = computeScenarioSetupState(
      seededScenario({ staffing: [{ headcountByMonth: { "2026-01": 2 } }] })
    );
    expect(stepDone(s, "staffing")).toBe(true);
    expect(stepDone(s, "compute")).toBe(false);
    expect(s.currentStepKey).toBe("compute");
    expect(s.complete).toBe(false);
  });

  it("computed with staffing → all gates done, complete true", () => {
    const s = computeScenarioSetupState(
      seededScenario({
        scenario: { id: "s1", lastComputedAt: "2026-02-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
        staffing: [{ headcountByMonth: { "2026-01": 2 } }],
        hasOutputs: true,
      })
    );
    expect(stepDone(s, "compute")).toBe(true);
    expect(s.complete).toBe(true);
  });

  it("compute step requires BOTH outputs and lastComputedAt", () => {
    const outputsButNoTimestamp = computeScenarioSetupState(
      seededScenario({ staffing: [{ headcountByMonth: { "2026-01": 2 } }], hasOutputs: true })
    );
    expect(stepDone(outputsButNoTimestamp, "compute")).toBe(false);

    const timestampButNoOutputs = computeScenarioSetupState(
      seededScenario({
        scenario: { id: "s1", lastComputedAt: "2026-02-01T00:00:00.000Z", updatedAt: null },
        staffing: [{ headcountByMonth: { "2026-01": 2 } }],
        hasOutputs: false,
      })
    );
    expect(stepDone(timestampButNoOutputs, "compute")).toBe(false);
  });

  it("compare step is done only with ≥2 non-archived scenarios", () => {
    const one = computeScenarioSetupState(seededScenario({ activeScenarioCount: 1 }));
    expect(stepDone(one, "compare")).toBe(false);
    const two = computeScenarioSetupState(seededScenario({ activeScenarioCount: 2 }));
    expect(stepDone(two, "compare")).toBe(true);
  });

  it("fully done scenario reports currentStepKey null and currentStepNumber = totalSteps", () => {
    const s = computeScenarioSetupState(
      seededScenario({
        scenario: { id: "s1", lastComputedAt: "2026-02-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
        staffing: [{ headcountByMonth: { "2026-01": 2 } }],
        hasOutputs: true,
        activeScenarioCount: 2,
      })
    );
    expect(s.doneCount).toBe(5);
    expect(s.currentStepKey).toBeNull();
    expect(s.currentStepNumber).toBe(5);
    expect(s.complete).toBe(true);
  });

  describe("staleness", () => {
    const computed = () =>
      seededScenario({
        scenario: { id: "s1", lastComputedAt: "2026-02-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
        staffing: [{ headcountByMonth: { "2026-01": 2 } }],
        hasOutputs: true,
      });

    it("is false when config changed before the last compute", () => {
      const s = computeScenarioSetupState({ ...computed(), latestConfigChangeAt: "2026-01-15T00:00:00.000Z" });
      expect(s.stale).toBe(false);
    });
    it("is true when config changed after the last compute", () => {
      const s = computeScenarioSetupState({ ...computed(), latestConfigChangeAt: "2026-02-05T00:00:00.000Z" });
      expect(s.stale).toBe(true);
    });
    it("is false when never computed", () => {
      const s = computeScenarioSetupState(seededScenario({ latestConfigChangeAt: "2026-05-05T00:00:00.000Z" }));
      expect(s.stale).toBe(false);
    });
    it("is false when there are no outputs even if a timestamp exists", () => {
      const s = computeScenarioSetupState({
        ...computed(),
        hasOutputs: false,
        latestConfigChangeAt: "2026-02-05T00:00:00.000Z",
      });
      expect(s.stale).toBe(false);
    });
  });
});

// ─── markets and roles added or renamed in the guide ─────

describe("guide markets and roles", () => {
  it("derives the key the routes store and never reuses a taken one", () => {
    expect(storedKey("North America East")).toBe("north_america_east");
    expect(uniqueKey("US", ["us", "row"], "market")).toBe("us_2");
    expect(uniqueKey("US", ["us", "us_2"], "market")).toBe("us_3");
    expect(uniqueKey("!!!", [], "market")).toBe("market");
    expect(uniqueKey("EMEA", ["us", "row"], "market")).toBe("emea");
  });

  it("blocks blank names and duplicate names regardless of case", () => {
    expect(nameProblems(["US", "  ", "us"], "market")).toEqual([
      "The market in row 2 needs a name.",
      'Two markets are named "us"; give each a different name.',
    ]);
    expect(nameProblems(["Account Executive", "SDR"], "role")).toEqual([]);
  });

  it("gives a new market each role's target from the first existing market", () => {
    const targets = [
      { roleKey: "account_executive", segmentKey: "us", dealsPerMonth: 1 },
      { roleKey: "sdr", segmentKey: "us", dealsPerMonth: 3 },
      { roleKey: "sdr", segmentKey: "row", dealsPerMonth: 5 },
    ];
    expect(targetsForNewMarket(targets, ["account_executive", "sdr", "customer_success"], "emea", "us")).toEqual([
      { roleKey: "account_executive", segmentKey: "emea", dealsPerMonth: 1 },
      { roleKey: "sdr", segmentKey: "emea", dealsPerMonth: 3 },
      { roleKey: "customer_success", segmentKey: "emea", dealsPerMonth: 0 },
    ]);
  });

  it("gives a new role the entered target in every market, replacing nothing else", () => {
    const added = targetsForNewRole(["us", "row"], "solutions_engineer", 2);
    expect(added).toEqual([
      { roleKey: "solutions_engineer", segmentKey: "us", dealsPerMonth: 2 },
      { roleKey: "solutions_engineer", segmentKey: "row", dealsPerMonth: 2 },
    ]);
    const existing = [{ roleKey: "sdr", segmentKey: "us", dealsPerMonth: 3 }];
    expect(mergeTargets(existing, added)).toEqual([...existing, ...added]);
    expect(mergeTargets([{ roleKey: "sdr", segmentKey: "us", dealsPerMonth: 3 }], [{ roleKey: "sdr", segmentKey: "us", dealsPerMonth: 4 }])).toEqual([
      { roleKey: "sdr", segmentKey: "us", dealsPerMonth: 4 },
    ]);
  });
});
