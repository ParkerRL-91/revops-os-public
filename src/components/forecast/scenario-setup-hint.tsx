"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useScenarioStore } from "@/lib/forecast/scenario-store";
import { useScenarioSetup } from "@/hooks/use-scenario-setup";
import { ListChecks, RefreshCw, ArrowRight, AlertTriangle } from "lucide-react";

/**
 * Inline guided-setup banner. Shown across every scenario tab while
 * the active scenario's setup is incomplete: it names the next step, explains
 * why it matters, and opens the wizard. Once the scenario is complete it shows a
 * recompute nudge only when its inputs changed since the last compute (stale),
 * otherwise it renders nothing. Reads the same backbone the wizard uses.
 */
export function ScenarioSetupHint() {
  const { activeScenarioId, openSetupWizard } = useScenarioStore();
  const { setup } = useScenarioSetup(activeScenarioId);
  const [recomputing, setRecomputing] = useState(false);

  if (!activeScenarioId || !setup) return null;
  if (setup.complete && !setup.stale) return null;

  const currentStep = setup.steps.find((s) => s.key === setup.currentStepKey) ?? null;

  const recompute = async () => {
    setRecomputing(true);
    try {
      const res = await fetch(`/api/forecast/scenarios/${activeScenarioId}/compute`, { method: "POST" });
      if (res.ok) window.dispatchEvent(new Event("forecast-recomputed"));
    } catch {
      /* the banner stays until a successful recompute clears staleness */
    } finally {
      setRecomputing(false);
    }
  };

  // Complete but stale: a focused recompute nudge.
  if (setup.complete && setup.stale) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3">
        <AlertTriangle className="h-5 w-5 shrink-0 text-warning" />
        <div className="flex-1">
          <p className="text-sm font-medium text-foreground">This scenario changed since it was last computed.</p>
          <p className="mt-0.5 text-xs text-foreground-secondary">
            The projections on these tabs reflect the previous inputs — recompute to bring them up to date.
          </p>
        </div>
        <Button size="sm" onClick={recompute} disabled={recomputing} className="gap-1.5">
          <RefreshCw className={`h-3.5 w-3.5 ${recomputing ? "animate-spin" : ""}`} />
          {recomputing ? "Recomputing…" : "Recompute"}
        </Button>
      </div>
    );
  }

  // Setup incomplete: progress + next step.
  return (
    <div className="rounded-lg border border-accent-muted bg-accent-light/30 px-4 py-3">
      <div className="flex items-center gap-3">
        <ListChecks className="h-5 w-5 shrink-0 text-accent" />
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium text-foreground">
              Finish setting up this scenario — step {setup.currentStepNumber} of {setup.totalSteps}
            </p>
            <span className="text-xs text-foreground-muted">
              {setup.doneCount}/{setup.totalSteps} done
            </span>
          </div>
          {currentStep && (
            <p className="mt-0.5 text-xs text-foreground-secondary">
              <span className="font-medium text-foreground-secondary">{currentStep.label}.</span> {currentStep.hint}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {currentStep && (
            <Link href={currentStep.href} className="text-xs font-medium text-accent hover:underline">
              Go to step
            </Link>
          )}
          <Button size="sm" onClick={() => openSetupWizard(false)} className="gap-1.5">
            Continue setup <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      {/* Progress bar */}
      <div className="mt-2.5 flex items-center gap-1.5">
        {setup.steps.map((s) => (
          <div
            key={s.key}
            className={`h-1 flex-1 rounded-full ${s.done ? "bg-accent" : "bg-border"}`}
            title={`${s.label}${s.done ? " — done" : ""}`}
          />
        ))}
      </div>
    </div>
  );
}
