"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GuidedMetricsGuide } from "@/components/guided-metrics/guided-metrics-guide";

/**
 * Guided metrics: a plain-English, goal-first guide that narrows
 * to a metric, checks the org's data, and saves a report and/or a dashboard
 * widget. `?reportId=` re-opens a saved guided report at its answers;
 * `?dashboardId=` preselects the dashboard the widget goes on; `?template=`
 * opens one metric directly.
 */
function GuidedMetricsPageContent() {
  const params = useSearchParams();
  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex items-center gap-3">
        <Link href="/reports">
          <Button variant="ghost" size="sm" className="gap-1.5" data-testid="guided-to-reports">
            <ArrowLeft className="h-4 w-4" /> Reports
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-foreground">Guided metrics</h1>
          <p className="text-sm text-foreground-secondary">Tell us what you want to understand. We will find the right metric, check your data, and set it up with you.</p>
        </div>
      </div>
      <GuidedMetricsGuide reportId={params.get("reportId")} dashboardId={params.get("dashboardId")} templateId={params.get("template")} />
    </div>
  );
}

/** Suspense wrapper required because the content uses useSearchParams(). */
export default function GuidedMetricsPage() {
  return (
    <Suspense fallback={null}>
      <GuidedMetricsPageContent />
    </Suspense>
  );
}
