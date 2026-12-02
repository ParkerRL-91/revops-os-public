"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Check, ArrowRight, SkipForward, Zap, Settings, BarChart3, Rocket, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { ONBOARDING_STEPS, STEP_LABELS, getStepIndex, getCompletionPercent, type OnboardingStep, type OnboardingState } from "@/lib/onboarding/state";
import { ConnectHubSpotStep } from "@/components/onboarding/connect-hubspot-step";
import { PipelineConfigStep } from "@/components/onboarding/pipeline-config-step";
import { SelectMetricsStep } from "@/components/onboarding/select-metrics-step";
import { DoneStep } from "@/components/onboarding/done-step";

const STEP_ICONS: Record<OnboardingStep, React.ComponentType<{ className?: string }>> = {
  "welcome": Rocket,
  "connect-hubspot": Zap,
  "configure-pipeline": Settings,
  "select-metrics": BarChart3,
  "done": Check,
};

export default function OnboardingPage() {
  const [state, setState] = useState<OnboardingState | null>(null);
  const [loading, setLoading] = useState(true);
  // A step the user chose to revisit; null shows the state's current step.
  const [viewStep, setViewStep] = useState<OnboardingStep | null>(null);
  // Setup that was already finished when the page opened is revisited, not redirected away from.
  const [finishedOnOpen, setFinishedOnOpen] = useState(false);
  const router = useRouter();

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch("/api/onboarding");
      if (res.ok) {
        const data = await res.json();
        setState(data.state);
        setFinishedOnOpen(Boolean(data.completed));
      }
    } catch { /* ignore */ }
    setLoading(false);
  }, []);

  useEffect(() => { fetchState(); }, [fetchState]);

  const handleComplete = async (step: OnboardingStep) => {
    const res = await fetch("/api/onboarding", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "complete", step }),
    });
    if (res.ok) {
      const data = await res.json();
      setState(data.state);
      const revisiting = viewStep !== null;
      setViewStep(null);
      // First-time completion moves on to the app; a revisited step returns to the setup summary.
      if (data.completed && !revisiting && !finishedOnOpen) {
        // Small delay for animation
        setTimeout(() => router.push("/pipeline"), 1000);
      }
    }
  };

  const handleSkip = async (step: OnboardingStep) => {
    const res = await fetch("/api/onboarding", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "skip", step }),
    });
    if (res.ok) {
      const data = await res.json();
      setState(data.state);
      setViewStep(null);
    }
  };

  const handleDismiss = async () => {
    await fetch("/api/onboarding", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "dismiss" }),
    });
    router.push("/pipeline");
  };

  if (loading || !state) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-accent" />
      </div>
    );
  }

  const shownStep = viewStep ?? state.currentStep;
  const currentIdx = getStepIndex(state.currentStep);
  const percent = getCompletionPercent(state);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-8">
      <div className="w-full max-w-2xl space-y-8">
        {/* Header */}
        <div className="text-center">
          <h1 className="text-3xl font-bold text-foreground">Set up RevOps OS</h1>
          <p className="mt-2 text-foreground-secondary">
            Let&apos;s get your pipeline analytics running in minutes
          </p>
          <button
            onClick={() => router.push("/")}
            className="mt-3 mr-4 inline-flex items-center gap-1 text-sm font-medium text-accent hover:text-accent/80 transition-colors"
            data-testid="onboarding-back"
          >
            Back to RevOps OS
          </button>
          {state.currentStep !== "done" && (
            <button
              onClick={handleDismiss}
              className="mt-3 inline-flex items-center gap-1 text-sm text-foreground-muted hover:text-foreground-secondary transition-colors"
            >
              <SkipForward className="h-3.5 w-3.5" />
              Skip setup and go to the pipeline
            </button>
          )}
        </div>

        {/* Progress bar */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-foreground-secondary">
            <span>{percent}% complete</span>
            <span>Step {Math.min(currentIdx + 1, 4)} of 4</span>
          </div>
          <div className="h-2 w-full rounded-full bg-background-elevated">
            <div
              className="h-2 rounded-full bg-accent transition-all duration-500"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>

        {/* Step indicators */}
        <div className="flex items-center justify-between">
          {ONBOARDING_STEPS.filter((s) => s !== "done").map((step, i) => {
            const Icon = STEP_ICONS[step];
            const isCompleted = state.completedSteps.includes(step);
            const isCurrent = step === shownStep;
            const isSkipped = state.skippedSteps.includes(step);
            // Any step already reached can be opened again.
            const canOpen = isCompleted || isSkipped || step === state.currentStep;

            return (
              <div key={step} className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!canOpen}
                  onClick={() => setViewStep(step === state.currentStep ? null : step)}
                  aria-label={`Open the ${STEP_LABELS[step]} step`}
                  data-testid={`onboarding-step-${step}`}
                  className={cn(
                    "flex h-9 w-9 items-center justify-center rounded-full text-sm font-medium transition-colors enabled:cursor-pointer disabled:cursor-default",
                    isCompleted ? "bg-accent text-white" :
                    isSkipped ? "bg-amber-500/20 text-amber-400 border border-amber-500/30" :
                    isCurrent ? "border-2 border-accent text-accent" :
                    "bg-background-elevated text-foreground-secondary"
                  )}
                >
                  {isCompleted ? <Check className="h-4 w-4" /> : <Icon className="h-4 w-4" />}
                </button>
                <span className={cn(
                  "hidden text-xs font-medium sm:block",
                  (isCompleted || isCurrent) ? "text-foreground" : "text-foreground-secondary"
                )}>
                  {STEP_LABELS[step]}
                </span>
                {i < ONBOARDING_STEPS.length - 2 && (
                  <div className={cn(
                    "mx-2 h-px w-8",
                    isCompleted ? "bg-accent" : "bg-border"
                  )} />
                )}
              </div>
            );
          })}
        </div>

        {/* Step content */}
        <div className="rounded-2xl border border-border bg-background p-6">
          {shownStep === "welcome" && (
            <WelcomeStep onComplete={() => handleComplete("welcome")} />
          )}
          {shownStep === "connect-hubspot" && (
            <ConnectHubSpotStep
              onComplete={() => handleComplete("connect-hubspot")}
              onSkip={() => handleSkip("connect-hubspot")}
            />
          )}
          {shownStep === "configure-pipeline" && (
            <PipelineConfigStep
              onComplete={() => handleComplete("configure-pipeline")}
              onSkip={() => handleSkip("configure-pipeline")}
            />
          )}
          {shownStep === "select-metrics" && (
            <SelectMetricsStep
              onComplete={() => handleComplete("select-metrics")}
              onSkip={() => handleSkip("select-metrics")}
            />
          )}
          {shownStep === "done" && <DoneStep />}
        </div>
      </div>
    </div>
  );
}

