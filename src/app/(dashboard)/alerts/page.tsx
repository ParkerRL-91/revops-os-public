"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Plus, Bell, Mail, MessageSquare, Trash2, Pause, Play } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { cn } from "@/lib/utils";

const EVENT_TYPES = [
  { key: "deal_stage_change", label: "Deal Stage Changes" },
  { key: "deal_lost", label: "Deals Lost" },
  { key: "deal_stale", label: "Stale Deals" },
  { key: "deal_close_date_slip", label: "Close Date Slips" },
  { key: "deal_amount_change", label: "Amount Changes" },
  { key: "deal_new", label: "New Deals" },
  { key: "goal_target_miss", label: "Goal Misses" },
  { key: "forecast_deviation", label: "Forecast Deviations" },
  { key: "gtm_new_prospect", label: "GTM: New Prospects From Buyer Moves" },
  { key: "gtm_buyer_moved", label: "GTM: Buyer Moves and Title Changes" },
  { key: "gtm_new_target_person", label: "GTM: New People at Target Accounts" },
];

const SEVERITY_OPTIONS = [
  { value: "fail", label: "Error only" },
  { value: "warn_and_fail", label: "Warning and error" },
  { value: "all", label: "All severities" },
];

const CHANNEL_OPTIONS = [
  { value: "in_app", label: "In-app", icon: Bell },
  { value: "email", label: "Email", icon: Mail },
  { value: "slack", label: "Slack", icon: MessageSquare },
];

interface AlertRule {
  id: string;
  name: string;
  enabled: boolean;
  channels: string[];
  config: {
    eventTypes: string[];
    severity: string;
    cooldownMinutes?: number;
    recipients?: string[];
  };
  createdAt: string;
}

