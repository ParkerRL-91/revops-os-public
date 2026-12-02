"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BookOpen, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { GET_STARTED_SESSION_KEY, GET_STARTED_STEPS, useGetStartedStore } from "@/lib/help/get-started";
import type { OnboardingState } from "@/lib/onboarding/state";
import { HelpGuideModal } from "./help-guide-modal";

function rememberForSession() {
  try {
    sessionStorage.setItem(GET_STARTED_SESSION_KEY, "1");
  } catch {
    // Storage can be blocked; the window then simply returns on the next page load.
  }
}

function snoozedThisSession(): boolean {
  try {
    return sessionStorage.getItem(GET_STARTED_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * The first-run "get started" window. Whether to show it comes from the same per-user onboarding
 * record that /onboarding writes (/api/onboarding); "Don't show again" adds to that record, and
 * "Not now" only hides it until the browser session ends.
 */
export function GetStartedDialog() {
  const open = useGetStartedStore((s) => s.open);
  const setOpen = useGetStartedStore((s) => s.setOpen);
  const [completed, setCompleted] = useState<string[]>([]);
  const [guideSlug, setGuideSlug] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/onboarding")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { state?: OnboardingState } | null) => {
        if (cancelled || !d?.state) return;
        setCompleted(d.state.completedSteps ?? []);
        if (!d.state.gettingStartedDismissedAt && !snoozedThisSession()) setOpen(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [setOpen]);

  const notNow = () => {
    rememberForSession();
    setOpen(false);
  };

  const dontShowAgain = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss-getting-started" }),
      });
      if (!res.ok) throw new Error("save failed");
      setOpen(false);
    } catch {
      setError("Your choice could not be saved, so the window will appear again. Try again, or choose Not now.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Dialog open={open && guideSlug === null} onOpenChange={(o) => !o && notNow()}>
        <DialogContent data-testid="get-started-dialog">
          <DialogHeader>
            <DialogTitle>Get started with RevOps OS</DialogTitle>
            <DialogDescription>
              These five steps set up the data and pages most people use first. Each step opens the real page, and each has a guide you can read without leaving this page.
            </DialogDescription>
          </DialogHeader>
          <ol className="space-y-3 overflow-y-auto px-5 py-4">
            {GET_STARTED_STEPS.map((step, i) => {
              const done = step.doneWhen !== undefined && completed.includes(step.doneWhen);
              return (
                <li key={step.id} className="rounded-lg border border-border p-3">
                  <div className="flex items-start gap-2">
                    {done ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="Done" /> : <span className="w-4 shrink-0 text-xs font-medium text-foreground-muted">{i + 1}</span>}
                    <div className="min-w-0 space-y-2">
                      <p className="text-sm font-medium text-foreground">{step.title}</p>
                      <p className="text-xs leading-relaxed text-foreground-secondary">{step.description}</p>
                      <div className="flex flex-wrap gap-2">
                        <Button asChild size="sm">
                          <Link href={step.href} onClick={notNow}>
                            {step.actionLabel}
                          </Link>
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => setGuideSlug(step.guideSlug)}>
                          <BookOpen className="mr-1.5 h-3.5 w-3.5" />
                          Show guide
                          <span className="sr-only">: {step.title}</span>
                        </Button>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          {error && (
            <p role="alert" className="px-5 pb-2 text-sm text-danger">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={notNow}>
              Not now
            </Button>
            <Button variant="outline" size="sm" onClick={dontShowAgain} disabled={saving}>
              Don&apos;t show again
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <HelpGuideModal slug={guideSlug} onClose={() => setGuideSlug(null)} />
    </>
  );
}
