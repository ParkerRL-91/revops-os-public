/**
 * Onboarding State Management
 *
 * Tracks onboarding progress in org's orgConfig JSONB field, keyed per user
 * (orgConfig.onboarding.byUser[userId]) so each teammate sees their own
 * progress instead of one user's completion hiding onboarding for everyone
 * else in the org. Orgs that completed onboarding before this change carry
 * a legacy org-wide record (orgConfig.onboarding, no byUser key) that is
 * treated as already-completed for every existing user — see
 * getUserOnboardingState.
 */

// ─── Types ──────────────────────────────────────────────────────

export type OnboardingStep =
  | "welcome"
  | "connect-hubspot"
  | "configure-pipeline"
  | "select-metrics"
  | "done";

export interface OnboardingState {
  completedSteps: OnboardingStep[];
  currentStep: OnboardingStep;
  startedAt: string;
  completedAt: string | null;
  skippedSteps: OnboardingStep[];
  // Set when the user explicitly dismisses the whole wizard ("Skip setup").
  // A dismissed org is never auto-redirected into onboarding again, but the
  // wizard stays reachable from the sidebar for re-entry.
  dismissedAt?: string | null;
  // Set when the user chooses "Don't show again" on the first-run get started window.
  gettingStartedDismissedAt?: string | null;
}

export const ONBOARDING_STEPS: OnboardingStep[] = [
  "welcome",
  "connect-hubspot",
  "configure-pipeline",
  "select-metrics",
  "done",
];

export const STEP_LABELS: Record<OnboardingStep, string> = {
  "welcome": "Welcome",
  "connect-hubspot": "Connect HubSpot",
  "configure-pipeline": "Configure Pipeline",
  "select-metrics": "Select Metrics",
  "done": "Ready!",
};

// ─── State Helpers ──────────────────────────────────────────────

export function createInitialState(): OnboardingState {
  return {
    completedSteps: [],
    currentStep: "welcome",
    startedAt: new Date().toISOString(),
    completedAt: null,
    skippedSteps: [],
  };
}

export function getNextStep(current: OnboardingStep): OnboardingStep {
  const idx = ONBOARDING_STEPS.indexOf(current);
  if (idx < 0 || idx >= ONBOARDING_STEPS.length - 1) return "done";
  return ONBOARDING_STEPS[idx + 1];
}

export function getStepIndex(step: OnboardingStep): number {
  return ONBOARDING_STEPS.indexOf(step);
}

export function getCompletionPercent(state: OnboardingState): number {
  // Exclude "done" from total — it's not a real step
  const totalSteps = ONBOARDING_STEPS.length - 1;
  const completed = state.completedSteps.length;
  return Math.round((completed / totalSteps) * 100);
}

export function isOnboardingComplete(state: OnboardingState): boolean {
  return state.completedAt !== null || state.currentStep === "done";
}

export function completeStep(state: OnboardingState, step: OnboardingStep): OnboardingState {
  const completedSteps = state.completedSteps.includes(step)
    ? state.completedSteps
    : [...state.completedSteps, step];

  // A revisited earlier step keeps the user's place, so finishing it again never reopens a finished setup.
  if (getStepIndex(state.currentStep) > getStepIndex(step)) {
    return { ...state, completedSteps, skippedSteps: state.skippedSteps.filter((s) => s !== step) };
  }

  const nextStep = getNextStep(step);
  const isComplete = nextStep === "done";

  return {
    ...state,
    completedSteps,
    currentStep: nextStep,
    completedAt: isComplete ? new Date().toISOString() : null,
  };
}

export function dismissOnboarding(state: OnboardingState): OnboardingState {
  return {
    ...state,
    dismissedAt: state.dismissedAt ?? new Date().toISOString(),
  };
}

export function dismissGettingStarted(state: OnboardingState): OnboardingState {
  return {
    ...state,
    gettingStartedDismissedAt: state.gettingStartedDismissedAt ?? new Date().toISOString(),
  };
}

/**
 * Decide whether a user landing on the app root should be routed into the
 * onboarding wizard. New orgs get guided setup once; completed or explicitly
 * dismissed orgs go straight to the app and never loop back.
 */
export function shouldRedirectToOnboarding(state: OnboardingState): boolean {
  if (isOnboardingComplete(state)) return false;
  if (state.dismissedAt) return false;
  return true;
}

export function skipStep(state: OnboardingState, step: OnboardingStep): OnboardingState {
  // Skipping a revisited earlier step changes nothing: it neither un-completes it nor moves the user back.
  if (getStepIndex(state.currentStep) > getStepIndex(step)) return state;
  const skippedSteps = state.skippedSteps.includes(step)
    ? state.skippedSteps
    : [...state.skippedSteps, step];

  return {
    ...state,
    skippedSteps,
    currentStep: getNextStep(step),
  };
}

// ─── Per-User Onboarding Config ──────────────────────

/**
 * Shape of org_config.onboarding once per-user tracking is in place.
 * A legacy older record is a bare OnboardingState (no byUser key)
 * OnboardingConfig is a superset so old rows still parse.
 */
export interface OnboardingConfig extends Partial<OnboardingState> {
  byUser?: Record<string, OnboardingState>;
}

/**
 * Resolve the OnboardingState for a specific user from the org's stored
 * onboarding config, honoring legacy org-wide completions.
 *
 * - If the user already has a per-user record, use it.
 * - Else if a legacy org-wide record exists (completedAt set or
 *   currentStep === "done"), treat this user as already completed
 *   existing orgs shouldn't have every teammate re-run onboarding.
 * - Else start fresh for this user.
 */
export function getUserOnboardingState(
  config: OnboardingConfig | null | undefined,
  userId: string
): OnboardingState {
  const existing = config?.byUser?.[userId];
  if (existing) return existing;

  const legacy = config as OnboardingState | undefined;
  if (legacy && (legacy.completedAt || legacy.currentStep === "done")) {
    return {
      ...legacy,
      startedAt: legacy.startedAt ?? new Date().toISOString(),
    };
  }

  return createInitialState();
}

/**
 * Merge an updated per-user OnboardingState back into the org's onboarding
 * config, preserving other users' records and any legacy org-wide fields.
 */
export function setUserOnboardingState(
  config: OnboardingConfig | null | undefined,
  userId: string,
  state: OnboardingState
): OnboardingConfig {
  return {
    ...(config ?? {}),
    byUser: {
      ...(config?.byUser ?? {}),
      [userId]: state,
    },
  };
}
