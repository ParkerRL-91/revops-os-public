import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import {
  completeStep,
  skipStep,
  dismissOnboarding,
  dismissGettingStarted,
  getUserOnboardingState,
  setUserOnboardingState,
  type OnboardingStep,
  type OnboardingConfig,
} from "@/lib/onboarding/state";
import { readJson } from "@/lib/api/read-json";

/**
 * GET /api/onboarding — get current onboarding state for the calling user.
 *
 * Onboarding completion is tracked per user — completion is
 * stored in org_config.onboarding.byUser[userId] so a second user in the
 * same org still sees onboarding, and one user finishing it doesn't
 * complete it for everyone else. Orgs that completed onboarding before
 * this change (org-wide legacy record, no byUser key) are treated as
 * already-completed for every existing user.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const rows = await client.unsafe(
    `SELECT org_config FROM organizations WHERE id = $1`,
    [ctx.orgId]
  );
  const org = rows[0];
  if (!org) return NextResponse.json({ error: "Org not found" }, { status: 404 });

  const orgConfig = (org.org_config as Record<string, unknown> | null) ?? {};
  const onboardingConfig = orgConfig.onboarding as OnboardingConfig | undefined;
  const state = getUserOnboardingState(onboardingConfig, ctx.userId);

  return NextResponse.json({
    state,
    completed: state.completedAt !== null,
  });
}

/**
 * POST /api/onboarding — update onboarding state for the calling user.
 * Body: { action: "complete" | "skip", step: OnboardingStep } or
 * { action: "dismiss" | "dismiss-getting-started" }
 */
export async function POST(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const { action, step } = body as { action: string; step?: OnboardingStep };

  if (!action) {
    return NextResponse.json({ error: "action required" }, { status: 400 });
  }
  if ((action === "complete" || action === "skip") && !step) {
    return NextResponse.json({ error: "step required" }, { status: 400 });
  }

  const rows = await client.unsafe(
    `SELECT org_config FROM organizations WHERE id = $1`,
    [ctx.orgId]
  );
  const orgConfig = (rows[0]?.org_config as Record<string, unknown>) || {};
  const onboardingConfig = orgConfig.onboarding as OnboardingConfig | undefined;
  const currentState = getUserOnboardingState(onboardingConfig, ctx.userId);

  let newState;
  if (action === "complete") {
    newState = completeStep(currentState, step!);
  } else if (action === "skip") {
    newState = skipStep(currentState, step!);
  } else if (action === "dismiss") {
    newState = dismissOnboarding(currentState);
  } else if (action === "dismiss-getting-started") {
    newState = dismissGettingStarted(currentState);
  } else {
    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  }

  const updatedOnboardingConfig = setUserOnboardingState(onboardingConfig, ctx.userId, newState);
  const updatedOrgConfig = { ...orgConfig, onboarding: updatedOnboardingConfig };
  const isComplete = newState.completedAt !== null;

  await client.unsafe(
    `UPDATE organizations SET org_config = $1, onboarding_completed = onboarding_completed OR $2, updated_at = NOW() WHERE id = $3`,
    [JSON.stringify(updatedOrgConfig), isComplete, ctx.orgId]
  );

  return NextResponse.json({ state: newState, completed: isComplete });
}
