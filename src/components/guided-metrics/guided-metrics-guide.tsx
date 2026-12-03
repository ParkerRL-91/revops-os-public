"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, CheckCircle2, ExternalLink, LayoutDashboard, RefreshCw, Save, Search } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ErrorState } from "@/components/error-state";
import { fetchJson } from "@/lib/fetch-json";
import { DEFAULT_ORG_SETTINGS } from "@/lib/fiscal";
import { getTemplate } from "@/lib/guided-metrics/catalog";
import { paramsFor, reportTitle, resolveAnswers, windowsFor } from "@/lib/guided-metrics/build";
import { checkLinkedReadiness, checkReadiness } from "@/lib/guided-metrics/readiness";
import { linkedForGoal, questionsFor, searchMetrics, suggestMetrics } from "@/lib/guided-metrics/narrowing";
import { AREA_LABELS, BREAKDOWNS, GOALS, WINDOW_LABELS } from "@/lib/guided-metrics/vocabulary";
import { PARAMS } from "@/lib/guided-metrics/params";
import { addWidgetToDashboard, jsonOrThrow, persistAnswer, persistPlan } from "@/lib/guided-metrics/client";
import type { GuidedWidgetSpec } from "@/lib/guided-metrics/build";
import type { Answers, BreakdownId, GoalId, MetricReadiness, ParamId, ReadinessContext, ReadinessStatus, WindowId } from "@/lib/guided-metrics/types";
import { NotSure, QuestionField } from "./question-field";
import { ResultView, type GuidedResult } from "./result-view";

type Step = "goal" | "focus" | "view" | "window" | "pick" | "setup" | "done";
const STEP_ORDER: Step[] = ["goal", "focus", "view", "window", "pick", "setup"];
const STEP_LABELS: Record<Step, string> = {
  goal: "Your goal",
  focus: "Narrow it down",
  view: "How to see it",
  window: "Period",
  pick: "Pick a metric",
  setup: "Set up and save",
  done: "Saved",
};

const STATUS_BADGE: Record<ReadinessStatus, { label: string; variant: "success" | "warning" | "destructive" }> = {
  ready: { label: "Ready", variant: "success" },
  needs_answer: { label: "Needs a quick answer", variant: "warning" },
  unavailable: { label: "Unavailable", variant: "destructive" },
};

interface SavedOutcome {
  reportId: string | null;
  recipeId: string;
  dashboardId: string | null;
  title: string;
  runError: string | null;
  dashboardError: string | null;
}