export default function AlertsPage() {
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);

  const [formName, setFormName] = useState("");
  const [formEventTypes, setFormEventTypes] = useState<string[]>([]);
  const [formSeverity, setFormSeverity] = useState("warn_and_fail");
  const [formChannels, setFormChannels] = useState<string[]>(["in_app"]);
  const [formCooldown, setFormCooldown] = useState(60);
  const [formRecipients, setFormRecipients] = useState("");

  const fetchRules = useCallback(() => {
    setLoading(true);
    fetch("/api/alerts")
      .then(async (r) => {
        if (!r.ok) {
          setError(`Failed to load alert rules (${r.status})`);
          setRules([]);
          return;
        }
        const data = await r.json();
        setRules(data.rules ?? []);
        setError(null);
      })
      .catch(() => {
        setError("Failed to connect to the alerts API.");
        setRules([]);
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { fetchRules(); }, [fetchRules]);

  function resetForm() {
    setFormName("");
    setFormEventTypes([]);
    setFormSeverity("warn_and_fail");
    setFormChannels(["in_app"]);
    setFormCooldown(60);
    setFormRecipients("");
  }

  const recipientsList = formRecipients.split(",").map((r) => r.trim()).filter(Boolean);
  const emailNeedsRecipients = formChannels.includes("email") && recipientsList.length === 0;

  function toggleEventType(key: string) {
    setFormEventTypes((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  function toggleChannel(value: string) {
    setFormChannels((prev) => (prev.includes(value) ? prev.filter((c) => c !== value) : [...prev, value]));
  }

  async function handleCreateRule() {
    if (!formName || formEventTypes.length === 0 || formChannels.length === 0) return;
    if (emailNeedsRecipients) {
      setError("Add at least one recipient email address for the Email channel.");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formName,
          eventTypes: formEventTypes,
          severity: formSeverity,
          channels: formChannels,
          cooldownMinutes: formCooldown,
          recipients: formChannels.includes("email") ? recipientsList : undefined,
        }),
      });
      if (res.ok) {
        setShowForm(false);
        resetForm();
        setError(null);
        fetchRules();
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error || `Failed to create alert rule (${res.status})`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create alert rule");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleEnabled(rule: AlertRule) {
    try {
      const res = await fetch(`/api/alerts/${rule.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !rule.enabled }),
      });
      if (res.ok) {
        setRules((prev) => prev.map((r) => (r.id === rule.id ? { ...r, enabled: !r.enabled } : r)));
      } else {
        setError(`Failed to update alert rule (${res.status})`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update alert rule");
    }
  }

  async function handleDelete(ruleId: string) {
    try {
      const res = await fetch(`/api/alerts/${ruleId}`, { method: "DELETE" });
      if (res.ok) {
        setRules((prev) => prev.filter((r) => r.id !== ruleId));
      } else {
        setError(`Failed to delete alert rule (${res.status})`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete alert rule");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Alerts</h1>
          <p className="text-sm text-foreground-secondary">
            Anomaly detection and automated notifications via in-app, Slack, or
            email
          </p>
        </div>
        <Button className="gap-2" onClick={() => setShowForm(!showForm)}>
          <Plus className="h-4 w-4" />
          New Alert Rule
        </Button>
      </div>

      {error && (
        <Card className="border-danger">
          <CardContent className="p-4 text-sm text-danger">{error}</CardContent>
        </Card>
      )}

      {showForm && (
        <Card className="border-accent-muted">
          <CardHeader>
            <CardTitle>New Alert Rule</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <label className="text-sm font-medium text-foreground-secondary">Rule Name</label>
              <input
                type="text"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm placeholder:text-foreground-muted"
                placeholder="e.g., Notify on lost deals and stale pipeline"
              />
            </div>

            <div>
              <label className="text-sm font-medium text-foreground-secondary">
                Event Types <span className="text-foreground-muted">(select one or more)</span>
              </label>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {EVENT_TYPES.map((et) => (
                  <button
                    key={et.key}
                    type="button"
                    onClick={() => toggleEventType(et.key)}
                    className={cn(
                      "rounded-lg border px-3 py-2 text-left text-xs transition-colors",
                      formEventTypes.includes(et.key)
                        ? "border-accent bg-accent-light text-accent"
                        : "border-border bg-surface text-foreground-secondary hover:bg-surface-hover"
                    )}
                  >
                    {et.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium text-foreground-secondary">Trigger Threshold</label>
                <select
                  value={formSeverity}
                  onChange={(e) => setFormSeverity(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                >
                  {SEVERITY_OPTIONS.map((s) => (
                    <option key={s.value} value={s.value}>{s.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-sm font-medium text-foreground-secondary">Cooldown (minutes)</label>
                <input
                  type="number"
                  min={0}
                  value={formCooldown}
                  onChange={(e) => setFormCooldown(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="text-sm font-medium text-foreground-secondary">Notification Channels</label>
              <div className="mt-2 flex gap-2">
                {CHANNEL_OPTIONS.map((c) => {
                  const Icon = c.icon;
                  return (
                    <button
                      key={c.value}
                      type="button"
                      onClick={() => toggleChannel(c.value)}
                      className={cn(
                        "flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs transition-colors",
                        formChannels.includes(c.value)
                          ? "border-accent bg-accent-light text-accent"
                          : "border-border bg-surface text-foreground-secondary hover:bg-surface-hover"
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {c.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {formChannels.includes("email") && (
              <div>
                <label className="text-sm font-medium text-foreground-secondary">
                  Email Recipients <span className="text-foreground-muted">(comma-separated)</span>
                </label>
                <input
                  type="text"
                  value={formRecipients}
                  onChange={(e) => setFormRecipients(e.target.value)}
                  className={cn(
                    "mt-1 w-full rounded-lg border bg-surface text-foreground px-3 py-2 text-sm placeholder:text-foreground-muted",
                    emailNeedsRecipients ? "border-danger" : "border-border"
                  )}
                  placeholder="alice@example.com, bob@example.com"
                />
                {emailNeedsRecipients && (
                  <p className="mt-1 text-xs text-danger">At least one recipient is required for the Email channel.</p>
                )}
              </div>
            )}

            <div className="flex gap-2">
              <Button
                onClick={handleCreateRule}
                disabled={saving || !formName || formEventTypes.length === 0 || formChannels.length === 0 || emailNeedsRecipients}
              >
                {saving ? "Saving..." : "Create Alert Rule"}
              </Button>
              <Button variant="ghost" onClick={() => { setShowForm(false); resetForm(); }}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <Card>
          <CardContent className="flex items-center justify-center py-16">
            <div className="animate-pulse text-sm text-foreground-muted">Loading alert rules...</div>
          </CardContent>
        </Card>
      ) : rules.length === 0 ? (
        <EmptyState
          title="No alert rules"
          description="Create alert rules to get notified when deals get stuck, pipeline drops, or other CRM anomalies are detected."
        />
      ) : (
        <div className="space-y-2">
          {rules.map((rule) => (
            <Card key={rule.id} className="border border-border">
              <CardContent className="flex items-center justify-between p-4">
                <div className="flex items-center gap-3">
                  <div>
                    <p className="text-sm font-medium text-foreground">{rule.name}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      {rule.config.eventTypes.map((et) => (
                        <Badge key={et} variant="secondary" className="text-[10px]">
                          {EVENT_TYPES.find((e) => e.key === et)?.label ?? et}
                        </Badge>
                      ))}
                    </div>
                    <p className="mt-1 text-[11px] text-foreground-muted">
                      {SEVERITY_OPTIONS.find((s) => s.value === rule.config.severity)?.label ?? rule.config.severity}
                      {" · "}
                      {rule.channels.join(", ")}
                      {rule.config.cooldownMinutes ? ` · ${rule.config.cooldownMinutes}min cooldown` : ""}
                      {rule.channels.includes("email")
                        ? ` · to ${rule.config.recipients?.length ? rule.config.recipients.join(", ") : "(no recipients — email will not send)"}`
                        : ""}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge className={rule.enabled ? "bg-success-muted text-success" : "bg-background-tertiary text-foreground-muted"}>
                    {rule.enabled ? "Active" : "Paused"}
                  </Badge>
                  <Button variant="ghost" size="sm" className="gap-1 text-xs h-8" onClick={() => handleToggleEnabled(rule)}>
                    {rule.enabled ? <><Pause className="h-3 w-3" /> Pause</> : <><Play className="h-3 w-3" /> Enable</>}
                  </Button>
                  <button
                    onClick={() => handleDelete(rule.id)}
                    className="rounded-lg p-1.5 text-foreground-muted hover:bg-surface-hover hover:text-danger"
                    aria-label="Delete alert rule"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
