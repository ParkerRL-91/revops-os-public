"use client";

import { useEffect, useState, useCallback } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Calendar,
  Check,
  Clock,
  Mail,
  MessageSquare,
  Pause,
  Play,
  Plus,
  Send,
  Trash2,
  Edit2,
  X,
  AlertCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";

// ─── Types ───────────────────────────────────────────────────────

interface Dashboard {
  id: string;
  name: string;
}

interface Schedule {
  id: string;
  dashboard_id: string;
  dashboard_name: string;
  name: string;
  frequency: string;
  day_of_week: number | null;
  day_of_month: number | null;
  delivery_hour: number;
  timezone: string;
  recipients: string[];
  slack_webhook_url: string | null;
  format: string;
  enabled: boolean;
  last_delivered_at: string | null;
  last_status: string | null;
  last_error: string | null;
  next_delivery_at: string | null;
  created_at: string;
}

interface ScheduleForm {
  dashboardId: string;
  name: string;
  frequency: "daily" | "weekly" | "monthly";
  dayOfWeek: number;
  dayOfMonth: number;
  deliveryHour: number;
  timezone: string;
  recipients: string;
  slackWebhookUrl: string;
  format: "summary" | "full";
}

const EMPTY_FORM: ScheduleForm = {
  dashboardId: "",
  name: "",
  frequency: "weekly",
  dayOfWeek: 1,
  dayOfMonth: 1,
  deliveryHour: 8,
  timezone: "UTC",
  recipients: "",
  slackWebhookUrl: "",
  format: "summary",
};

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const TIMEZONE_OPTIONS = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "Asia/Tokyo",
  "Asia/Shanghai",
  "Asia/Kolkata",
  "Australia/Sydney",
];

function ordinalSuffix(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}

function formatFrequency(s: Schedule): string {
  if (s.frequency === "daily") return `Daily at ${s.delivery_hour}:00 ${s.timezone}`;
  if (s.frequency === "weekly") return `${DAY_NAMES[s.day_of_week ?? 1]}s at ${s.delivery_hour}:00 ${s.timezone}`;
  if (s.frequency === "monthly") return `${s.day_of_month ?? 1}${ordinalSuffix(s.day_of_month ?? 1)} of month at ${s.delivery_hour}:00 ${s.timezone}`;
  return s.frequency;
}

function formatRelativeTime(dateStr: string | null): string {
  if (!dateStr) return "Never";
  const d = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 1) return "Just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  const diffHours = Math.floor(diffMins / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

// ─── Component ───────────────────────────────────────────────────

