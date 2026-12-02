import { describe, it, expect } from "vitest";
import {
  createInitialState,
  getNextStep,
  getStepIndex,
  getCompletionPercent,
  isOnboardingComplete,
  completeStep,
  skipStep,
  dismissOnboarding,
  dismissGettingStarted,
  shouldRedirectToOnboarding,
  getUserOnboardingState,
  setUserOnboardingState,
  ONBOARDING_STEPS,
  STEP_LABELS,
  type OnboardingState,
  type OnboardingConfig,
} from "./state";

describe("onboarding state", () => {
  // ─── createInitialState ────────────────────────────────────────

  it("creates initial state with welcome as current step", () => {
    const state = createInitialState();
    expect(state.currentStep).toBe("welcome");
    expect(state.completedSteps).toEqual([]);
    expect(state.skippedSteps).toEqual([]);
    expect(state.completedAt).toBeNull();
    expect(state.startedAt).toBeTruthy();
  });

  // ─── getNextStep ───────────────────────────────────────────────

  it("returns correct next step for each step", () => {
    expect(getNextStep("welcome")).toBe("connect-hubspot");
    expect(getNextStep("connect-hubspot")).toBe("configure-pipeline");
    expect(getNextStep("configure-pipeline")).toBe("select-metrics");
    expect(getNextStep("select-metrics")).toBe("done");
    expect(getNextStep("done")).toBe("done");
  });

  // ─── getStepIndex ──────────────────────────────────────────────

  it("returns correct index for each step", () => {
    expect(getStepIndex("welcome")).toBe(0);
    expect(getStepIndex("connect-hubspot")).toBe(1);
    expect(getStepIndex("configure-pipeline")).toBe(2);
    expect(getStepIndex("select-metrics")).toBe(3);
    expect(getStepIndex("done")).toBe(4);
  });

  // ─── getCompletionPercent ──────────────────────────────────────

  it("returns 0% for no completed steps", () => {
    const state = createInitialState();
    expect(getCompletionPercent(state)).toBe(0);
  });

  it("returns 25% for one completed step", () => {
    const state: OnboardingState = {
      ...createInitialState(),
      completedSteps: ["welcome"],
      currentStep: "connect-hubspot",
    };
    expect(getCompletionPercent(state)).toBe(25);
  });

  it("returns 100% for all steps completed", () => {
    const state: OnboardingState = {
      ...createInitialState(),
      completedSteps: ["welcome", "connect-hubspot", "configure-pipeline", "select-metrics"],
      currentStep: "done",
    };
    expect(getCompletionPercent(state)).toBe(100);
  });

  // ─── isOnboardingComplete ──────────────────────────────────────

  it("returns false for incomplete onboarding", () => {
    expect(isOnboardingComplete(createInitialState())).toBe(false);
  });

  it("returns true when completedAt is set", () => {
    const state: OnboardingState = {
      ...createInitialState(),
      completedAt: new Date().toISOString(),
    };
    expect(isOnboardingComplete(state)).toBe(true);
  });

  it("returns true when currentStep is done", () => {
    const state: OnboardingState = {
      ...createInitialState(),
      currentStep: "done",
    };
    expect(isOnboardingComplete(state)).toBe(true);
  });

  // ─── completeStep ──────────────────────────────────────────────

  it("advances to next step on completion", () => {
    const state = createInitialState();
    const next = completeStep(state, "welcome");
    expect(next.currentStep).toBe("connect-hubspot");
    expect(next.completedSteps).toContain("welcome");
    expect(next.completedAt).toBeNull();
  });

  it("does not duplicate completed steps", () => {
    const state: OnboardingState = {
      ...createInitialState(),
      completedSteps: ["welcome"],
      currentStep: "connect-hubspot",
    };
    const next = completeStep(state, "welcome");
    expect(next.completedSteps.filter((s) => s === "welcome")).toHaveLength(1);
  });

  it("sets completedAt on final step", () => {
    const state: OnboardingState = {
      ...createInitialState(),
      completedSteps: ["welcome", "connect-hubspot", "configure-pipeline"],
      currentStep: "select-metrics",
    };
    const next = completeStep(state, "select-metrics");
    expect(next.currentStep).toBe("done");
    expect(next.completedAt).toBeTruthy();
  });

  // ─── skipStep ──────────────────────────────────────────────────

  it("skips to next step without marking complete", () => {
    const state: OnboardingState = {
      ...createInitialState(),
      completedSteps: ["welcome"],
      currentStep: "connect-hubspot",
    };
    const next = skipStep(state, "connect-hubspot");
    expect(next.currentStep).toBe("configure-pipeline");
    expect(next.skippedSteps).toContain("connect-hubspot");
    expect(next.completedSteps).not.toContain("connect-hubspot");
  });

  it("does not duplicate skipped steps", () => {
    const state: OnboardingState = {
      ...createInitialState(),
      skippedSteps: ["connect-hubspot"],
      currentStep: "connect-hubspot",
    };
    const next = skipStep(state, "connect-hubspot");
    expect(next.skippedSteps.filter((s) => s === "connect-hubspot")).toHaveLength(1);
  });

  // ─── Revisiting a step (review) ────────────────────────

  it("completing a revisited step after setup keeps setup finished", () => {
    const done: OnboardingState = {
      ...createInitialState(),
      completedSteps: ["welcome", "connect-hubspot", "select-metrics"],
      skippedSteps: ["configure-pipeline"],
      currentStep: "done",
      completedAt: "2026-11-01T00:00:00.000Z",
    };
    const again = completeStep(done, "welcome");
    expect(again.currentStep).toBe("done");
    expect(again.completedAt).toBe("2026-11-01T00:00:00.000Z");
    const nowDone = completeStep(done, "configure-pipeline");
    expect(nowDone.completedSteps).toContain("configure-pipeline");
    expect(nowDone.skippedSteps).not.toContain("configure-pipeline");
    expect(nowDone.currentStep).toBe("done");
  });

  it("skipping a revisited completed step changes nothing", () => {
    const state: OnboardingState = {
      ...createInitialState(),
      completedSteps: ["welcome", "connect-hubspot", "configure-pipeline", "select-metrics"],
      currentStep: "done",
      completedAt: "2026-11-01T00:00:00.000Z",
    };
    expect(skipStep(state, "configure-pipeline")).toBe(state);
  });

  // ─── dismissOnboarding / shouldRedirectToOnboarding ──

  describe("wizard reachability redirect decision", () => {
    it("redirects a brand-new org that has not started onboarding", () => {
      expect(shouldRedirectToOnboarding(createInitialState())).toBe(true);
    });

    it("redirects an org mid-wizard (started but not complete or dismissed)", () => {
      const state = completeStep(createInitialState(), "welcome");
      expect(shouldRedirectToOnboarding(state)).toBe(true);
    });

    it("does not redirect an org that completed onboarding", () => {
      const state: OnboardingState = {
        ...createInitialState(),
        currentStep: "done",
        completedAt: new Date().toISOString(),
      };
      expect(shouldRedirectToOnboarding(state)).toBe(false);
    });

    it("does not redirect an org that explicitly dismissed the wizard", () => {
      const state = dismissOnboarding(createInitialState());
      expect(shouldRedirectToOnboarding(state)).toBe(false);
    });

    it("marks dismissedAt and is idempotent", () => {
      const first = dismissOnboarding(createInitialState());
      expect(first.dismissedAt).toBeTruthy();
      const second = dismissOnboarding(first);
      expect(second.dismissedAt).toBe(first.dismissedAt);
    });

    it("keeps completed and skipped step data intact when dismissing", () => {
      const partial = skipStep(completeStep(createInitialState(), "welcome"), "connect-hubspot");
      const dismissed = dismissOnboarding(partial);
      expect(dismissed.completedSteps).toContain("welcome");
      expect(dismissed.skippedSteps).toContain("connect-hubspot");
      expect(shouldRedirectToOnboarding(dismissed)).toBe(false);
    });
  });

  // ─── Constants ─────────────────────────────────────────────────

  it("has 5 onboarding steps", () => {
    expect(ONBOARDING_STEPS).toHaveLength(5);
    expect(ONBOARDING_STEPS[0]).toBe("welcome");
    expect(ONBOARDING_STEPS[4]).toBe("done");
  });

  it("has labels for all steps", () => {
    for (const step of ONBOARDING_STEPS) {
      expect(STEP_LABELS[step]).toBeTruthy();
    }
  });

  // ─── getUserOnboardingState / setUserOnboardingState ──

  describe("per-user onboarding state", () => {
    it("starts a fresh state for a user with no record and no legacy record", () => {
      const state = getUserOnboardingState(undefined, "user-1");
      expect(state.currentStep).toBe("welcome");
      expect(state.completedAt).toBeNull();
    });

    it("does not let one user's completion complete onboarding for another user in the same org", () => {
      // Regression fixture for org-wide keying meant any user
      // completing onboarding completed it for everyone. Here user-1
      // finishes; user-2 in the same org must still see a fresh state.
      let config: OnboardingConfig = {};
      const user1State = completeStep(
        completeStep(
          completeStep(completeStep(createInitialState(), "welcome"), "connect-hubspot"),
          "configure-pipeline"
        ),
        "select-metrics"
      );
      config = setUserOnboardingState(config, "user-1", user1State);

      const resolvedUser1 = getUserOnboardingState(config, "user-1");
      const resolvedUser2 = getUserOnboardingState(config, "user-2");

      expect(resolvedUser1.completedAt).toBeTruthy();
      expect(resolvedUser2.completedAt).toBeNull();
      expect(resolvedUser2.currentStep).toBe("welcome");
    });

    it("preserves other users' records when writing a new user's state", () => {
      let config: OnboardingConfig = {};
      config = setUserOnboardingState(config, "user-1", completeStep(createInitialState(), "welcome"));
      config = setUserOnboardingState(config, "user-2", createInitialState());

      expect(config.byUser?.["user-1"]?.completedSteps).toContain("welcome");
      expect(config.byUser?.["user-2"]?.completedSteps).toEqual([]);
    });

    it("treats a legacy org-wide completed record as already-completed for an existing user with no per-user record", () => {
      // Older orgs stored a single OnboardingState directly under
      // org_config.onboarding (no byUser key). Existing users in an org
      // that already finished onboarding shouldn't be forced through it
      // again just because per-user tracking is new.
      const legacyState: OnboardingState = {
        ...createInitialState(),
        completedSteps: ["welcome", "connect-hubspot", "configure-pipeline", "select-metrics"],
        currentStep: "done",
        completedAt: new Date().toISOString(),
      };
      const legacyConfig = legacyState as OnboardingConfig;

      const resolved = getUserOnboardingState(legacyConfig, "any-existing-user");
      expect(resolved.completedAt).toBeTruthy();
      expect(isOnboardingComplete(resolved)).toBe(true);
    });

    it("does not treat a legacy incomplete record as completed", () => {
      const legacyState: OnboardingState = {
        ...createInitialState(),
        completedSteps: ["welcome"],
        currentStep: "connect-hubspot",
      };
      const legacyConfig = legacyState as OnboardingConfig;

      const resolved = getUserOnboardingState(legacyConfig, "any-existing-user");
      expect(resolved.completedAt).toBeNull();
    });
  });

  it("records the get started dismissal once, per user, without touching other state", () => {
    const first = dismissGettingStarted(createInitialState());
    expect(first.gettingStartedDismissedAt).toBeTruthy();
    expect(first.dismissedAt).toBeUndefined();
    expect(dismissGettingStarted(first).gettingStartedDismissedAt).toBe(first.gettingStartedDismissedAt);
    const config = setUserOnboardingState(undefined, "u1", first);
    expect(getUserOnboardingState(config, "u2").gettingStartedDismissedAt).toBeUndefined();
    expect(getUserOnboardingState(config, "u1").gettingStartedDismissedAt).toBe(first.gettingStartedDismissedAt);
  });
});
