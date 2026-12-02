import { create } from "zustand";
import type { OnboardingStep } from "@/lib/onboarding/state";

export interface GetStartedStep {
  id: string;
  title: string;
  description: string;
  actionLabel: string;
  href: string;
  guideSlug: string;
  /** The onboarding wizard step that already records this one as finished, if any. */
  doneWhen?: OnboardingStep;
}

export const GET_STARTED_STEPS: GetStartedStep[] = [
  {
    id: "connect",
    title: "Connect HubSpot and run the first sync",
    description: "Every page reads a local copy of your HubSpot records, so nothing shows data until the first sync has finished.",
    actionLabel: "Open Integrations",
    href: "/settings#integrations",
    guideSlug: "getting-started",
    doneWhen: "connect-hubspot",
  },
  {
    id: "quotas",
    title: "Add team and rep quotas",
    description: "Pipeline coverage and quota attainment need a quota to divide by.",
    actionLabel: "Add a quota in Settings",
    href: "/settings#quotas",
    guideSlug: "team-and-goals",
  },
  {
    id: "pipeline",
    title: "Review the pipeline",
    description: "The Pipeline page shows weighted pipeline, risks and deal health for the deals you just synced.",
    actionLabel: "Open the Pipeline page",
    href: "/pipeline",
    guideSlug: "pipeline",
  },
  {
    id: "dashboards",
    title: "Set up a dashboard",
    description: "Start from the 1:1 Prep, Forecast Call or Board Pack preset, or build one from your own datasets.",
    actionLabel: "Open All dashboards",
    href: "/dashboards",
    guideSlug: "dashboards-and-reports",
  },
  {
    id: "alerts",
    title: "Create an alert rule",
    description: "Alert rules are opt-in, so nothing is sent to your team until you write one.",
    actionLabel: "Open the Alerts page",
    href: "/alerts",
    guideSlug: "automation-and-alerts",
  },
];

/** Lets the help index reopen the window that the dashboard layout mounts. */
export const useGetStartedStore = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export const GET_STARTED_SESSION_KEY = "revops-get-started-later";