export function ScheduledReportsTab() {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ScheduleForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [sendingPreview, setSendingPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const fetchSchedules = useCallback(async () => {
    try {
      const res = await fetch("/api/schedules");
      const data = await res.json();
      setSchedules(data.schedules ?? []);
    } catch {
      // ignore
    }
  }, []);

  const fetchDashboards = useCallback(async () => {
    try {
      const res = await fetch("/api/dashboards");
      const data = await res.json();
      setDashboards(data.dashboards ?? []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    Promise.all([fetchSchedules(), fetchDashboards()]).finally(() => setLoading(false));
  }, [fetchSchedules, fetchDashboards]);

  function showSuccess(msg: string) {
    setSuccessMsg(msg);
    setTimeout(() => setSuccessMsg(null), 3000);
  }

  async function handleSave() {
    setError(null);
    setSaving(true);
    try {
      const recipients = form.recipients
        .split(",")
        .map((e) => e.trim())
        .filter(Boolean);

      const payload = {
        action: editingId ? "update" : "create",
        id: editingId ?? undefined,
        dashboardId: form.dashboardId,
        name: form.name,
        frequency: form.frequency,
        dayOfWeek: form.frequency === "weekly" ? form.dayOfWeek : null,
        dayOfMonth: form.frequency === "monthly" ? form.dayOfMonth : null,
        deliveryHour: form.deliveryHour,
        timezone: form.timezone,
        recipients,
        slackWebhookUrl: form.slackWebhookUrl || null,
        format: form.format,
      };

      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Failed to save schedule");
        return;
      }

      setShowForm(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      await fetchSchedules();
      showSuccess(editingId ? "Schedule updated" : "Schedule created");
    } catch {
      setError("Failed to save schedule");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(id: string) {
    await fetch("/api/schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "toggle", id }),
    });
    await fetchSchedules();
  }

  async function handleDelete(id: string) {
    await fetch("/api/schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete", id }),
    });
    await fetchSchedules();
    showSuccess("Schedule deleted");
  }

  async function handlePreview(id: string) {
    setSendingPreview(id);
    try {
      const res = await fetch("/api/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "preview", id }),
      });
      const data = await res.json();
      if (data.errors?.length) {
        setError(`Preview delivery had errors: ${data.errors.join(", ")}`);
      } else {
        showSuccess("Preview sent successfully");
      }
      await fetchSchedules();
    } catch {
      setError("Failed to send preview");
    } finally {
      setSendingPreview(null);
    }
  }

  function startEdit(s: Schedule) {
    setEditingId(s.id);
    setForm({
      dashboardId: s.dashboard_id,
      name: s.name,
      frequency: s.frequency as ScheduleForm["frequency"],
      dayOfWeek: s.day_of_week ?? 1,
      dayOfMonth: s.day_of_month ?? 1,
      deliveryHour: s.delivery_hour,
      timezone: s.timezone || "UTC",
      recipients: Array.isArray(s.recipients) ? s.recipients.join(", ") : "",
      slackWebhookUrl: s.slack_webhook_url ?? "",
      format: (s.format as ScheduleForm["format"]) || "summary",
    });
    setShowForm(true);
    setError(null);
  }

  function cancelForm() {
    setShowForm(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
  }

  // ─── Render ──────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-foreground">Scheduled Reports</h3>
          <p className="text-sm text-foreground-secondary">
            Automatically deliver dashboard reports via email or Slack on a recurring schedule.
          </p>
        </div>
        {!showForm && (
          <Button onClick={() => { setShowForm(true); setEditingId(null); setForm(EMPTY_FORM); setError(null); }}>
            <Plus className="h-4 w-4 mr-1.5" />
            New Schedule
          </Button>
        )}
      </div>

      {/* Success message */}
      {successMsg && (
        <div className="flex items-center gap-2 bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 px-4 py-2 rounded-lg text-sm">
          <Check className="h-4 w-4" />
          {successMsg}
        </div>
      )}

      {/* Error message */}
      {error && (
        <div className="flex items-center gap-2 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 px-4 py-2 rounded-lg text-sm">
          <AlertCircle className="h-4 w-4" />
          {error}
          <button onClick={() => setError(null)} className="ml-auto">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Create/Edit Form */}
      {showForm && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {editingId ? "Edit Schedule" : "New Schedule"}
            </CardTitle>
            <CardDescription>
              Configure when and how to deliver a dashboard report.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Dashboard selection (only for new) */}
            {!editingId && (
              <div className="space-y-1.5">
                <Label>Dashboard</Label>
                <select
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={form.dashboardId}
                  onChange={(e) => setForm({ ...form, dashboardId: e.target.value })}
                >
                  <option value="">Select a dashboard...</option>
                  {dashboards.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
            )}

            {/* Name */}
            <div className="space-y-1.5">
              <Label>Schedule Name</Label>
              <Input
                placeholder="e.g., Monday Pipeline Brief"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>

            {/* Frequency */}
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Frequency</Label>
                <select
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={form.frequency}
                  onChange={(e) => setForm({ ...form, frequency: e.target.value as ScheduleForm["frequency"] })}
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </div>

              {form.frequency === "weekly" && (
                <div className="space-y-1.5">
                  <Label>Day of Week</Label>
                  <select
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={form.dayOfWeek}
                    onChange={(e) => setForm({ ...form, dayOfWeek: parseInt(e.target.value) })}
                  >
                    {DAY_NAMES.map((d, i) => (
                      <option key={i} value={i}>{d}</option>
                    ))}
                  </select>
                </div>
              )}

              {form.frequency === "monthly" && (
                <div className="space-y-1.5">
                  <Label>Day of Month</Label>
                  <select
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={form.dayOfMonth}
                    onChange={(e) => setForm({ ...form, dayOfMonth: parseInt(e.target.value) })}
                  >
                    {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                      <option key={d} value={d}>{d}{ordinalSuffix(d)}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* Time + Timezone */}
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Delivery Time</Label>
                <select
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={form.deliveryHour}
                  onChange={(e) => setForm({ ...form, deliveryHour: parseInt(e.target.value) })}
                >
                  {Array.from({ length: 24 }, (_, i) => (
                    <option key={i} value={i}>
                      {i === 0 ? "12:00 AM" : i < 12 ? `${i}:00 AM` : i === 12 ? "12:00 PM" : `${i - 12}:00 PM`}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label>Timezone</Label>
                <select
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={form.timezone}
                  onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                >
                  {TIMEZONE_OPTIONS.map((tz) => (
                    <option key={tz} value={tz}>{tz.replace(/_/g, " ")}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* Recipients */}
            <div className="space-y-1.5">
              <Label>
                <Mail className="inline h-3.5 w-3.5 mr-1" />
                Email Recipients
              </Label>
              <Input
                placeholder="team@company.com, cfo@company.com"
                value={form.recipients}
                onChange={(e) => setForm({ ...form, recipients: e.target.value })}
              />
              <p className="text-xs text-foreground-secondary">
                Comma-separated email addresses. Recipients do not need platform accounts.
              </p>
            </div>

            {/* Slack */}
            <div className="space-y-1.5">
              <Label>
                <MessageSquare className="inline h-3.5 w-3.5 mr-1" />
                Slack Webhook URL (optional)
              </Label>
              <Input
                placeholder="https://hooks.slack.com/services/..."
                value={form.slackWebhookUrl}
                onChange={(e) => setForm({ ...form, slackWebhookUrl: e.target.value })}
              />
              <p className="text-xs text-foreground-secondary">
                Uses the Slack Incoming Webhooks integration. Configure in your Slack workspace settings.
              </p>
            </div>

            {/* Format */}
            <div className="space-y-1.5">
              <Label>Delivery Format</Label>
              <div className="flex gap-3">
                <button
                  type="button"
                  className={cn(
                    "flex-1 rounded-lg border p-3 text-left text-sm transition-colors",
                    form.format === "summary"
                      ? "border-blue-500 bg-blue-50 dark:bg-blue-900/20"
                      : "border-input hover:border-foreground/30",
                  )}
                  onClick={() => setForm({ ...form, format: "summary" })}
                >
                  <div className="font-medium">Summary</div>
                  <div className="text-xs text-foreground-secondary mt-0.5">
                    Key metrics as formatted text. Works in all email clients.
                  </div>
                </button>
                <button
                  type="button"
                  className={cn(
                    "flex-1 rounded-lg border p-3 text-left text-sm transition-colors",
                    form.format === "full"
                      ? "border-blue-500 bg-blue-50 dark:bg-blue-900/20"
                      : "border-input hover:border-foreground/30",
                  )}
                  onClick={() => setForm({ ...form, format: "full" })}
                >
                  <div className="font-medium">Full Report</div>
                  <div className="text-xs text-foreground-secondary mt-0.5">
                    Summary with link to full dashboard view.
                  </div>
                </button>
              </div>
            </div>

            {/* Actions */}
            <div className="flex gap-2 pt-2">
              <Button onClick={handleSave} disabled={saving}>
                {saving ? "Saving..." : editingId ? "Update Schedule" : "Create Schedule"}
              </Button>
              <Button variant="outline" onClick={cancelForm}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Schedules Table */}
      {loading ? (
        <Card>
          <CardContent className="py-12 text-center text-foreground-secondary text-sm">
            Loading schedules...
          </CardContent>
        </Card>
      ) : schedules.length === 0 && !showForm ? (
        <Card>
          <CardContent className="py-12 text-center">
            <Calendar className="h-10 w-10 text-foreground-secondary mx-auto mb-3" />
            <p className="text-sm font-medium text-foreground">No scheduled reports</p>
            <p className="text-sm text-foreground-secondary mt-1">
              Create a schedule to automatically deliver dashboard reports to your team.
            </p>
            <Button
              className="mt-4"
              onClick={() => { setShowForm(true); setEditingId(null); setForm(EMPTY_FORM); }}
            >
              <Plus className="h-4 w-4 mr-1.5" />
              Create First Schedule
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {schedules.map((s) => (
            <Card key={s.id} className={cn(!s.enabled && "opacity-60")}>
              <CardContent className="py-4">
                <div className="flex items-start justify-between gap-4">
                  {/* Left: schedule info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <h4 className="font-medium text-sm text-foreground truncate">
                        {s.name}
                      </h4>
                      <Badge variant={s.enabled ? "default" : "secondary"} className="text-xs">
                        {s.enabled ? "Active" : "Paused"}
                      </Badge>
                      {s.last_status === "failed" && (
                        <Badge variant="destructive" className="text-xs">Failed</Badge>
                      )}
                      {s.last_status === "success" && (
                        <Badge className="text-xs bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400">
                          Delivered
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-foreground-secondary mt-1">
                      {s.dashboard_name}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 text-xs text-foreground-secondary">
                      <span className="flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {formatFrequency(s)}
                      </span>
                      {Array.isArray(s.recipients) && s.recipients.length > 0 && (
                        <span className="flex items-center gap-1">
                          <Mail className="h-3 w-3" />
                          {s.recipients.length} recipient{s.recipients.length !== 1 ? "s" : ""}
                        </span>
                      )}
                      {s.slack_webhook_url && (
                        <span className="flex items-center gap-1">
                          <MessageSquare className="h-3 w-3" />
                          Slack
                        </span>
                      )}
                      {s.last_delivered_at && (
                        <span>Last sent: {formatRelativeTime(s.last_delivered_at)}</span>
                      )}
                    </div>
                    {s.last_status === "failed" && s.last_error && (
                      <p className="text-xs text-red-600 dark:text-red-400 mt-1 truncate">
                        Error: {s.last_error}
                      </p>
                    )}
                  </div>

                  {/* Right: actions */}
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handlePreview(s.id)}
                      disabled={sendingPreview === s.id}
                      title="Send preview now"
                    >
                      <Send className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleToggle(s.id)}
                      title={s.enabled ? "Pause" : "Resume"}
                    >
                      {s.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => startEdit(s)}
                      title="Edit"
                    >
                      <Edit2 className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleDelete(s.id)}
                      title="Delete"
                      className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
