"use client";

import { useState, useEffect } from "react";
import { X, Clock, Plus, Trash2, Play, Pause } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fetchJson } from "@/lib/fetch-json";

interface Schedule {
  id: string;
  name: string;
  frequency: string;
  day_of_week: number | null;
  day_of_month: number | null;
  delivery_hour: number;
  recipients: string[];
  slack_webhook_url: string | null;
  enabled: boolean;
  last_delivered_at: string | null;
  next_delivery_at: string | null;
}

const DAYS_OF_WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface SchedulePanelProps {
  dashboardId: string;
  open: boolean;
  onClose: () => void;
}

export function SchedulePanel({ dashboardId, open, onClose }: SchedulePanelProps) {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [showCreate, setShowCreate] = useState(false);

  // Create form state
  const [name, setName] = useState("");
  const [frequency, setFrequency] = useState<"daily" | "weekly" | "monthly">("weekly");
  const [dayOfWeek, setDayOfWeek] = useState(1);
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [deliveryHour, setDeliveryHour] = useState(8);
  const [recipients, setRecipients] = useState("");
  const [slackWebhookUrl, setSlackWebhookUrl] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    fetchSchedules();
  }, [open, dashboardId]);

  function fetchSchedules() {
    setLoading(true);
    setLoadError(false);
    fetchJson<{ schedules?: unknown[] }>(`/api/dashboards/${dashboardId}/schedules`)
      .then((d) => setSchedules((d.schedules as typeof schedules) || []))
      .catch(() => { setSchedules([]); setLoadError(true); })
      .finally(() => setLoading(false));
  }

  async function handleCreate() {
    if (!name.trim()) return;
    setSaving(true);
    try {
      const recipientList = recipients.split(",").map((r) => r.trim()).filter(Boolean);
      await fetch(`/api/dashboards/${dashboardId}/schedules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          frequency,
          dayOfWeek: frequency === "weekly" ? dayOfWeek : null,
          dayOfMonth: frequency === "monthly" ? dayOfMonth : null,
          deliveryHour,
          recipients: recipientList,
          slackWebhookUrl: slackWebhookUrl || null,
        }),
      });
      setShowCreate(false);
      setName("");
      setRecipients("");
      setSlackWebhookUrl("");
      fetchSchedules();
    } catch {
      // silent
    } finally {
      setSaving(false);
    }
  }

  async function toggleSchedule(id: string, enabled: boolean) {
    // Simple toggle via the raw endpoint
    try {
      await fetch(`/api/dashboards/${dashboardId}/schedules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, enabled }),
      });
      setSchedules((prev) =>
        prev.map((s) => (s.id === id ? { ...s, enabled } : s)),
      );
    } catch {
      // silent
    }
  }

  async function deleteSchedule(id: string) {
    try {
      // Delete is done via a custom header since we share the route
      const res = await fetch(`/api/dashboards/${dashboardId}/schedules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deleteId: id }),
      });
      if (res.ok) fetchSchedules();
    } catch {
      // silent
    }
  }

  if (!open) return null;

  const inputClass = "w-full rounded-lg border border-border bg-background-secondary px-3 py-2 text-sm text-foreground";
  const labelClass = "text-xs font-medium text-foreground-secondary mb-1 block";

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-full max-w-md bg-surface border-l border-border shadow-xl flex flex-col animate-in slide-in-from-right duration-200">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-accent" />
            <h2 className="text-base font-semibold text-foreground">Scheduled Delivery</h2>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-auto px-5 py-4 space-y-4">
          {loading ? (
            <div className="flex items-center justify-center h-32">
              <div className="h-5 w-5 border-2 border-accent border-t-transparent rounded-full animate-spin" />
            </div>
          ) : loadError ? (
            <div className="flex flex-col items-center justify-center h-32 text-sm text-danger gap-2">
              <p>Couldn&apos;t load schedules for this dashboard.</p>
              <button onClick={() => fetchSchedules()} className="underline">Retry</button>
            </div>
          ) : (
            <>
              {/* Existing schedules */}
              {schedules.length === 0 && !showCreate && (
                <div className="text-center py-8 text-sm text-foreground-muted">
                  No schedules yet. Set up email or Slack delivery for this dashboard.
                </div>
              )}

              {schedules.map((s) => (
                <div key={s.id} className="rounded-lg border border-border p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-foreground">{s.name}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => toggleSchedule(s.id, !s.enabled)}
                        className={`p-1 rounded ${s.enabled ? "text-success" : "text-foreground-muted"}`}
                        title={s.enabled ? "Pause" : "Enable"}
                      >
                        {s.enabled ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        onClick={() => deleteSchedule(s.id)}
                        className="p-1 rounded text-foreground-muted hover:text-danger"
                        title="Delete"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="text-xs text-foreground-secondary space-y-0.5">
                    <p>
                      {s.frequency === "daily" && `Daily at ${s.delivery_hour}:00 UTC`}
                      {s.frequency === "weekly" && `Weekly on ${DAYS_OF_WEEK[s.day_of_week ?? 0]} at ${s.delivery_hour}:00 UTC`}
                      {s.frequency === "monthly" && `Monthly on day ${s.day_of_month} at ${s.delivery_hour}:00 UTC`}
                    </p>
                    {Array.isArray(s.recipients) && s.recipients.length > 0 && (
                      <p>To: {s.recipients.join(", ")}</p>
                    )}
                    {s.slack_webhook_url && <p>Slack delivery enabled</p>}
                    {s.next_delivery_at && (
                      <p className="text-foreground-muted">Next: {new Date(s.next_delivery_at).toLocaleString()}</p>
                    )}
                  </div>
                </div>
              ))}

              {/* Create form */}
              {showCreate && (
                <div className="rounded-lg border border-accent-muted bg-background-secondary p-4 space-y-3">
                  <h3 className="text-sm font-semibold text-foreground">New Schedule</h3>
                  <div>
                    <label className={labelClass}>Name</label>
                    <input type="text" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} placeholder="e.g., Monday Pipeline Report" />
                  </div>
                  <div>
                    <label className={labelClass}>Frequency</label>
                    <select value={frequency} onChange={(e) => setFrequency(e.target.value as "daily" | "weekly" | "monthly")} className={inputClass}>
                      <option value="daily">Daily</option>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                    </select>
                  </div>
                  {frequency === "weekly" && (
                    <div>
                      <label className={labelClass}>Day of Week</label>
                      <select value={dayOfWeek} onChange={(e) => setDayOfWeek(Number(e.target.value))} className={inputClass}>
                        {DAYS_OF_WEEK.map((d, i) => <option key={i} value={i}>{d}</option>)}
                      </select>
                    </div>
                  )}
                  {frequency === "monthly" && (
                    <div>
                      <label className={labelClass}>Day of Month</label>
                      <input type="number" min={1} max={31} value={dayOfMonth} onChange={(e) => setDayOfMonth(Number(e.target.value))} className={inputClass} />
                    </div>
                  )}
                  <div>
                    <label className={labelClass}>Delivery Hour (UTC)</label>
                    <input type="number" min={0} max={23} value={deliveryHour} onChange={(e) => setDeliveryHour(Number(e.target.value))} className={inputClass} />
                  </div>
                  <div>
                    <label className={labelClass}>Email Recipients (comma-separated)</label>
                    <input type="text" value={recipients} onChange={(e) => setRecipients(e.target.value)} className={inputClass} placeholder="team@example.com, vp@example.com" />
                  </div>
                  <div>
                    <label className={labelClass}>Slack Webhook URL (optional)</label>
                    <input type="text" value={slackWebhookUrl} onChange={(e) => setSlackWebhookUrl(e.target.value)} className={inputClass} placeholder="https://hooks.slack.com/..." />
                  </div>
                  <div className="flex gap-2">
                    <Button onClick={handleCreate} disabled={saving || !name.trim()} size="sm">Create</Button>
                    <Button variant="ghost" size="sm" onClick={() => setShowCreate(false)}>Cancel</Button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {!showCreate && (
          <div className="border-t border-border px-5 py-3">
            <Button onClick={() => setShowCreate(true)} className="w-full gap-2" size="sm">
              <Plus className="h-4 w-4" /> Add Schedule
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
