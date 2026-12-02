"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { resolveFieldLabel } from "@/lib/field-labels";
import { cn } from "@/lib/utils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  ShieldCheck,
  RefreshCw,
  Plus,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  AlertCircle,
  Info,
  X,
  Clock,
  Pause,
  Play,
  Power,
  Wrench,
  Bell,
  BellOff,
  ExternalLink,
  CheckCircle2,
} from "lucide-react";
import { checkCardStatus, SEVERITY_PRIORITY } from "@/lib/data-quality/card-status";

interface TrendPoint {
  date: string;
  score: number;
}

const HUBSPOT_OBJECT_PATH: Record<string, string> = {
  deals: "deal",
  contacts: "contact",
  companies: "company",
};

function hubspotRecordUrl(hubId: string, objectType: string, hubspotId: string): string | null {
  const path = HUBSPOT_OBJECT_PATH[objectType];
  if (!path || !hubId || !hubspotId) return null;
  return `https://app.hubspot.com/contacts/${hubId}/${path}/${hubspotId}`;
}

function Sparkline({
  data,
  width = 140,
  height = 36,
  color = "var(--color-accent, #6366f1)",
}: {
  data: TrendPoint[];
  width?: number;
  height?: number;
  color?: string;
}) {
  if (data.length < 2) return null;

  const scores = data.map((d) => d.score);
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const range = max - min || 1;
  const padding = 2;

  const points = data.map((d, i) => {
    const x = padding + (i / (data.length - 1)) * (width - padding * 2);
    const y = height - padding - ((d.score - min) / range) * (height - padding * 2);
    return `${x},${y}`;
  });

  const [lastX, lastY] = points[points.length - 1].split(",");

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible">
      <polyline
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points.join(" ")}
      />
      <circle cx={lastX} cy={lastY} r={2.5} fill={color} />
    </svg>
  );
}

interface FilterRule {
  field: string;
  operator: string;
  value: string;
}

interface CheckResult {
  checkId: string;
  name: string;
  description: string | null;
  category: string;
  objectType: string;
  severity: string;
  totalRecords: number;
  passed: number;
  failed: number;
  score: number;
  sampleRecords: { hubspotId: string; name: string }[];
}

interface RemediationRecord {
  hubspotId: string;
  name: string;
  objectType: string;
  field: string;
  currentValue: string | null;
  proposedValue: string;
}

interface Check {
  id: string;
  name: string;
  description: string | null;
  category: string;
  objectType: string;
  severity: string;
  builtIn: boolean;
  enabled: boolean;
  checkConfig: { type: string; check?: string };
  schedule: string | null;
  scheduleEnabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  alertConfig: { channels: string[]; severity: string; cooldownMinutes?: number } | null;
  latestResult: {
    totalRecords: number;
    passed: number;
    failed: number;
    score: number;
    sampleRecords: { hubspotId: string; name: string }[] | null;
    runAt: string;
  } | null;
}

const SCHEDULE_PRESETS = [
  { label: "Every hour", value: "0 * * * *" },
  { label: "Daily at 6 AM", value: "0 6 * * *" },
  { label: "Daily at midnight", value: "0 0 * * *" },
  { label: "Weekly (Monday 6 AM)", value: "0 6 * * 1" },
];

// Map of check keys to remediation IDs (mirrors src/lib/data-quality/remediations.ts)
const REMEDIATION_MAP: Record<string, { id: string; label: string }> = {
  deal_missing_close_date: { id: "fix_missing_close_date", label: "Set close date to create date" },
  deal_missing_owner: { id: "fix_missing_deal_owner", label: "Assign to default owner" },
  deal_missing_amount: { id: "fix_missing_amount", label: "Set amount to 0" },
  deal_missing_stage: { id: "fix_missing_stage", label: "Set to first stage" },
  deal_missing_pipeline: { id: "fix_missing_pipeline", label: "Set to default pipeline" },
  contact_missing_email: { id: "fix_missing_contact_email", label: "Flag for review" },
  deal_stale_open: { id: "fix_stale_deals", label: "Mark as stale" },
  contact_missing_lifecycle_stage: { id: "fix_missing_lifecycle_stage", label: "Set lifecycle stage" },
  deal_past_due_close_date: { id: "fix_past_close_date_open", label: "Extend close date +30d" },
  company_name_garbage: { id: "fix_missing_company_name", label: "Set name from domain" },
};

interface DqCategoryConfig {
  enabled: boolean;
  severity: "error" | "warning" | "info";
  weight: number;
}

interface DqSettings {
  categories?: Record<string, DqCategoryConfig>;
}

// Mirrors the category-alias handling in src/lib/data-quality/engine.ts
// the settings UI labels the built-in "validity" category as "format".
const CATEGORY_ALIASES: Record<string, string> = { format: "validity" };

function getCategoryConfig(settings: DqSettings | null, category: string): DqCategoryConfig | undefined {
  if (!settings?.categories) return undefined;
  for (const [key, config] of Object.entries(settings.categories)) {
    if ((CATEGORY_ALIASES[key] ?? key) === category) return config;
  }
  return undefined;
}

const DEFAULT_SEVERITY_WEIGHTS: Record<string, number> = { error: 3, warning: 2, info: 1 };