export function GuidedMetricsGuide({ reportId, dashboardId: presetDashboardId, templateId: presetTemplate }: { reportId?: string | null; dashboardId?: string | null; templateId?: string | null }) {
  const [load, setLoad] = useState<{ status: "loading" | "error" | "ready"; ctx?: ReadinessContext; role?: string; error?: string }>({ status: "loading" });
  const [currency, setCurrency] = useState(DEFAULT_ORG_SETTINGS.defaultCurrency);
  const [step, setStep] = useState<Step>("goal");
  const [goal, setGoal] = useState<GoalId | null>(null);
  const [focus, setFocus] = useState<string | undefined>();
  const [view, setView] = useState<string | undefined>();
  const [windowChoice, setWindowChoice] = useState<WindowId | undefined>();
  const [query, setQuery] = useState("");
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Answers>({});
  const [editingReportId, setEditingReportId] = useState<string | null>(reportId ?? null);
  const [reportLoadError, setReportLoadError] = useState<string | null>(null);

  const loadContext = useCallback(() => {
    setLoad({ status: "loading" });
    fetchJson<{ context: ReadinessContext; role: string }>("/api/guided-metrics")
      .then((d) => setLoad({ status: "ready", ctx: d.context, role: d.role }))
      .catch((e: unknown) => setLoad({ status: "error", error: e instanceof Error ? e.message : "Could not check your data" }));
  }, []);

  useEffect(() => {
    loadContext();
    fetchJson<{ defaultCurrency?: string }>("/api/settings/org")
      .then((d) => d.defaultCurrency && setCurrency(d.defaultCurrency))
      .catch((e: unknown) => console.warn("Home currency unavailable; showing the default", e));
  }, [loadContext]);

  // Re-open a saved guided report at its answers.
  useEffect(() => {
    if (!reportId) return;
    fetchJson<{ report: { name: string; sourceType: string; chartConfig: { guided?: { templateId: string; answers: Answers } } | null } }>(`/api/reports/${reportId}`)
      .then(({ report }) => {
        const guided = report.chartConfig?.guided;
        if (report.sourceType !== "guided_metric" || !guided || !getTemplate(guided.templateId)) {
          setReportLoadError("This report was not built with Guided metrics, so it has no guided answers to edit.");
          setEditingReportId(null);
          return;
        }
        setTemplateId(guided.templateId);
        setAnswers(guided.answers ?? {});
        setSaveName(report.name);
        setStep("setup");
      })
      .catch((e: unknown) => {
        setEditingReportId(null);
        setReportLoadError(e instanceof Error ? e.message : "Could not open the report");
      });
  }, [reportId]);

  useEffect(() => {
    if (presetTemplate && getTemplate(presetTemplate) && !reportId) {
      setTemplateId(presetTemplate);
      setStep("setup");
    }
  }, [presetTemplate, reportId]);

  const ctx = load.ctx;
  const template = templateId ? getTemplate(templateId) ?? null : null;
  const readinessOf = useCallback((id: string, a: Answers = {}): MetricReadiness | null => {
    const t = getTemplate(id);
    return t && ctx ? checkReadiness(t, ctx, a) : null;
  }, [ctx]);
  const readiness = template && ctx ? checkReadiness(template, ctx, answers) : null;
  const resolved = template && ctx ? resolveAnswers(template, answers, ctx) : answers;
  // The questions a metric was missing stay in the quick-question card until the user
  // confirms them, so typing an answer does not move the field out from under them.
  const pendingNow: ParamId[] = (() => {
    if (!template || !readiness) return [];
    const b = (resolved.breakdown ?? template.breakdowns[0]) as BreakdownId;
    const st = readiness.breakdowns[b];
    const extra = st && !st.available && st.needs ? [st.needs] : [];
    return [...readiness.pendingParams, ...extra.filter((p) => !readiness.pendingParams.includes(p))];
  })();
  const [asking, setAsking] = useState<ParamId[]>([]);
  const pendingKey = pendingNow.join(",");
  useEffect(() => {
    if (!pendingKey) return;
    setAsking((a) => {
      const add = pendingKey.split(",").filter((p) => !a.includes(p as ParamId)) as ParamId[];
      return add.length > 0 ? [...a, ...add] : a;
    });
  }, [pendingKey]);

  // ─── Saving state ───────────────────────────────────────────────
  const [saveName, setSaveName] = useState("");
  const [saveReport, setSaveReport] = useState(true);
  const [addToDashboard, setAddToDashboard] = useState(Boolean(presetDashboardId));
  const [dashboards, setDashboards] = useState<{ id: string; name: string }[] | null>(null);
  const [dashboardsError, setDashboardsError] = useState<string | null>(null);
  const [targetDashboard, setTargetDashboard] = useState<string>(presetDashboardId ?? "new");
  const [newDashboardName, setNewDashboardName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedOutcome | null>(null);
  const [answerNotes, setAnswerNotes] = useState<Partial<Record<ParamId, { ok: boolean; text: string }>>>({});

  useEffect(() => {
    if (!addToDashboard || dashboards !== null) return;
    fetchJson<{ dashboards: { id: string; name: string }[] }>("/api/dashboards")
      .then((d) => setDashboards(d.dashboards.map((x) => ({ id: x.id, name: x.name }))))
      .catch((e: unknown) => setDashboardsError(e instanceof Error ? e.message : "Could not load dashboards"));
  }, [addToDashboard, dashboards]);

  // ─── Preview ─────────────────────────────────────────
  const [preview, setPreview] = useState<{ status: "idle" | "loading" | "ok" | "error"; result?: GuidedResult; error?: string }>({ status: "idle" });
  const previewKey = template && readiness?.status === "ready" ? JSON.stringify({ t: template.id, a: resolved }) : null;
  const previewSeq = useRef(0);
  const runPreview = useCallback(() => {
    if (!template || !previewKey) return;
    const seq = ++previewSeq.current;
    setPreview((p) => ({ status: "loading", result: p.result }));
    fetch("/api/guided-metrics/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ templateId: template.id, answers: JSON.parse(previewKey).a }) })
      .then((res) => jsonOrThrow<GuidedResult>(res, "The preview failed"))
      .then((result) => seq === previewSeq.current && setPreview({ status: "ok", result }))
      .catch((e: unknown) => seq === previewSeq.current && setPreview({ status: "error", error: e instanceof Error ? e.message : "The preview failed" }));
  }, [template, previewKey]);
  useEffect(() => {
    if (!previewKey) {
      setPreview({ status: "idle" });
      return;
    }
    const timer = setTimeout(runPreview, 350);
    return () => clearTimeout(timer);
  }, [previewKey, runPreview]);

  function setAnswer(param: ParamId | "window" | "breakdown", value: string) {
    setAnswers((a) => ({ ...a, [param]: value }));
    setSaved(null);
  }

  function chooseTemplate(id: string, breakdown?: BreakdownId, window?: WindowId) {
    setTemplateId(id);
    const next: Answers = {};
    if (breakdown) next.breakdown = breakdown;
    if (window) next.window = window;
    setAnswers(next);
    setAsking([]);
    setAnswerNotes({});
    setSaved(null);
    setSaveError(null);
    const t = getTemplate(id);
    setSaveName(t ? reportTitle(t, breakdown ?? t.breakdowns[0]) : "");
    setStep("setup");
  }

  async function confirmAnswers(params: ParamId[]) {
    const notes: Partial<Record<ParamId, { ok: boolean; text: string }>> = {};
    for (const p of params) {
      const value = answers[p];
      if (!value) continue;
      try {
        const plan = await persistAnswer(p, value, load.role);
        notes[p] = { ok: true, text: plan.save ? "Saved to your settings. Other reports will use it too." : plan.reason };
      } catch (e) {
        notes[p] = { ok: false, text: `Used for this report, but saving it to your settings failed: ${e instanceof Error ? e.message : "unknown error"}` };
      }
    }
    setAnswerNotes((n) => ({ ...n, ...notes }));
    setAsking((a) => a.filter((p) => !params.includes(p)));
  }

  async function handleSave() {
    if (!template) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch("/api/guided-metrics/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateId: template.id, answers: resolved, name: saveName, createReport: saveReport || Boolean(editingReportId), reportId: editingReportId ?? undefined }),
      });
      const body = await jsonOrThrow<{ reportId: string | null; recipeId: string; datasetId: string | null; title: string; runError: string | null; widget: GuidedWidgetSpec }>(res, "Saving failed");
      const outcome: SavedOutcome = { reportId: body.reportId, recipeId: body.recipeId, dashboardId: null, title: body.title, runError: body.runError, dashboardError: null };
      if (addToDashboard) {
        if (!body.datasetId) {
          outcome.dashboardError = `The metric was saved, but its first run failed, so it could not be added to a dashboard yet: ${body.runError ?? "unknown error"}`;
        } else {
          try {
            const { dashboardId } = await addWidgetToDashboard({
              dashboardId: targetDashboard === "new" ? null : targetDashboard,
              newDashboardName,
              spec: body.widget as GuidedWidgetSpec,
              datasetId: body.datasetId,
              title: body.title,
            });
            outcome.dashboardId = dashboardId;
          } catch (e) {
            outcome.dashboardError = e instanceof Error ? e.message : "Could not add the widget";
          }
        }
      }
      if (outcome.reportId) setEditingReportId(outcome.reportId);
      setSaved(outcome);
      setStep("done");
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "Saving failed");
    } finally {
      setSaving(false);
    }
  }

  // ─── Render ─────────────────────────────────────────────────────

  if (load.status === "loading") {
    return (
      <Card>
        <CardContent className="flex items-center justify-center gap-2 py-16 text-sm text-foreground-muted" data-testid="guided-loading">
          <RefreshCw className="h-4 w-4 animate-spin" /> Checking which metrics your data supports...
        </CardContent>
      </Card>
    );
  }
  if (load.status === "error" || !ctx) {
    return <ErrorState title="Could not check your data" message={load.error} onRetry={loadContext} />;
  }

  const stepIndex = step === "done" ? STEP_ORDER.length : STEP_ORDER.indexOf(step);
  const questions = goal ? questionsFor(goal) : [];
  const searchHits = query.trim().length >= 2 ? searchMetrics(query) : [];

  const progress = (
    <div className="space-y-2" data-testid="guided-progress">
      <div className="flex items-center justify-between text-xs text-foreground-secondary">
        <span>
          Step {Math.min(stepIndex + 1, STEP_ORDER.length)} of {STEP_ORDER.length}: {STEP_LABELS[step]}
        </span>
        {step !== "goal" && step !== "done" && (
          <button
            type="button"
            className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
            data-testid="guided-back"
            onClick={() => {
              if (step === "setup" && !goal) setStep("goal");
              else setStep(STEP_ORDER[Math.max(0, stepIndex - 1)]);
            }}
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back
          </button>
        )}
      </div>
      <div className="h-1.5 w-full rounded-full bg-background-tertiary">
        <div className="h-1.5 rounded-full bg-accent transition-all" style={{ width: `${(Math.min(stepIndex + 1, STEP_ORDER.length) / STEP_ORDER.length) * 100}%` }} />
      </div>
    </div>
  );

  const optionButton = (id: string, label: string, onClick: () => void, selected = false, hint?: string) => (
    <button
      key={id}
      type="button"
      onClick={onClick}
      data-testid={`guided-option-${id}`}
      className={`w-full rounded-lg border p-4 text-left transition-colors hover:border-accent hover:bg-accent-light/40 ${selected ? "border-accent bg-accent-light/40" : "border-border bg-surface"}`}
    >
      <span className="text-sm font-medium text-foreground">{label}</span>
      {hint && <span className="mt-1 block text-xs text-foreground-secondary">{hint}</span>}
    </button>
  );

  // Step: goal (with search as a shortcut)
  if (step === "goal") {
    return (
      <div className="space-y-6">
        {progress}
        {reportLoadError && <ErrorState compact title="Could not open that report" message={reportLoadError} />}
        <div>
          <h2 className="text-lg font-semibold text-foreground">What are you trying to understand?</h2>
          <p className="text-sm text-foreground-secondary">Pick the question closest to yours. We will ask two or three more, then suggest metrics your data can answer.</p>
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-foreground-muted" />
          <input
            className="w-full rounded-lg border border-border bg-surface py-2 pl-9 pr-3 text-sm"
            placeholder="Or search all metrics, for example: win rate by rep, NRR, missing close dates"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            data-testid="guided-search"
          />
        </div>
        {searchHits.length > 0 ? (
          <div className="grid gap-2" data-testid="guided-search-results">
            {searchHits.map((hit) => {
              const r = readinessOf(hit.templateId, { breakdown: hit.breakdown });
              return (
                <button
                  key={`${hit.templateId}:${hit.breakdown}`}
                  type="button"
                  onClick={() => chooseTemplate(hit.templateId, hit.breakdown)}
                  className="flex items-start justify-between gap-3 rounded-lg border border-border bg-surface p-3 text-left hover:border-accent"
                  data-testid="guided-search-hit"
                >
                  <span>
                    <span className="block text-sm font-medium text-foreground">{hit.title}</span>
                    <span className="block text-xs text-foreground-secondary">{hit.description}</span>
                  </span>
                  {r && <Badge variant={STATUS_BADGE[r.status].variant}>{STATUS_BADGE[r.status].label}</Badge>}
                </button>
              );
            })}
          </div>
        ) : query.trim().length >= 2 ? (
          <p className="text-sm text-foreground-secondary">No metric matches that search. Try a simpler word, or pick a goal below.</p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {GOALS.map((g) =>
            optionButton(g.id, g.label, () => {
              setGoal(g.id);
              setFocus(undefined);
              setView(undefined);
              setWindowChoice(undefined);
              setStep("focus");
            }, goal === g.id, g.hint)
          )}
        </div>
      </div>
    );
  }

  // Steps: the three narrowing questions
  if ((step === "focus" || step === "view" || step === "window") && goal) {
    const q = questions.find((x) => x.id === step)!;
    const next: Record<string, Step> = { focus: "view", view: "window", window: "pick" };
    const current = step === "focus" ? focus : step === "view" ? view : windowChoice;
    return (
      <div className="space-y-6">
        {progress}
        <div>
          <p className="text-xs text-foreground-muted">{GOALS.find((g) => g.id === goal)?.label}</p>
          <h2 className="text-lg font-semibold text-foreground">{q.question}</h2>
          {step === "window" && <p className="text-sm text-foreground-secondary">You can change this later. Some metrics look forward (renewals coming up) or have no period (data quality checks); they keep their own.</p>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {q.options.map((o) =>
            optionButton(o.id, o.label, () => {
              if (step === "focus") setFocus(o.id);
              else if (step === "view") setView(o.id);
              else setWindowChoice(o.id as WindowId);
              setStep(next[step]);
            }, current === o.id)
          )}
        </div>
        <Button variant="ghost" size="sm" onClick={() => setStep(next[step])} data-testid="guided-skip">
          Not sure, skip this question <ArrowRight className="ml-1 h-3.5 w-3.5" />
        </Button>
      </div>
    );
  }

  // Step: ranked suggestions with readiness
  if (step === "pick" && goal) {
    const suggestions = suggestMetrics({ goal, focus, view, window: windowChoice }, (id) => readinessOf(id)?.status ?? "unavailable");
    const linked = linkedForGoal(goal);
    return (
      <div className="space-y-6">
        {progress}
        <div>
          <h2 className="text-lg font-semibold text-foreground">Here is what we suggest</h2>
          <p className="text-sm text-foreground-secondary">Ready metrics run on your data now. Some need one quick answer first. Unavailable ones say what to connect or sync.</p>
        </div>
        <div className="grid gap-3" data-testid="guided-suggestions">
          {suggestions.map((s) => {
            const t = getTemplate(s.templateId)!;
            const r = readinessOf(s.templateId, { breakdown: s.breakdown, window: s.window });
            const status = r?.status ?? s.status;
            return (
              <Card key={s.templateId} data-testid="guided-suggestion">
                <CardContent className="space-y-2 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-foreground">{reportTitle(t, s.breakdown)}</p>
                      <p className="text-xs text-foreground-secondary">{t.description}</p>
                      <p className="mt-1 text-[11px] text-foreground-muted">{AREA_LABELS[t.area]} · {t.windowKind === "none" ? "Current data" : WINDOW_LABELS[s.window]}</p>
                    </div>
                    <Badge variant={STATUS_BADGE[status].variant} data-testid="guided-status">{STATUS_BADGE[status].label}</Badge>
                  </div>
                  {status === "unavailable" && r && (
                    <div className="rounded-md bg-danger-muted/40 p-2 text-xs text-foreground-secondary">
                      {r.reasons.map((reason) => (
                        <p key={reason}>{reason}</p>
                      ))}
                      {r.fix && (
                        <Link href={r.fix.href} className="mt-1 inline-flex items-center gap-1 font-medium text-accent hover:underline">
                          {r.fix.label} <ExternalLink className="h-3 w-3" />
                        </Link>
                      )}
                    </div>
                  )}
                  {status === "needs_answer" && r && (
                    <p className="text-xs text-foreground-secondary">We need to ask: {r.pendingParams.map((p) => PARAMS[p].question).join(" ")}</p>
                  )}
                  <NotSure text={t.help} testId={`guided-help-${t.id}`} />
                  <div>
                    <Button size="sm" variant={status === "unavailable" ? "outline" : "default"} disabled={status === "unavailable"} onClick={() => chooseTemplate(s.templateId, s.breakdown, s.window)} data-testid={`guided-choose-${t.id}`}>
                      {status === "needs_answer" ? "Answer and continue" : "Use this metric"}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
        {linked.length > 0 && (
          <div className="space-y-2" data-testid="guided-linked">
            <p className="text-sm font-medium text-foreground">Also answered on other pages</p>
            {linked.map((m) => {
              const lr = checkLinkedReadiness(m, ctx);
              return (
                <div key={m.id} className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
                  <div>
                    <p className="text-sm font-medium text-foreground">{m.name}</p>
                    <p className="text-xs text-foreground-secondary">{m.description} {m.help}</p>
                    {lr.reason && <p className="mt-1 text-xs text-foreground-secondary">{lr.reason}</p>}
                  </div>
                  <Link href={lr.status === "ready" ? m.href : lr.fix?.href ?? m.href} className="shrink-0 text-xs font-medium text-accent hover:underline">
                    {lr.status === "ready" ? `Open ${m.pageLabel}` : lr.fix?.label ?? "Open"}
                  </Link>
                </div>
              );
            })}
          </div>
        )}
        <p className="text-xs text-foreground-secondary">
          Not what you need? <button type="button" className="font-medium text-accent hover:underline" onClick={() => setStep("goal")}>Search all metrics</button>
        </p>
      </div>
    );
  }

  // Step: done
  if (step === "done" && saved) {
    return (
      <div className="space-y-6" data-testid="guided-done">
        {progress}
        <Card>
          <CardContent className="space-y-3 p-6">
            <p className="flex items-center gap-2 text-lg font-semibold text-foreground">
              <CheckCircle2 className="h-5 w-5 text-success" /> {saved.title} is saved
            </p>
            {saved.runError && <ErrorState compact title="Saved, but the first run failed" message={saved.runError} />}
            {saved.dashboardError && <ErrorState compact title="Not added to the dashboard" message={saved.dashboardError} />}
            <div className="flex flex-wrap gap-2">
              {saved.reportId && (
                <Link href={`/reports?reportId=${saved.reportId}`}>
                  <Button size="sm" variant="outline" data-testid="guided-open-report">Open the report</Button>
                </Link>
              )}
              {saved.dashboardId && (
                <Link href={`/dashboards?dashboardId=${saved.dashboardId}`}>
                  <Button size="sm" variant="outline" data-testid="guided-open-dashboard">
                    <LayoutDashboard className="mr-1 h-3.5 w-3.5" /> Open the dashboard
                  </Button>
                </Link>
              )}
              <Button size="sm" variant="ghost" onClick={() => setStep("setup")}>Keep editing</Button>
              <Button size="sm" variant="ghost" onClick={() => { setTemplateId(null); setEditingReportId(null); setStep("goal"); }}>Start another</Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Step: setup (answers, adjust, preview, save)
  if (!template || !readiness) {
    return (
      <div className="space-y-4">
        {progress}
        <Button variant="outline" size="sm" onClick={() => setStep("goal")}>Choose a metric</Button>
      </div>
    );
  }

  const breakdown = (resolved.breakdown ?? template.breakdowns[0]) as BreakdownId;
  const breakdownState = readiness.breakdowns[breakdown];
  const windows = windowsFor(template);
  const mustAnswer = [...asking, ...pendingNow.filter((p) => !asking.includes(p))];
  const definitionParams = paramsFor(template, breakdown).filter((p) => !mustAnswer.includes(p));
  const canSaveRole = load.role === "admin" || load.role === "manager";
  const ready = readiness.status === "ready" && (!breakdownState || breakdownState.available);

  return (
    <div className="space-y-6" data-testid="guided-setup">
      {progress}
      <div>
        <p className="text-xs text-foreground-muted">{AREA_LABELS[template.area]}{editingReportId ? " · Editing a saved report" : ""}</p>
        <h2 className="text-lg font-semibold text-foreground">{reportTitle(template, breakdown)}</h2>
        <p className="text-sm text-foreground-secondary">{template.description}</p>
        <NotSure text={template.help} testId="guided-metric-help" />
      </div>

      {readiness.status === "unavailable" && (
        <Card className="border-danger">
          <CardContent className="space-y-1 p-4 text-sm" data-testid="guided-unavailable">
            <p className="font-medium text-foreground">This metric cannot run on your data yet.</p>
            {readiness.reasons.map((r) => (
              <p key={r} className="text-foreground-secondary">{r}</p>
            ))}
            {readiness.fix && (
              <Link href={readiness.fix.href} className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
                {readiness.fix.label} <ExternalLink className="h-3 w-3" />
              </Link>
            )}
          </CardContent>
        </Card>
      )}

      {mustAnswer.length > 0 && readiness.status !== "unavailable" && (
        <Card className="border-warning">
          <CardContent className="space-y-4 p-4" data-testid="guided-needs-answer">
            <p className="text-sm font-medium text-foreground">One quick question before this can run</p>
            {mustAnswer.map((p) => {
              const plan = persistPlan(p, load.role);
              return (
                <div key={p}>
                  <QuestionField param={p} value={answers[p]} answers={resolved} ctx={ctx} onChange={(v) => setAnswer(p, v)} />
                  <p className="mt-1 text-[11px] text-foreground-muted">{plan.save ? plan.label : plan.reason}</p>
                </div>
              );
            })}
            <Button size="sm" onClick={() => confirmAnswers(mustAnswer)} disabled={mustAnswer.some((p) => !answers[p])} data-testid="guided-confirm-answers">
              Use these answers
            </Button>
          </CardContent>
        </Card>
      )}

      {Object.entries(answerNotes).length > 0 && (
        <div className="space-y-1 text-xs" data-testid="guided-answer-notes">
          {Object.entries(answerNotes).map(([p, note]) => (
            <p key={p} className={note!.ok ? "text-foreground-secondary" : "text-danger"}>
              {PARAMS[p as ParamId].question} {note!.text}
            </p>
          ))}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <Card>
          <CardContent className="space-y-4 p-4" data-testid="guided-adjust">
            <p className="text-sm font-medium text-foreground">Adjust</p>
            <div>
              <label className="text-sm font-medium text-foreground" htmlFor="gm-breakdown">How to break it down</label>
              <select id="gm-breakdown" className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" value={breakdown} onChange={(e) => setAnswer("breakdown", e.target.value)} data-testid="gm-breakdown">
                {template.breakdowns.map((b) => {
                  const st = readiness.breakdowns[b];
                  return (
                    <option key={b} value={b} disabled={st ? !st.available && !st.needs : false}>
                      {BREAKDOWNS[b].label}
                      {st && !st.available ? (st.needs ? " (needs an answer)" : " (unavailable)") : ""}
                    </option>
                  );
                })}
              </select>
              {breakdownState && !breakdownState.available && !breakdownState.needs && <p className="mt-1 text-xs text-danger">{breakdownState.reason}</p>}
            </div>
            {windows.length > 0 && (
              <div>
                <label className="text-sm font-medium text-foreground" htmlFor="gm-window">Time window</label>
                <select id="gm-window" className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" value={resolved.window} onChange={(e) => setAnswer("window", e.target.value)} data-testid="gm-window">
                  {windows.map((w) => (
                    <option key={w} value={w}>{WINDOW_LABELS[w]}</option>
                  ))}
                </select>
              </div>
            )}
            {definitionParams.map((p) => (
              <QuestionField key={p} param={p} value={resolved[p]} answers={resolved} ctx={ctx} onChange={(v) => setAnswer(p, v)} />
            ))}
            {readiness.warnings.map((w) => (
              <p key={w} className="text-xs text-warning">{w}</p>
            ))}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardContent className="space-y-3 p-4">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium text-foreground">Preview</p>
                {ready && (
                  <Button size="sm" variant="ghost" onClick={runPreview} disabled={preview.status === "loading"} data-testid="guided-refresh-preview">
                    <RefreshCw className={`mr-1 h-3.5 w-3.5 ${preview.status === "loading" ? "animate-spin" : ""}`} /> Refresh
                  </Button>
                )}
              </div>
              {!ready ? (
                <p className="text-sm text-foreground-secondary">The preview appears once the questions above are answered.</p>
              ) : preview.status === "error" ? (
                <ErrorState compact title="The preview failed" message={preview.error} onRetry={runPreview} />
              ) : preview.result ? (
                <div className={preview.status === "loading" ? "opacity-60" : ""}>
                  <ResultView result={preview.result} currency={currency} pipelines={ctx.pipelines} />
                </div>
              ) : (
                <p className="flex items-center gap-2 text-sm text-foreground-muted"><RefreshCw className="h-4 w-4 animate-spin" /> Running the preview...</p>
              )}
              {preview.result && (
                <div className="rounded-md bg-background-secondary p-3 text-xs text-foreground-secondary" data-testid="guided-definition">
                  <p className="mb-1 font-medium text-foreground">How this is counted</p>
                  {preview.result.definition.map((d) => (
                    <p key={d}>{d}</p>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-3 p-4" data-testid="guided-save">
              <p className="text-sm font-medium text-foreground">{editingReportId ? "Save your changes" : "Save it"}</p>
              {!canSaveRole && <p className="text-xs text-foreground-secondary">Viewers can preview metrics. Ask a manager or admin to save this as a report or dashboard widget.</p>}
              <div>
                <label className="text-sm text-foreground" htmlFor="gm-name">Name</label>
                <input id="gm-name" className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" value={saveName} onChange={(e) => setSaveName(e.target.value)} placeholder={reportTitle(template, breakdown)} data-testid="gm-name" />
              </div>
              {!editingReportId && (
                <label className="flex items-center gap-2 text-sm text-foreground">
                  <input type="checkbox" checked={saveReport} onChange={(e) => setSaveReport(e.target.checked)} data-testid="gm-save-report" />
                  Save as a report in Reports
                </label>
              )}
              <label className="flex items-center gap-2 text-sm text-foreground">
                <input type="checkbox" checked={addToDashboard} onChange={(e) => setAddToDashboard(e.target.checked)} data-testid="gm-add-dashboard" />
                Add it to a dashboard
              </label>
              {addToDashboard && (
                <div className="space-y-2 pl-6">
                  {dashboardsError ? (
                    <ErrorState compact title="Could not load your dashboards" message={dashboardsError} onRetry={() => { setDashboardsError(null); setDashboards(null); }} />
                  ) : (
                    <select className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" value={targetDashboard} onChange={(e) => setTargetDashboard(e.target.value)} data-testid="gm-dashboard">
                      <option value="new">A new dashboard</option>
                      {(dashboards ?? []).map((d) => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                      ))}
                    </select>
                  )}
                  {targetDashboard === "new" && (
                    <input className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm" placeholder="New dashboard name" value={newDashboardName} onChange={(e) => setNewDashboardName(e.target.value)} data-testid="gm-new-dashboard" />
                  )}
                </div>
              )}
              {saveError && <ErrorState compact title="Not saved" message={saveError} />}
              <Button onClick={handleSave} disabled={!ready || saving || !canSaveRole || (!saveReport && !addToDashboard && !editingReportId)} data-testid="guided-save-button">
                {saving ? <RefreshCw className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />}
                {editingReportId ? "Save changes" : addToDashboard && saveReport ? "Save report and add to dashboard" : addToDashboard ? "Add to dashboard" : "Save report"}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
