"use client";

import { Suspense, useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useScenarioStore } from "@/lib/forecast/scenario-store";
import { ScenarioSetupWizard } from "@/components/forecast/scenario-setup-wizard";
import { ScenarioSetupHint } from "@/components/forecast/scenario-setup-hint";
import { Plus, ChevronDown, RefreshCw, AlertCircle, BarChart3, FlaskConical, Lock } from "lucide-react";

type ForecastMode = "forecast" | "scenarios";

const FORECAST_TABS = [
  { href: "/forecast", label: "Summary" },
  { href: "/forecast/submissions", label: "Submissions" },
  { href: "/forecast/hierarchy", label: "Team View" },
  { href: "/forecast/trending", label: "Trending" },
  { href: "/forecast/accuracy", label: "Accuracy" },
  { href: "/forecast/field-mapping", label: "Field Mapping" },
];

const SCENARIO_TABS = [
  { href: "/forecast", label: "Summary" },
  { href: "/forecast/assumptions", label: "Assumptions" },
  { href: "/forecast/staffing", label: "Staffing" },
  { href: "/forecast/cash", label: "Cash" },
  { href: "/forecast/compare", label: "Compare" },
  { href: "/forecast/field-mapping", label: "Field Mapping" },
];

function ForecastLayoutInner({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    scenarios,
    activeScenarioId,
    loading,
    fetchScenarios,
    setActiveScenario,
    openSetupWizard,
  } = useScenarioStore();

  // Mode from URL param, default to "forecast"
  const modeParam = searchParams.get("mode");
  const mode: ForecastMode =
    modeParam === "scenarios" ? "scenarios" : "forecast";

  const [showScenarioPicker, setShowScenarioPicker] = useState(false);
  const [computing, setComputing] = useState(false);

  useEffect(() => {
    fetchScenarios();
  }, [fetchScenarios]);

  const activeScenario = scenarios.find((s) => s.id === activeScenarioId);
  const tabs = mode === "scenarios" ? SCENARIO_TABS : FORECAST_TABS;

  const setMode = useCallback(
    (newMode: ForecastMode) => {
      const params = new URLSearchParams(searchParams.toString());
      if (newMode === "forecast") {
        params.delete("mode");
      } else {
        params.set("mode", newMode);
      }
      const qs = params.toString();
      // Navigate to the summary tab when switching modes to avoid landing on an invalid tab
      router.push(`/forecast${qs ? `?${qs}` : ""}`);
    },
    [router, searchParams]
  );

  // If the current pathname is a tab that doesn't exist in the active mode, redirect to summary
  useEffect(() => {
    if (pathname && pathname !== "/forecast") {
      const validHrefs = tabs.map((t) => t.href);
      const isValid = validHrefs.some(
        (href) => href === pathname || (href !== "/forecast" && pathname.startsWith(href))
      );
      if (!isValid) {
        const params = new URLSearchParams(searchParams.toString());
        const qs = params.toString();
        router.replace(`/forecast${qs ? `?${qs}` : ""}`);
      }
    }
  }, [pathname, tabs, router, searchParams]);

  const [computeError, setComputeError] = useState<string | null>(null);
  const [lockingSnapshot, setLockingSnapshot] = useState(false);

  const handleLockSnapshot = async () => {
    if (!activeScenarioId) return;
    const label = prompt("Snapshot label (e.g. \"Q3 Board Plan\"):", "");
    if (label === null) return;
    setLockingSnapshot(true);
    try {
      const res = await fetch(`/api/forecast/scenarios/${activeScenarioId}/snapshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: label || undefined }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || `Failed to lock snapshot (${res.status})`);
      }
    } catch (e) {
      console.error("Failed to lock snapshot:", e);
      alert("Network error while locking snapshot.");
    } finally {
      setLockingSnapshot(false);
      setShowScenarioPicker(false);
    }
  };

  const handleCompute = async () => {
    if (!activeScenarioId) return;
    setComputing(true);
    setComputeError(null);
    try {
      const res = await fetch(`/api/forecast/scenarios/${activeScenarioId}/compute`, {
        method: "POST",
      });
      if (res.ok) {
        window.dispatchEvent(new Event("forecast-recomputed"));
        await fetchScenarios(); // refresh lastComputedAt
      } else {
        const data = await res.json().catch(() => ({}));
        setComputeError(data.error || `Compute failed (${res.status})`);
      }
    } catch (e) {
      console.error("Compute failed:", e);
      setComputeError("Network error during computation.");
    } finally {
      setComputing(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header with mode toggle + scenario selector */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <h1 className="text-2xl font-bold text-foreground">Forecast Console</h1>

          {/* Mode toggle */}
          <div className="inline-flex rounded-lg border border-border p-0.5 bg-muted/40">
            <button
              onClick={() => setMode("forecast")}
              className={`flex items-center gap-1.5 px-3 py-1 text-sm font-medium rounded-md transition-colors ${
                mode === "forecast"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-foreground-secondary hover:text-foreground"
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" />
              Forecast
            </button>
            <button
              onClick={() => setMode("scenarios")}
              className={`flex items-center gap-1.5 px-3 py-1 text-sm font-medium rounded-md transition-colors ${
                mode === "scenarios"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-foreground-secondary hover:text-foreground"
              }`}
            >
              <FlaskConical className="h-3.5 w-3.5" />
              Scenarios
            </button>
          </div>

          {/* Mode context label */}
          {mode === "forecast" ? (
            <span className="text-xs text-foreground-muted">
              Live pipeline &amp; contracted revenue
            </span>
          ) : activeScenario?.lastComputedAt ? (
            <span className="text-xs text-foreground-muted">
              Last computed: {new Date(activeScenario.lastComputedAt).toLocaleString()}
            </span>
          ) : null}
        </div>

        {/* Scenario controls — only in Scenarios mode */}
        {mode === "scenarios" && (
          <div className="flex items-center gap-2">
            {/* Scenario selector */}
            <div className="relative">
              <button
                onClick={() => setShowScenarioPicker(!showScenarioPicker)}
                className="flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-sm font-medium shadow-sm hover:bg-surface-hover transition-colors"
              >
                <div
                  className={`h-2 w-2 rounded-full ${
                    activeScenario?.isBaseline ? "bg-accent" : "bg-foreground-muted"
                  }`}
                />
                {activeScenario?.name || "Select Scenario"}
                <ChevronDown className="h-3 w-3 text-foreground-muted" />
              </button>

              {showScenarioPicker && (
                <div className="absolute right-0 top-full mt-1 z-50 w-64 rounded-lg border border-border bg-surface-elevated shadow-lg">
                  <div className="p-1">
                    {scenarios
                      .filter((s) => s.status !== "archived")
                      .map((s) => (
                        <button
                          key={s.id}
                          onClick={() => {
                            setActiveScenario(s.id);
                            setShowScenarioPicker(false);
                          }}
                          className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-surface-hover transition-colors ${
                            s.id === activeScenarioId ? "bg-accent-light text-accent" : "text-foreground-secondary"
                          }`}
                        >
                          <div
                            className={`h-2 w-2 rounded-full shrink-0 ${
                              s.isBaseline ? "bg-accent" : "bg-foreground-muted"
                            }`}
                          />
                          <span className="flex-1 text-left truncate">{s.name}</span>
                          {s.isBaseline && (
                            <span className="text-[10px] text-accent font-medium">BASELINE</span>
                          )}
                        </button>
                      ))}
                  </div>
                  <div className="border-t border-border p-1">
                    <button
                      onClick={handleLockSnapshot}
                      disabled={!activeScenarioId || lockingSnapshot}
                      className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-foreground-secondary hover:bg-surface-hover transition-colors disabled:opacity-50"
                    >
                      <Lock className="h-3 w-3" />
                      {lockingSnapshot ? "Locking..." : "Lock as Plan Snapshot"}
                    </button>
                    <button
                      onClick={() => {
                        setShowScenarioPicker(false);
                        openSetupWizard(true);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-foreground-secondary hover:bg-surface-hover transition-colors"
                    >
                      <Plus className="h-3 w-3" />
                      New Scenario
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Recompute button */}
            <Button
              variant="outline"
              size="sm"
              onClick={handleCompute}
              disabled={computing || !activeScenarioId}
              className="gap-1.5"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${computing ? "animate-spin" : ""}`} />
              {computing ? "Computing..." : "Recompute"}
            </Button>
          </div>
        )}
      </div>

      {/* Tab navigation */}
      <div className="flex items-center gap-1 border-b border-border">
        {tabs.map((tab) => {
          const isActive =
            tab.href === "/forecast"
              ? pathname === "/forecast"
              : pathname?.startsWith(tab.href);

          // Preserve mode param in tab links
          const modeQs = mode === "scenarios" ? "?mode=scenarios" : "";
          const href = `${tab.href}${modeQs}`;

          return (
            <Link
              key={tab.href}
              href={href}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
                isActive
                  ? "border-accent text-accent"
                  : "border-transparent text-foreground-secondary hover:text-foreground hover:border-foreground-muted"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>

      {/* Compute error banner */}
      {computeError && (
        <div className="flex items-center gap-3 rounded-lg border border-danger bg-danger-muted/20 px-4 py-3">
          <AlertCircle className="h-5 w-5 text-danger shrink-0" />
          <div className="flex-1">
            <p className="text-sm font-medium text-danger">Forecast computation failed</p>
            <p className="text-xs text-foreground-secondary mt-0.5">{computeError}</p>
          </div>
          <button onClick={() => setComputeError(null)} className="text-foreground-muted hover:text-foreground">✕</button>
        </div>
      )}

      {/* No scenario state — only shown in Scenarios mode */}
      {mode === "scenarios" && !loading && scenarios.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <div className="h-14 w-14 rounded-full bg-accent-light flex items-center justify-center mb-4">
            <Plus className="h-7 w-7 text-accent" />
          </div>
          <h3 className="text-sm font-semibold text-foreground">Get Started</h3>
          <p className="mt-1 text-sm text-foreground-secondary max-w-sm">
            Create your first forecast scenario to start modeling revenue, ARR, and cash flow.
          </p>
          <Button className="mt-4 gap-2" onClick={() => openSetupWizard(true)}>
            <Plus className="h-4 w-4" />
            Create First Scenario
          </Button>
        </div>
      ) : (
        <>
          {mode === "scenarios" && activeScenarioId && <ScenarioSetupHint />}
          {children}
        </>
      )}

      <ScenarioSetupWizard />
    </div>
  );
}

// useSearchParams (read by ForecastLayoutInner and by the child pages it wraps)
// must sit under a Suspense boundary, or static prerender of every /forecast/*
// route bails out with the Next "missing-suspense-with-csr-bailout" error and
// fails `next build`. Wrapping the inner layout here provides that boundary for
// the whole subtree, matching the pattern pipeline/dashboards pages already use.
export default function ForecastLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Suspense fallback={null}>
      <ForecastLayoutInner>{children}</ForecastLayoutInner>
    </Suspense>
  );
}