// ─── Welcome Step ───────────────────────────────────────────────

function WelcomeStep({ onComplete }: { onComplete: () => void }) {
  return (
    <div className="text-center space-y-6">
      <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-accent/10">
        <Rocket className="h-8 w-8 text-accent" />
      </div>
      <div>
        <h2 className="text-xl font-semibold text-foreground">Welcome to RevOps OS</h2>
        <p className="mt-2 text-foreground-secondary">
          Your self-hosted RevOps platform. We&apos;ll guide you through connecting HubSpot,
          configuring your pipeline, and setting up your first dashboard.
        </p>
      </div>
      <div className="grid grid-cols-3 gap-4">
        {[
          { icon: Zap, label: "Connect", desc: "Link your HubSpot CRM" },
          { icon: Settings, label: "Configure", desc: "Set up your pipeline" },
          { icon: BarChart3, label: "Analyze", desc: "See instant insights" },
        ].map((item) => (
          <div key={item.label} className="rounded-xl border border-border bg-background-elevated p-4 text-center">
            <item.icon className="h-5 w-5 text-accent mx-auto mb-2" />
            <p className="text-sm font-medium text-foreground">{item.label}</p>
            <p className="text-xs text-foreground-secondary">{item.desc}</p>
          </div>
        ))}
      </div>
      <button
        onClick={onComplete}
        className="inline-flex items-center gap-2 rounded-xl bg-accent px-6 py-3 text-sm font-medium text-white hover:bg-accent/90 transition-colors"
      >
        Get Started <ArrowRight className="h-4 w-4" />
      </button>
    </div>
  );
}