// Mirrors isCategoryEnabled() in src/lib/data-quality/engine.ts so a disabled category's
// stale results are excluded on page load the same way runDataQualityChecks excludes them
// from a live "Run Checks".
function isCategoryEnabledClient(settings: DqSettings | null, category: string): boolean {
  return getCategoryConfig(settings, category)?.enabled !== false;
}

// Mirrors computeOverallScore() in src/lib/data-quality/engine.ts so the score shown from
// stored latestResults (page load) matches the score returned by a live "Run Checks".
function computeOverallScoreClient(
  results: { category: string; severity: string; score: number }[],
  settings: DqSettings | null
): number | null {
  let weightedSum = 0;
  let totalWeight = 0;
  for (const r of results.filter((r) => isCategoryEnabledClient(settings, r.category))) {
    const categoryConfig = getCategoryConfig(settings, r.category);
    const w = categoryConfig ? categoryConfig.weight : DEFAULT_SEVERITY_WEIGHTS[r.severity] ?? 1;
    weightedSum += r.score * w;
    totalWeight += w;
  }
  return totalWeight > 0 ? Math.round(weightedSum / totalWeight) : null;
}

const severityIcon: Record<string, React.ReactNode> = {
  error: <AlertCircle className="h-4 w-4 text-danger" />,
  warning: <AlertTriangle className="h-4 w-4 text-warning" />,
  info: <Info className="h-4 w-4 text-accent" />,
};

const severityBadge: Record<string, string> = {
  error: "bg-danger-muted text-danger",
  warning: "bg-warning-muted text-warning",
  info: "bg-accent-light text-accent",
};

const categoryLabels: Record<string, string> = {
  completeness: "Completeness",
  consistency: "Consistency",
  timeliness: "Timeliness",
  validity: "Validity",
  uniqueness: "Uniqueness",
};

function scoreColor(score: number) {
  if (score >= 90) return "text-success";
  if (score >= 70) return "text-warning";
  return "text-danger";
}

function scoreBg(score: number) {
  if (score >= 90) return "bg-success";
  if (score >= 70) return "bg-warning";
  return "bg-danger";
}

const FALLBACK_FIELD_KEYS = [
  "dealname", "amount", "closedate", "createdate", "dealstage", "pipeline",
  "hubspot_owner_id", "hs_is_closed_won", "email", "firstname", "lastname",
  "name", "industry", "lifecyclestage",
];
const FALLBACK_FIELD_OPTIONS = FALLBACK_FIELD_KEYS.map((k) => ({ value: k, label: resolveFieldLabel(k) }));

const OPERATOR_OPTIONS = [
  { value: "eq", label: "Equals" },
  { value: "neq", label: "Not equals" },
  { value: "is_empty", label: "Is empty" },
  { value: "is_not_empty", label: "Is not empty" },
  { value: "gt", label: "Greater than" },
  { value: "lt", label: "Less than" },
  { value: "gte", label: "Greater or equal" },
  { value: "lte", label: "Less or equal" },
  { value: "contains", label: "Contains" },
];

