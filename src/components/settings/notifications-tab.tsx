"use client";

import { useEffect, useState, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Bell, Check, Mail, MessageSquare, Clock, Settings2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface NotificationConfig {
  slackWebhookUrl: string;
  emailFrom: string;
  emailRecipients: string;
}

interface ChannelPrefs {
  in_app: boolean;
  email: boolean;
  slack: boolean;
}

interface EventPreference {
  eventType: string;
  channels: ChannelPrefs;
  emailDigest: boolean;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
}

const EVENT_TYPES = [
  { key: "deal_stage_change", label: "Deal Stage Changes", description: "When a deal moves between pipeline stages" },
  { key: "deal_lost", label: "Deals Lost", description: "When a deal is closed-lost" },
  { key: "deal_stale", label: "Stale Deals", description: "When a deal has no activity for 14+ days" },
  { key: "deal_close_date_slip", label: "Close Date Slips", description: "When a deal's close date is pushed out" },
  { key: "deal_amount_change", label: "Amount Changes", description: "When a deal amount changes by 20%+" },
  { key: "deal_new", label: "New Deals", description: "When new deals enter the pipeline" },
  { key: "goal_target_miss", label: "Goal Misses", description: "When a goal target is missed at period end" },
  { key: "forecast_deviation", label: "Forecast Deviations", description: "When a forecast changes by 10%+" },
  { key: "gtm_new_prospect", label: "GTM: New Prospects", description: "When a monitored buyer moves to an organization that is not a customer and has no open deal" },
  { key: "gtm_buyer_moved", label: "GTM: Buyer Moves", description: "When a monitored buyer changes employer or title" },
  { key: "gtm_new_target_person", label: "GTM: New Target People", description: "When a monitor finds a new person matching a target account list" },
];

const DEFAULT_CHANNELS: ChannelPrefs = { in_app: true, email: false, slack: false };

export function NotificationsTab() {
  const [config, setConfig] = useState<NotificationConfig>({
    slackWebhookUrl: "",
    emailFrom: "",
    emailRecipients: "",
  });
  const [preferences, setPreferences] = useState<Map<string, EventPreference>>(new Map());
  const [quietStart, setQuietStart] = useState<number | null>(null);
  const [quietEnd, setQuietEnd] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch("/api/settings/notifications")
      .then((r) => r.json())
      .then((d) => {
        if (d.slackWebhookUrl !== undefined) setConfig(d);
      })
      .catch(() => {});
  }, []);

  // Load user preferences
  useEffect(() => {
    fetch("/api/notifications/preferences")
      .then((r) => r.json())
      .then((d) => {
        const map = new Map<string, EventPreference>();
        for (const p of (d.preferences || [])) {
          map.set(p.eventType, {
            eventType: p.eventType,
            channels: p.channels || DEFAULT_CHANNELS,
            emailDigest: p.emailDigest ?? true,
            quietHoursStart: p.quietHoursStart,
            quietHoursEnd: p.quietHoursEnd,
          });
          if (p.quietHoursStart !== null) setQuietStart(p.quietHoursStart);
          if (p.quietHoursEnd !== null) setQuietEnd(p.quietHoursEnd);
        }
        setPreferences(map);
      })
      .catch(() => {});
  }, []);

  const getPrefs = useCallback((eventType: string): EventPreference => {
    return preferences.get(eventType) || {
      eventType,
      channels: { ...DEFAULT_CHANNELS },
      emailDigest: true,
      quietHoursStart: quietStart,
      quietHoursEnd: quietEnd,
    };
  }, [preferences, quietStart, quietEnd]);

  const toggleChannel = (eventType: string, channel: keyof ChannelPrefs) => {
    const current = getPrefs(eventType);
    const updated: EventPreference = {
      ...current,
      channels: { ...current.channels, [channel]: !current.channels[channel] },
    };
    setPreferences(new Map(preferences).set(eventType, updated));
  };

  async function handleSave() {
    setSaving(true);
    setSaved(false);
    try {
      // Save transport config
      await fetch("/api/settings/notifications", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });

      // Save per-event preferences
      for (const et of EVENT_TYPES) {
        const prefs = getPrefs(et.key);
        await fetch("/api/notifications/preferences", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            eventType: et.key,
            channels: prefs.channels,
            emailDigest: prefs.emailDigest,
            quietHoursStart: quietStart,
            quietHoursEnd: quietEnd,
          }),
        });
      }

      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch {
      // silent
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Per-Event Preferences */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Settings2 className="h-5 w-5 text-foreground-secondary" />
            <div>
              <CardTitle>Event Preferences</CardTitle>
              <CardDescription>
                Choose which channels receive each type of notification
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 pr-4 text-foreground-secondary font-medium">Event Type</th>
                  <th className="text-center py-2 px-3 text-foreground-secondary font-medium">
                    <div className="flex items-center justify-center gap-1"><Bell className="h-3.5 w-3.5" /> In-App</div>
                  </th>
                  <th className="text-center py-2 px-3 text-foreground-secondary font-medium">
                    <div className="flex items-center justify-center gap-1"><Mail className="h-3.5 w-3.5" /> Email</div>
                  </th>
                  <th className="text-center py-2 px-3 text-foreground-secondary font-medium">
                    <div className="flex items-center justify-center gap-1"><MessageSquare className="h-3.5 w-3.5" /> Slack</div>
                  </th>
                </tr>
              </thead>
              <tbody>
                {EVENT_TYPES.map((et) => {
                  const prefs = getPrefs(et.key);
                  return (
                    <tr key={et.key} className="border-b border-border last:border-0">
                      <td className="py-3 pr-4">
                        <p className="text-foreground font-medium">{et.label}</p>
                        <p className="text-xs text-foreground-secondary">{et.description}</p>
                      </td>
                      <td className="text-center py-3 px-3">
                        <button
                          onClick={() => toggleChannel(et.key, "in_app")}
                          className={cn(
                            "h-5 w-5 rounded border transition-colors",
                            prefs.channels.in_app ? "bg-accent border-accent" : "border-border bg-surface"
                          )}
                        >
                          {prefs.channels.in_app && <Check className="h-3 w-3 text-white mx-auto" />}
                        </button>
                      </td>
                      <td className="text-center py-3 px-3">
                        <button
                          onClick={() => toggleChannel(et.key, "email")}
                          className={cn(
                            "h-5 w-5 rounded border transition-colors",
                            prefs.channels.email ? "bg-accent border-accent" : "border-border bg-surface"
                          )}
                        >
                          {prefs.channels.email && <Check className="h-3 w-3 text-white mx-auto" />}
                        </button>
                      </td>
                      <td className="text-center py-3 px-3">
                        <button
                          onClick={() => toggleChannel(et.key, "slack")}
                          className={cn(
                            "h-5 w-5 rounded border transition-colors",
                            prefs.channels.slack ? "bg-accent border-accent" : "border-border bg-surface"
                          )}
                        >
                          {prefs.channels.slack && <Check className="h-3 w-3 text-white mx-auto" />}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Quiet Hours */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Clock className="h-5 w-5 text-foreground-secondary" />
            <div>
              <CardTitle>Quiet Hours</CardTitle>
              <CardDescription>
                Suppress external notifications (email, Slack) during specified hours. In-app notifications are still stored.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-4">
            <div>
              <label className="text-sm font-medium text-foreground-secondary">Start (UTC)</label>
              <select
                value={quietStart ?? ""}
                onChange={(e) => setQuietStart(e.target.value ? Number(e.target.value) : null)}
                className="block w-24 mt-1 rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm"
              >
                <option value="">Off</option>
                {Array.from({ length: 24 }, (_, i) => (
                  <option key={i} value={i}>{String(i).padStart(2, "0")}:00</option>
                ))}
              </select>
            </div>
            <span className="text-foreground-secondary mt-6">to</span>
            <div>
              <label className="text-sm font-medium text-foreground-secondary">End (UTC)</label>
              <select
                value={quietEnd ?? ""}
                onChange={(e) => setQuietEnd(e.target.value ? Number(e.target.value) : null)}
                className="block w-24 mt-1 rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm"
              >
                <option value="">Off</option>
                {Array.from({ length: 24 }, (_, i) => (
                  <option key={i} value={i}>{String(i).padStart(2, "0")}:00</option>
                ))}
              </select>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Slack Weekly Digest */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Bell className="h-5 w-5 text-foreground-secondary" />
            <div>
              <CardTitle>Slack Weekly Digest</CardTitle>
              <CardDescription>
                Receive a weekly summary of pipeline changes, deals won/lost, and team attainment in Slack
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-foreground">Enable Weekly Digest</p>
              <p className="text-xs text-foreground-muted">Sent every Monday at 9:00 AM via your configured Slack webhook</p>
            </div>
            <button
              onClick={() => {
                // Toggle digest preference in config
                setConfig((prev) => ({
                  ...prev,
                  slackDigestEnabled: !(prev as unknown as Record<string, unknown>).slackDigestEnabled,
                } as typeof prev));
              }}
              className={cn(
                "relative h-6 w-11 rounded-full transition-colors",
                (config as unknown as Record<string, unknown>).slackDigestEnabled ? "bg-accent" : "bg-border"
              )}
            >
              <span
                className={cn(
                  "absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform shadow-sm",
                  (config as unknown as Record<string, unknown>).slackDigestEnabled ? "translate-x-5" : ""
                )}
              />
            </button>
          </div>
          {!!(config as unknown as Record<string, unknown>).slackDigestEnabled && !config.slackWebhookUrl && (
            <p className="text-xs text-warning">Configure a Slack webhook URL below to enable digest delivery.</p>
          )}
        </CardContent>
      </Card>

      {/* Slack Transport */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <MessageSquare className="h-5 w-5 text-foreground-secondary" />
            <div>
              <CardTitle>Slack Notifications</CardTitle>
              <CardDescription>
                Send alerts to a Slack channel via incoming webhook
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <label className="text-sm font-medium text-foreground-secondary">
              Webhook URL
            </label>
            <p className="text-xs text-foreground-muted mb-1">
              Create an incoming webhook in your Slack workspace settings
            </p>
            <input
              type="url"
              value={config.slackWebhookUrl}
              onChange={(e) => setConfig({ ...config, slackWebhookUrl: e.target.value })}
              placeholder="https://hooks.slack.com/services/..."
              className="w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm placeholder:text-foreground-muted"
            />
          </div>
        </CardContent>
      </Card>

      {/* Email Transport */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Mail className="h-5 w-5 text-foreground-secondary" />
            <div>
              <CardTitle>Email Notifications</CardTitle>
              <CardDescription>
                Send alerts via email using Resend or SMTP
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <label className="text-sm font-medium text-foreground-secondary">
              From Address
            </label>
            <input
              type="email"
              value={config.emailFrom}
              onChange={(e) => setConfig({ ...config, emailFrom: e.target.value })}
              placeholder="alerts@yourcompany.com"
              className="w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm placeholder:text-foreground-muted"
            />
          </div>
          <div>
            <label className="text-sm font-medium text-foreground-secondary">
              Default Recipients
            </label>
            <p className="text-xs text-foreground-muted mb-1">
              Comma-separated email addresses for alert delivery
            </p>
            <input
              type="text"
              value={config.emailRecipients}
              onChange={(e) => setConfig({ ...config, emailRecipients: e.target.value })}
              placeholder="ops@company.com, manager@company.com"
              className="w-full rounded-lg border border-border bg-surface text-foreground px-3 py-2 text-sm placeholder:text-foreground-muted"
            />
          </div>
        </CardContent>
      </Card>

      <div className="flex items-center gap-3">
        <Button onClick={handleSave} disabled={saving}>
          {saving ? "Saving..." : "Save Notification Settings"}
        </Button>
        {saved && (
          <span className="text-sm text-success flex items-center gap-1">
            <Check className="h-4 w-4" /> Saved
          </span>
        )}
      </div>
    </div>
  );
}
