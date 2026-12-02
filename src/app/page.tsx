import { NextResponse } from "next/server";
import { redirect } from "next/navigation";
import { withTenant } from "@/lib/auth/with-tenant";
import { client } from "@/lib/db";
import { landingFor } from "@/lib/navigation/context";
import { loadNavigationContext } from "@/lib/navigation/server";
import {
  getUserOnboardingState,
  shouldRedirectToOnboarding,
  type OnboardingConfig,
} from "@/lib/onboarding/state";

/**
 * App root. New orgs that haven't finished (or dismissed) onboarding are
 * routed into the wizard once; everyone else lands on their user type's landing page (the pipeline by default). The
 * onboarding lookup must never block the app — any failure falls through
 * to the default landing so a bad org_config or a transient DB error can't lock a
 * user out of the product.
 */
export default async function Home() {
  let goToOnboarding = false;
  let landing = "/pipeline";

  try {
    const ctx = await withTenant();
    if (!(ctx instanceof NextResponse)) {
      const rows = await client.unsafe(
        `SELECT org_config FROM organizations WHERE id = $1`,
        [ctx.orgId]
      );
      const orgConfig = (rows[0]?.org_config as Record<string, unknown> | null) ?? {};
      const onboardingConfig = orgConfig.onboarding as OnboardingConfig | undefined;
      const state = getUserOnboardingState(onboardingConfig, ctx.userId);
      goToOnboarding = shouldRedirectToOnboarding(state);
    }
  } catch {
    goToOnboarding = false;
  }

  try {
    const nav = await loadNavigationContext();
    if (nav) landing = landingFor(nav);
  } catch {
    landing = "/pipeline";
  }

  redirect(goToOnboarding ? "/onboarding" : landing);
}