export default function DataQualityPage() {
  const [checks, setChecks] = useState<Check[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [runResults, setRunResults] = useState<CheckResult[] | null>(null);
  const [overallScore, setOverallScore] = useState<number | null>(null);
  const [expandedCheck, setExpandedCheck] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hubId, setHubId] = useState<string>("");
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  const [dqSettings, setDqSettings] = useState<DqSettings | null>(null);

  // Remediation state
  const [remediationPreview, setRemediationPreview] = useState<{
    remediationId: string;
    checkName: string;
    records: RemediationRecord[];
    totalAffected: number;
  } | null>(null);
  const [remediationApplying, setRemediationApplying] = useState(false);
  const [remediationResult, setRemediationResult] = useState<{ updated: number; failed: number; hubspotSync?: { updated: number; failed: number } | null } | null>(null);
  const [remSyncToHubSpot, setRemSyncToHubSpot] = useState(false);

  async function handlePreviewRemediation(remediationId: string, checkName: string) {
    try {
      const res = await fetch("/api/data-quality/remediate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ remediationId, mode: "preview" }),
      });
      if (res.ok) {
        const data = await res.json();
        setRemediationPreview({ remediationId, checkName, records: data.records, totalAffected: data.totalAffected });
        setRemediationResult(null);
        setError(null);
      } else {
        setError(`Failed to preview remediation (${res.status})`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to preview remediation");
    }
  }

  async function handleApplyRemediation() {
    if (!remediationPreview) return;
    setRemediationApplying(true);
    try {
      const res = await fetch("/api/data-quality/remediate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          remediationId: remediationPreview.remediationId,
          mode: "apply",
          records: remediationPreview.records,
          syncToHubSpot: remSyncToHubSpot,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setRemediationResult({ updated: data.updated, failed: data.failed, hubspotSync: data.hubspotSync });
        setError(null);
        fetchChecks(dqSettings);
      } else {
        setError(`Remediation failed (${res.status})`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Remediation failed");
    } finally {
      setRemediationApplying(false);
    }
  }

  // Schema-driven field options
  const [schemaFields, setSchemaFields] = useState<Record<string, { value: string; label: string }[]>>({});
  const [schemaLoading, setSchemaLoading] = useState(true);

  useEffect(() => {
    setSchemaLoading(true);
    fetch("/api/schema")
      .then((r) => r.json())
      .then((data) => {
        const props = data.properties ?? {};
        const mapped: Record<string, { value: string; label: string }[]> = {};
        for (const [objType, fields] of Object.entries(props)) {
          const arr = (fields as { name: string; label: string }[])
            .map((f) => ({ value: f.name, label: f.label || resolveFieldLabel(f.name) }))
            .sort((a, b) => a.label.localeCompare(b.label));
          mapped[objType] = arr;
        }
        setSchemaFields(mapped);
      })
      .catch(() => {})
      .finally(() => setSchemaLoading(false));
  }, []);

  // Custom check form
  const [showForm, setShowForm] = useState(false);
  const [formName, setFormName] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formObjectType, setFormObjectType] = useState("deals");
  const [formSeverity, setFormSeverity] = useState("warning");
  const [formCategory, setFormCategory] = useState("completeness");
  const [formFilters, setFormFilters] = useState<FilterRule[]>([
    { field: "amount", operator: "is_empty", value: "" },
  ]);
  const [saving, setSaving] = useState(false);

  // Mirrors run/route.ts's enabledChecks filter: disabled checks are excluded
  // from live runs, so they must also be excluded from the score computed
  // from stored latestResults on page load / toggle.
  const applyOverallScoreFromChecks = useCallback(
    (checkList: Check[], settings: DqSettings | null) => {
      const withResults = checkList.filter((c) => c.latestResult && c.enabled);
      setOverallScore(
        withResults.length > 0
          ? computeOverallScoreClient(
              withResults.map((c) => ({
                category: c.category,
                severity: c.severity,
                score: c.latestResult?.score ?? 100,
              })),
              settings
            )
          : null
      );
    },
    []
  );

  const fetchChecks = useCallback((settings: DqSettings | null) => {
    setLoading(true);
    fetch("/api/data-quality")
      .then(async (r) => {
        if (!r.ok) {
          const data = await r.json().catch(() => ({}));
          setError(data.error || `Failed to load checks (${r.status}). Run "npx drizzle-kit push" to ensure tables exist.`);
          setChecks([]);
          return;
        }
        const data = await r.json();
        setChecks(data.checks ?? []);
        setError(null);
        applyOverallScoreFromChecks(data.checks ?? [], settings);
      })
      .catch(() => {
        setChecks([]);
        setError("Failed to connect to the data quality API.");
      })
      .finally(() => setLoading(false));
  }, [applyOverallScoreFromChecks]);

  useEffect(() => {
    fetch("/api/data-quality/settings")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const settings = (data?.settings ?? null) as DqSettings | null;
        setDqSettings(settings);
        fetchChecks(settings);
      })
      .catch(() => fetchChecks(null));
  }, [fetchChecks]);

  useEffect(() => {
    fetch("/api/org")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { if (data?.hubId) setHubId(data.hubId); })
      .catch(() => {});
  }, []);

  const fetchTrend = useCallback(() => {
    fetch("/api/data-quality/history")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setTrend(data?.trend ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => { fetchTrend(); }, [fetchTrend]);

  async function handleRun() {
    setRunning(true);
    setRunResults(null);
    setError(null);
    try {
      const res = await fetch("/api/data-quality/run", { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        setRunResults(data.results ?? []);
        setOverallScore(data.overallScore ?? null);
        fetchChecks(dqSettings);
        fetchTrend();
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error || `Run failed (${res.status}). The data_quality_checks table may not exist — run "npx drizzle-kit push" to create it.`);
      }
    } catch (e) {
      setError("Network error running checks. Check the console for details.");
    } finally {
      setRunning(false);
    }
  }

  async function handleCreateCheck() {
    if (!formName || formFilters.length === 0) return;
    setSaving(true);
    try {
      const res = await fetch("/api/data-quality/checks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formName,
          description: formDescription || null,
          category: formCategory,
          objectType: formObjectType,
          severity: formSeverity,
          filters: formFilters.map((f) => ({
            field: f.field,
            operator: f.operator,
            value: f.value || undefined,
          })),
          match: "all",
        }),
      });
      if (res.ok) {
        setShowForm(false);
        setFormName("");
        setFormDescription("");
        setFormFilters([{ field: "amount", operator: "is_empty", value: "" }]);
        setError(null);
        fetchChecks(dqSettings);
      } else {
        setError(`Failed to create check (${res.status})`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create check");
    } finally {
      setSaving(false);
    }
  }

  function addFilterRow() {
    setFormFilters([...formFilters, { field: "amount", operator: "is_empty", value: "" }]);
  }

  function removeFilterRow(idx: number) {
    setFormFilters(formFilters.filter((_, i) => i !== idx));
  }

  function updateFilter(idx: number, key: keyof FilterRule, val: string) {
    const updated = [...formFilters];
    updated[idx] = { ...updated[idx], [key]: val };
    setFormFilters(updated);
  }

  async function updateAlertConfig(checkId: string, enabled: boolean, channels: string[] = ["in_app"], severity: string = "fail") {
    try {
      const res = await fetch(`/api/data-quality/checks/${checkId}/alert`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(enabled ? { enabled: true, channels, severity } : { enabled: false }),
      });
      if (res.ok) {
        const data = await res.json();
        setChecks((prev) =>
          prev.map((c) => (c.id === checkId ? { ...c, alertConfig: data.alertConfig } : c))
        );
      } else {
        setError(`Failed to update alert settings (${res.status})`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update alert settings");
    }
  }

  function toggleAlertChannel(checkId: string, currentChannels: string[], severity: string, channel: string) {
    const isEnabled = currentChannels.includes(channel);
    const nextChannels = isEnabled
      ? currentChannels.filter((c) => c !== channel)
      : [...currentChannels, channel];
    if (nextChannels.length === 0) return; // require at least one channel
    updateAlertConfig(checkId, true, nextChannels, severity);
  }

  async function updateSchedule(checkId: string, schedule: string | null, scheduleEnabled: boolean) {
    try {
      const res = await fetch("/api/data-quality/schedule", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ checkId, schedule, scheduleEnabled }),
      });
      if (res.ok) {
        const data = await res.json();
        setChecks((prev) =>
          prev.map((c) =>
            c.id === checkId
              ? { ...c, schedule, scheduleEnabled, nextRunAt: data.nextRunAt }
              : c
          )
        );
      } else {
        setError(`Failed to update schedule (${res.status})`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update schedule");
    }
  }

  async function toggleCheckEnabled(check: Check) {
    const enabled = !check.enabled;
    try {
      const res = await fetch(`/api/data-quality/checks/${check.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      if (res.ok) {
        const data = await res.json();
        const next = checks.map((c) =>
          c.id === check.id ? { ...c, enabled, nextRunAt: data.nextRunAt ?? null } : c
        );
        setChecks(next);
        applyOverallScoreFromChecks(next, dqSettings);
      } else {
        setError(`Failed to ${enabled ? "enable" : "disable"} check (${res.status})`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update check");
    }
  }

  const storedResults: CheckResult[] = checks
    .filter((c) => c.latestResult)
    .map((c) => ({
      checkId: c.id,
      name: c.name,
      description: c.description,
      category: c.category,
      objectType: c.objectType,
      severity: c.severity,
      totalRecords: c.latestResult!.totalRecords,
      passed: c.latestResult!.passed,
      failed: c.latestResult!.failed,
      score: c.latestResult!.score,
      sampleRecords: (c.latestResult!.sampleRecords ?? []) as { hubspotId: string; name: string }[],
    }));

  const enabledById = new Map(checks.map((c) => [c.id, c.enabled]));

  // Filter out disabled categories so a stale result from before a category was disabled
  // doesn't keep showing (mirrors runDataQualityChecks' runnableChecks filter).
  // runResults (from a live "Run Checks") never contains disabled
  // categories in the first place, so this filter is a no-op there.
  // Per-check disabled checks stay in the list — rendered dimmed with their last
  // stored result — so the enable toggle remains reachable; a live run excludes
  // them (run/route.ts filters on enabled), so after a run they're re-appended
  // from storedResults.
  const displayResults = (runResults
    ? [
        ...runResults,
        ...storedResults.filter(
          (r) =>
            enabledById.get(r.checkId) === false &&
            !runResults.some((rr) => rr.checkId === r.checkId)
        ),
      ]
    : storedResults
  ).filter((r) => isCategoryEnabledClient(dqSettings, r.category));

  // Disabled checks don't contribute to the score or the issue counts
  // mirrors the overallScore a live run computes from enabled checks only.
  const enabledResults = displayResults.filter((r) => enabledById.get(r.checkId) !== false);

  const defaultCategoryOrder = Object.keys(categoryLabels);

  // Reorderable categories — persist in localStorage
  const [categoryOrder, setCategoryOrder] = useState<string[]>(() => {
    if (typeof window === "undefined") return defaultCategoryOrder;
    try {
      const stored = localStorage.getItem("dq-category-order");
      if (stored) {
        const parsed = JSON.parse(stored) as string[];
        // Merge: keep stored order, add any missing categories at the end
        const combined = [...parsed];
        for (const cat of defaultCategoryOrder) {
          if (!combined.includes(cat)) combined.push(cat);
        }
        return combined;
      }
    } catch { /* fallback */ }
    return defaultCategoryOrder;
  });

  const [draggedCategory, setDraggedCategory] = useState<string | null>(null);

  function handleDragStart(cat: string) {
    setDraggedCategory(cat);
  }

  function handleDragOver(e: React.DragEvent, cat: string) {
    e.preventDefault();
    if (!draggedCategory || draggedCategory === cat) return;
    const newOrder = [...categoryOrder];
    const fromIdx = newOrder.indexOf(draggedCategory);
    const toIdx = newOrder.indexOf(cat);
    if (fromIdx === -1 || toIdx === -1) return;
    newOrder.splice(fromIdx, 1);
    newOrder.splice(toIdx, 0, draggedCategory);
    setCategoryOrder(newOrder);
  }

  function handleDragEnd() {
    setDraggedCategory(null);
    try {
      localStorage.setItem("dq-category-order", JSON.stringify(categoryOrder));
    } catch { /* silent */ }
  }

  const grouped = categoryOrder
    .map((cat) => ({
      category: cat,
      label: categoryLabels[cat] || cat,
      results: displayResults.filter((r) => r.category === cat),
    }))
    .filter((g) => g.results.length > 0);

  // Dynamic field options based on selected object type and schema
  const fieldOptionsForObjectType = useMemo(() => {
    if (schemaLoading) return FALLBACK_FIELD_OPTIONS;
    const opts = schemaFields[formObjectType];
    return opts && opts.length > 0 ? opts : FALLBACK_FIELD_OPTIONS;
  }, [formObjectType, schemaFields, schemaLoading]);

  const needsValueInput = (op: string) => !["is_empty", "is_not_empty"].includes(op);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Data Quality</h1>
          <p className="text-sm text-foreground-secondary">
            CRM data hygiene checks, completeness scores, and score trend over time — click a
            check to drill into the failing records and open them in HubSpot
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setShowForm(!showForm)} className="gap-2">
            <Plus className="h-4 w-4" /> Custom Check
          </Button>
          <Button onClick={handleRun} disabled={running} className="gap-2">
            {running ? (
              <><RefreshCw className="h-4 w-4 animate-spin" /> Running...</>
            ) : (
              <><ShieldCheck className="h-4 w-4" /> Run Checks</>
            )}
          </Button>
        </div>
      </div>

      {/* Overall Score */}
      {overallScore !== null && (
        <Card>
          <CardContent className="flex items-center justify-between p-5">
            <div className="flex items-center gap-4">
              <div className={`flex h-16 w-16 items-center justify-center rounded-full ${scoreBg(overallScore)} bg-opacity-10`}>
                <span className={`text-2xl font-bold ${scoreColor(overallScore)}`}>{overallScore}</span>
              </div>
              <div>
                <p className="text-sm font-semibold text-foreground">Overall Data Quality Score</p>
                <p className="text-xs text-foreground-secondary">
                  {overallScore >= 90 ? "Healthy" : overallScore >= 70 ? "Needs attention" : "Critical issues"} &middot;{" "}
                  {enabledResults.length} checks &middot;{" "}
                  {enabledResults.reduce((s, r) => s + r.failed, 0)} issues found
                </p>
              </div>
            </div>
            <div className="flex items-center gap-4">
              {trend.length >= 2 && (
                <div className="flex flex-col items-end">
                  <Sparkline data={trend} />
                  <p className="text-[10px] text-foreground-muted mt-0.5">
                    {trend.length}-day trend
                  </p>
                </div>
              )}
              <div className="w-48">
                <div className="h-3 rounded-full bg-background-tertiary">
                  <div
                    className={`h-3 rounded-full ${scoreBg(overallScore)} transition-all`}
                    style={{ width: `${overallScore}%` }}
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Custom Check Form */}
      {showForm && (
        <Card className="border-accent-muted">
          <CardHeader>
            <CardTitle>New Custom Check</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium text-foreground-secondary">Check Name</label>
                <input
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm placeholder:text-foreground-muted"
                  placeholder="e.g., Deals over $50K with no company"
                />
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">Description</label>
                <input
                  type="text"
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm placeholder:text-foreground-muted"
                  placeholder="Why this matters..."
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <div>
                <label className="text-sm font-medium text-foreground-secondary">Object Type</label>
                <select
                  value={formObjectType}
                  onChange={(e) => setFormObjectType(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                >
                  <option value="deals">Deals</option>
                  <option value="contacts">Contacts</option>
                  <option value="companies">Companies</option>
                </select>
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">Category</label>
                <select
                  value={formCategory}
                  onChange={(e) => setFormCategory(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                >
                  {defaultCategoryOrder.map((cat) => (
                    <option key={cat} value={cat}>{categoryLabels[cat]}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">Severity</label>
                <select
                  value={formSeverity}
                  onChange={(e) => setFormSeverity(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                >
                  <option value="error">Error</option>
                  <option value="warning">Warning</option>
                  <option value="info">Info</option>
                </select>
              </div>
            </div>

            {/* Filter Rules */}
            <div>
              <label className="text-sm font-medium text-foreground-secondary">
                Filter Rules <span className="text-foreground-muted">(records matching ALL filters will be flagged)</span>
              </label>
              <div className="mt-2 space-y-2">
                {formFilters.map((f, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <select
                      value={f.field}
                      onChange={(e) => updateFilter(i, "field", e.target.value)}
                      className="rounded-lg border border-border bg-surface px-2 py-1.5 text-sm max-w-[200px]"
                    >
                      {schemaLoading && <option value="">Loading fields...</option>}
                      {fieldOptionsForObjectType.map((fo) => (
                        <option key={fo.value} value={fo.value}>{fo.label}</option>
                      ))}
                    </select>
                    <select
                      value={f.operator}
                      onChange={(e) => updateFilter(i, "operator", e.target.value)}
                      className="rounded-lg border border-border bg-surface px-2 py-1.5 text-sm"
                    >
                      {OPERATOR_OPTIONS.map((op) => (
                        <option key={op.value} value={op.value}>{op.label}</option>
                      ))}
                    </select>
                    {needsValueInput(f.operator) && (
                      <input
                        type="text"
                        value={f.value}
                        onChange={(e) => updateFilter(i, "value", e.target.value)}
                        className="flex-1 rounded-lg border border-border bg-surface text-foreground px-2 py-1.5 text-sm placeholder:text-foreground-muted"
                        placeholder="Value..."
                      />
                    )}
                    {formFilters.length > 1 && (
                      <button onClick={() => removeFilterRow(i)} className="text-foreground-muted hover:text-danger">
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                ))}
                <Button variant="ghost" size="sm" onClick={addFilterRow} className="gap-1 text-xs">
                  <Plus className="h-3 w-3" /> Add Filter
                </Button>
              </div>
            </div>

            <div className="flex gap-2">
              <Button onClick={handleCreateCheck} disabled={saving || !formName}>
                {saving ? "Saving..." : "Create Check"}
              </Button>
              <Button variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Error State */}
      {error && (
        <Card className="border-danger">
          <CardContent className="flex items-center gap-3 p-4">
            <AlertCircle className="h-5 w-5 text-danger shrink-0" />
            <div>
              <p className="text-sm font-semibold text-danger">Error</p>
              <p className="text-sm text-foreground-secondary">{error}</p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Loading State */}
      {loading ? (
        <Card>
          <CardContent className="flex items-center justify-center py-16">
            <div className="animate-pulse text-sm text-foreground-muted">Loading checks...</div>
          </CardContent>
        </Card>
      ) : displayResults.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-center">
            <ShieldCheck className="h-10 w-10 text-foreground-muted mb-3" />
            <p className="text-sm font-semibold text-foreground">No results yet</p>
            <p className="text-sm text-foreground-secondary mt-1">
              Click &quot;Run Checks&quot; to scan your CRM data for quality issues.
            </p>
          </CardContent>
        </Card>
      ) : (
        /* Check Results by Category */
        <div className="space-y-6">
          {grouped.map((group) => (
            <div
              key={group.category}
              draggable
              onDragStart={() => handleDragStart(group.category)}
              onDragOver={(e) => handleDragOver(e, group.category)}
              onDragEnd={handleDragEnd}
              className={`transition-opacity ${draggedCategory === group.category ? "opacity-50" : ""}`}
            >
              <h2 className="text-sm font-semibold text-foreground-secondary mb-3 uppercase tracking-wider flex items-center gap-2 cursor-grab active:cursor-grabbing">
                <span className="text-foreground-muted select-none">⠿</span>
                {group.label}
              </h2>
              <div className="space-y-2">
                {group.results.map((r) => {
                  const isExpanded = expandedCheck === r.checkId;
                  const check = checks.find((c) => c.id === r.checkId);
                  const scheduleLabel = check?.schedule
                    ? SCHEDULE_PRESETS.find((p) => p.value === check.schedule)?.label ?? check.schedule
                    : null;
                  const checkDisabled = check ? !check.enabled : false;
                  return (
                    <Card
                      key={r.checkId}
                      className={cn("border border-border", checkDisabled && "opacity-60")}
                    >
                      <button
                        onClick={() => setExpandedCheck(isExpanded ? null : r.checkId)}
                        className="w-full text-left"
                      >
                        <CardContent className="flex items-center justify-between p-4">
                          <div className="flex items-center gap-3">
                            {checkCardStatus(r) === "passing" ? (
                              <CheckCircle2 className="h-4 w-4 text-success" />
                            ) : (
                              severityIcon[r.severity] ?? severityIcon.info
                            )}
                            <div>
                              <p className="text-sm font-medium text-foreground">{r.name}</p>
                              {r.description && (
                                <p className="text-xs text-foreground-secondary mt-0.5">{r.description}</p>
                              )}
                              {check?.scheduleEnabled && scheduleLabel && (
                                <p className="text-[10px] text-foreground-muted mt-0.5 flex items-center gap-1">
                                  <Clock className="h-3 w-3" />
                                  {scheduleLabel}
                                  {check.nextRunAt && (
                                    <span> &middot; next: {new Date(check.nextRunAt).toLocaleString()}</span>
                                  )}
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-4">
                            {checkDisabled && (
                              <Badge variant="secondary" className="text-[10px]">
                                Disabled
                              </Badge>
                            )}
                            {checkCardStatus(r) === "passing" ? (
                              <Badge className="bg-success-muted text-success">Passing</Badge>
                            ) : (
                              <Badge className={severityBadge[r.severity] ?? severityBadge.info}>
                                {SEVERITY_PRIORITY[r.severity] ?? r.severity}
                              </Badge>
                            )}
                            <div className="text-right">
                              {checkCardStatus(r) === "check_failed" ? (
                                <>
                                  <p className="text-sm font-bold text-danger">Error</p>
                                  <p className="text-[10px] text-danger">Check failed</p>
                                </>
                              ) : (
                                <>
                                  <p className={`text-sm font-bold ${scoreColor(r.score)}`}>
                                    {r.score}%
                                  </p>
                                  <p className="text-[10px] text-foreground-muted">
                                    {r.failed} of {r.totalRecords} failing
                                  </p>
                                </>
                              )}
                            </div>
                            <div className="w-20">
                              <div className="h-1.5 rounded-full bg-background-tertiary">
                                <div
                                  className={`h-1.5 rounded-full ${scoreBg(r.score)} transition-all`}
                                  style={{ width: `${r.score}%` }}
                                />
                              </div>
                            </div>
                            {isExpanded ? (
                              <ChevronUp className="h-4 w-4 text-foreground-muted" />
                            ) : (
                              <ChevronDown className="h-4 w-4 text-foreground-muted" />
                            )}
                          </div>
                        </CardContent>
                      </button>
                      {isExpanded && (
                        <div className="border-t border-border-subtle">
                          {/* Enabled toggle */}
                          {check && (
                            <div className="px-4 py-3 flex items-center gap-3 border-b border-border-subtle">
                              <Power
                                className={cn(
                                  "h-4 w-4",
                                  check.enabled ? "text-accent" : "text-foreground-muted"
                                )}
                              />
                              <span className="text-xs text-foreground-secondary">
                                {check.enabled
                                  ? "Check enabled — included in manual and scheduled runs"
                                  : "Check disabled — skipped by manual and scheduled runs"}
                              </span>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleCheckEnabled(check);
                                }}
                                aria-label={check.enabled ? "Disable check" : "Enable check"}
                                className={cn(
                                  "relative h-5 w-9 rounded-full transition-colors",
                                  check.enabled ? "bg-accent" : "bg-border"
                                )}
                              >
                                <span
                                  className={cn(
                                    "absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform shadow-sm",
                                    check.enabled ? "translate-x-4" : ""
                                  )}
                                />
                              </button>
                            </div>
                          )}
                          {/* Schedule controls */}
                          {check && (
                            <div className="px-4 py-3 flex items-center gap-3 border-b border-border-subtle">
                              <Clock className="h-4 w-4 text-foreground-muted" />
                              <select
                                value={check.schedule ?? ""}
                                onChange={(e) => {
                                  const val = e.target.value || null;
                                  updateSchedule(check.id, val, val ? check.scheduleEnabled : false);
                                }}
                                onClick={(e) => e.stopPropagation()}
                                disabled={!check.enabled}
                                className="rounded-lg border border-border bg-surface text-foreground px-2 py-1 text-xs disabled:opacity-50"
                              >
                                <option value="">No schedule</option>
                                {SCHEDULE_PRESETS.map((p) => (
                                  <option key={p.value} value={p.value}>{p.label}</option>
                                ))}
                              </select>
                              {check.schedule && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="gap-1 text-xs h-7"
                                  disabled={!check.enabled}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    updateSchedule(check.id, check.schedule, !check.scheduleEnabled);
                                  }}
                                >
                                  {check.scheduleEnabled ? (
                                    <><Pause className="h-3 w-3" /> Pause</>
                                  ) : (
                                    <><Play className="h-3 w-3" /> Enable</>
                                  )}
                                </Button>
                              )}
                              {check.lastRunAt && (
                                <span className="text-[10px] text-foreground-muted ml-auto">
                                  Last run: {new Date(check.lastRunAt).toLocaleString()}
                                </span>
                              )}
                            </div>
                          )}
                          {/* Alert on failure */}
                          {check && (
                            <div className="px-4 py-3 flex items-center gap-3 border-b border-border-subtle">
                              {check.alertConfig ? (
                                <Bell className="h-4 w-4 text-accent" />
                              ) : (
                                <BellOff className="h-4 w-4 text-foreground-muted" />
                              )}
                              <span className="text-xs text-foreground-secondary">Alert on failure</span>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  updateAlertConfig(check.id, !check.alertConfig);
                                }}
                                className={cn(
                                  "relative h-5 w-9 rounded-full transition-colors",
                                  check.alertConfig ? "bg-accent" : "bg-border"
                                )}
                              >
                                <span
                                  className={cn(
                                    "absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white transition-transform shadow-sm",
                                    check.alertConfig ? "translate-x-4" : ""
                                  )}
                                />
                              </button>
                              {check.alertConfig && (
                                <>
                                  <select
                                    value={check.alertConfig.severity}
                                    onChange={(e) => {
                                      updateAlertConfig(check.id, true, check.alertConfig!.channels, e.target.value);
                                    }}
                                    onClick={(e) => e.stopPropagation()}
                                    className="rounded-lg border border-border bg-surface text-foreground px-2 py-1 text-xs"
                                  >
                                    <option value="fail">Error only</option>
                                    <option value="warn_and_fail">Warning and error</option>
                                    <option value="all">All severities</option>
                                  </select>
                                  <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                                    {(["email", "slack", "in_app"] as const).map((ch) => (
                                      <label
                                        key={ch}
                                        className="flex items-center gap-1 text-[10px] text-foreground-secondary cursor-pointer"
                                      >
                                        <input
                                          type="checkbox"
                                          checked={check.alertConfig!.channels.includes(ch)}
                                          onChange={() =>
                                            toggleAlertChannel(check.id, check.alertConfig!.channels, check.alertConfig!.severity, ch)
                                          }
                                          className="rounded border-border h-3 w-3"
                                        />
                                        {ch === "in_app" ? "In-app" : ch.charAt(0).toUpperCase() + ch.slice(1)}
                                      </label>
                                    ))}
                                  </div>
                                </>
                              )}
                            </div>
                          )}
                          {/* Remediation button */}
                          {check && check.checkConfig?.check && REMEDIATION_MAP[check.checkConfig.check] && r.failed > 0 && (
                            <div className="px-4 py-2 border-b border-border-subtle">
                              <Button
                                variant="outline"
                                size="sm"
                                className="gap-1.5 text-xs"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const rem = REMEDIATION_MAP[check.checkConfig.check!];
                                  handlePreviewRemediation(rem.id, r.name);
                                }}
                              >
                                <Wrench className="h-3 w-3" />
                                Fix: {REMEDIATION_MAP[check.checkConfig.check].label}
                                <Badge variant="secondary" className="ml-1 text-[10px]">{r.failed} records</Badge>
                              </Button>
                            </div>
                          )}
                          {/* Sample records */}
                          {r.sampleRecords.length > 0 && (
                            <div className="px-4 py-3">
                              <p className="text-xs font-medium text-foreground-secondary mb-2">
                                Sample failing records (up to 10):
                              </p>
                              <div className="space-y-1">
                                {r.sampleRecords.map((rec, i) => {
                                  const url = hubspotRecordUrl(hubId, r.objectType, rec.hubspotId);
                                  return (
                                    <div key={i} className="flex items-center gap-2 text-xs">
                                      <span className="text-foreground-muted font-mono">{rec.hubspotId}</span>
                                      {url ? (
                                        <a
                                          href={url}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          onClick={(e) => e.stopPropagation()}
                                          className="inline-flex items-center gap-1 text-accent hover:underline"
                                        >
                                          {rec.name}
                                          <ExternalLink className="h-3 w-3" />
                                        </a>
                                      ) : (
                                        <span className="text-foreground">{rec.name}</span>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </Card>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Remediation Preview Modal */}
      {remediationPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay">
          <div className="w-full max-w-2xl rounded-xl bg-surface shadow-2xl max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Fix: {remediationPreview.checkName}
                </h2>
                <p className="text-xs text-foreground-secondary mt-0.5">
                  {remediationPreview.totalAffected} records affected
                  {remediationPreview.records.length < remediationPreview.totalAffected && ` (showing ${remediationPreview.records.length})`}
                </p>
              </div>
              <button
                onClick={() => { setRemediationPreview(null); setRemediationResult(null); }}
                className="rounded-lg p-1.5 text-foreground-muted hover:bg-surface-hover hover:text-foreground-secondary"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {remediationResult ? (
              <div className="p-5">
                <div className="rounded-lg border border-success/30 bg-success/10 p-4">
                  <p className="text-sm font-medium text-success">
                    Remediation applied: {remediationResult.updated} updated, {remediationResult.failed} failed
                  </p>
                  {remediationResult.hubspotSync && (
                    <p className="text-xs text-foreground-secondary mt-1">
                      HubSpot sync: {remediationResult.hubspotSync.updated} synced, {remediationResult.hubspotSync.failed} failed
                    </p>
                  )}
                </div>
                <div className="mt-4 flex justify-end">
                  <Button size="sm" onClick={() => { setRemediationPreview(null); setRemediationResult(null); }}>
                    Close
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex-1 overflow-y-auto px-5 py-3">
                  {!remSyncToHubSpot && (
                    <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 mb-3">
                      <Info className="h-4 w-4 text-warning mt-0.5 shrink-0" />
                      <p className="text-xs text-foreground-secondary">
                        Changes will be applied to the local database only. Enable &ldquo;Sync to HubSpot&rdquo; below to also update your CRM.
                      </p>
                    </div>
                  )}
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border text-left">
                        <th className="pb-2 text-xs font-medium text-foreground-secondary">Record</th>
                        <th className="pb-2 text-xs font-medium text-foreground-secondary">Field</th>
                        <th className="pb-2 text-xs font-medium text-foreground-secondary">Current</th>
                        <th className="pb-2 text-xs font-medium text-foreground-secondary">Proposed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {remediationPreview.records.map((rec, i) => (
                        <tr key={i} className="border-b border-border-subtle">
                          <td className="py-2 text-foreground">
                            <span className="font-medium">{rec.name}</span>
                            <span className="ml-1 text-[10px] text-foreground-muted font-mono">{rec.hubspotId}</span>
                          </td>
                          <td className="py-2 text-foreground-secondary">{rec.field}</td>
                          <td className="py-2 text-foreground-muted">{rec.currentValue || "\u2014"}</td>
                          <td className="py-2 text-accent font-medium">{rec.proposedValue}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center justify-between border-t border-border px-5 py-3">
                  <label className="flex items-center gap-2 text-xs text-foreground-secondary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={remSyncToHubSpot}
                      onChange={(e) => setRemSyncToHubSpot(e.target.checked)}
                      className="rounded border-border"
                    />
                    Sync to HubSpot
                  </label>
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => setRemediationPreview(null)}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => {
                        if (remediationPreview.totalAffected > remediationPreview.records.length) {
                          if (!confirm(`This will modify ${remediationPreview.totalAffected} records (only ${remediationPreview.records.length} shown in preview). Continue?`)) {
                            return;
                          }
                        }
                        handleApplyRemediation();
                      }}
                      disabled={remediationApplying}
                    >
                      {remediationApplying ? "Applying..." : `Apply Fix (${remediationPreview.totalAffected} records)`}
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
