"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PartyPopper, LayoutDashboard, ArrowRight, Loader2, Settings, BarChart3, Target, TrendingUp, GitBranch, Bell } from "lucide-react";

const NEXT_STEPS = [
  {
    icon: Target,
    href: "/settings#quotas",
    title: "Set quarterly sales quotas for each rep",
    desc: "Team attainment and pacing stay blank until you enter a quota for every owner in Settings.",
  },
  {
    icon: GitBranch,
    href: "/forecast/field-mapping",
    title: "Map your HubSpot deal fields to forecast inputs",
    desc: "Tell the forecast engine which properties hold amount, close date, and stage so scenarios read the right data.",
  },
  {
    icon: TrendingUp,
    href: "/forecast",
    title: "Build your first forecast scenario",
    desc: "Create a baseline scenario to project pipeline coverage and quota attainment for the current quarter.",
  },
  {
    icon: Bell,
    href: "/alerts",
    title: "Create alert rules for pipeline and deal changes",
    desc: "Add rules so you are notified when deals slip, stall, or move stages instead of checking the pipeline manually.",
  },
];

export function DoneStep() {
  const router = useRouter();
  const [generating, setGenerating] = useState(false);

  const handleCreateDashboard = async () => {
    setGenerating(true);
    try {
      const res = await fetch("/api/setup/auto-dashboard", { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        if (data.dashboardId) {
          router.push(`/dashboards?id=${data.dashboardId}`);
          return;
        }
      }
    } catch {
      /* ignore — fall through to pipeline */
    }
    router.push("/pipeline");
  };

  return (
    <div className="text-center space-y-6">
      <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-green-500/10">
        <PartyPopper className="h-8 w-8 text-green-400" />
      </div>

      <div>
        <h2 className="text-xl font-semibold text-foreground">You&apos;re all set!</h2>
        <p className="mt-2 text-foreground-secondary">
          RevOps OS is configured and ready. Choose where to go next.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          {
            icon: LayoutDashboard,
            label: "Auto Dashboard",
            desc: "Generate a starter dashboard",
            action: handleCreateDashboard,
            primary: true,
          },
          {
            icon: BarChart3,
            label: "Pipeline",
            desc: "View your pipeline analytics",
            action: () => router.push("/pipeline"),
            primary: false,
          },
          {
            icon: Settings,
            label: "Settings",
            desc: "Fine-tune your configuration",
            action: () => router.push("/settings"),
            primary: false,
          },
        ].map((item) => (
          <button
            key={item.label}
            onClick={item.action}
            disabled={generating}
            className={
              item.primary
                ? "flex flex-col items-center gap-2 rounded-xl bg-accent p-4 text-white hover:bg-accent/90 transition-colors disabled:opacity-50"
                : "flex flex-col items-center gap-2 rounded-xl border border-border p-4 hover:bg-background-elevated transition-colors disabled:opacity-50"
            }
          >
            {generating && item.primary ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <item.icon className="h-5 w-5" />
            )}
            <span className="text-sm font-medium">{item.label}</span>
            <span className={`text-xs ${item.primary ? "text-white/70" : "text-foreground-secondary"}`}>
              {item.desc}
            </span>
          </button>
        ))}
      </div>

      <div className="space-y-3 text-left">
        <p className="text-sm font-medium text-foreground">
          Finish setting up the areas the wizard did not cover.
        </p>
        <div className="space-y-2">
          {NEXT_STEPS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="group flex items-start gap-3 rounded-xl border border-border p-3 hover:bg-background-elevated transition-colors"
            >
              <item.icon className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
              <div className="flex-1">
                <p className="text-sm font-medium text-foreground">{item.title}</p>
                <p className="text-xs text-foreground-secondary">{item.desc}</p>
              </div>
              <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-foreground-muted group-hover:text-foreground" />
            </Link>
          ))}
        </div>
      </div>

      <button
        onClick={() => router.push("/pipeline")}
        className="inline-flex items-center gap-2 text-sm text-foreground-secondary hover:text-foreground"
      >
        Go to Pipeline <ArrowRight className="h-4 w-4" />
      </button>
    </div>
  );
}
