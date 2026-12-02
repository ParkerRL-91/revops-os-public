"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Bell, Check, Filter, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/empty-state";
import { SetupGate } from "@/components/setup-gate";
import { entityHref } from "@/components/notifications/notification-bell";

interface Notification {
  id: string;
  title: string;
  message: string;
  type: string;
  sourceType: string;
  severity: string;
  entityType: string | null;
  entityId: string | null;
  read: boolean;
  readAt: string | null;
  createdAt: string;
}

const EVENT_TYPE_LABELS: Record<string, string> = {
  deal_stage_change: "Stage Change",
  deal_stale: "Stale Deal",
  deal_close_date_slip: "Close Date Slip",
  deal_amount_change: "Amount Change",
  deal_new: "New Deal",
  deal_lost: "Deal Lost",
  goal_target_miss: "Goal Miss",
  forecast_deviation: "Forecast Deviation",
  data_quality: "Data Quality",
};

const SEVERITY_BADGE: Record<string, string> = {
  error: "bg-red-500/10 text-red-400 border-red-500/20",
  warning: "bg-amber-500/10 text-amber-400 border-amber-500/20",
  info: "bg-blue-500/10 text-blue-400 border-blue-500/20",
};

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  });
}

export default function NotificationsPage() {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ruleCount, setRuleCount] = useState<number | null>(null);
  const [typeFilter, setTypeFilter] = useState<string>("");
  const [severityFilter, setSeverityFilter] = useState<string>("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [offset, setOffset] = useState(0);
  const router = useRouter();
  const limit = 50;

  const hasActiveFilter = !!typeFilter || !!severityFilter || unreadOnly;

  const fetchNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    params.set("limit", String(limit));
    params.set("offset", String(offset));
    if (unreadOnly) params.set("unreadOnly", "true");
    if (typeFilter) params.set("type", typeFilter);
    if (severityFilter) params.set("severity", severityFilter);

    try {
      const res = await fetch(`/api/notifications?${params}`);
      if (!res.ok) {
        setError("We couldn't load your notifications. Retry, and if this keeps happening check that HubSpot is connected.");
      } else {
        const data = await res.json();
        setNotifications(data.notifications || []);
      }
    } catch {
      setError("We couldn't reach the notifications service. Check your connection and retry.");
    }
    setLoading(false);
  }, [offset, unreadOnly, typeFilter, severityFilter]);

  useEffect(() => {
    fetchNotifications();
  }, [fetchNotifications]);

  // Alert-rule count lets us tell "no rules configured yet" (nothing can ever
  // fire) apart from "rules exist but nothing has matched yet". Fetched once;
  // failure leaves it null so we fall back to the neutral no-matches message.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/alerts")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("alerts fetch failed"))))
      .then((d: { rules?: unknown[] }) => {
        if (!cancelled) setRuleCount(Array.isArray(d.rules) ? d.rules.length : 0);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const markAllRead = async () => {
    await fetch("/api/notifications/read", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
  };

  const markRead = async (id: string) => {
    await fetch("/api/notifications/read", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, read: true } : n))
    );
  };

  const handleClick = (n: Notification) => {
    if (!n.read) markRead(n.id);
    router.push(entityHref(n));
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Bell className="h-6 w-6 text-accent" />
          <h1 className="text-2xl font-bold text-foreground">Notifications</h1>
        </div>
        <button
          onClick={markAllRead}
          className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm text-foreground-secondary hover:bg-background-elevated transition-colors"
        >
          <Check className="h-4 w-4" /> Mark all read
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-background p-3">
        <Filter className="h-4 w-4 text-foreground-secondary" />
        <select
          value={typeFilter}
          onChange={(e) => { setTypeFilter(e.target.value); setOffset(0); }}
          className="rounded-lg border border-border bg-background-elevated px-3 py-1.5 text-sm text-foreground"
        >
          <option value="">All types</option>
          {Object.entries(EVENT_TYPE_LABELS).map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
        <select
          value={severityFilter}
          onChange={(e) => { setSeverityFilter(e.target.value); setOffset(0); }}
          className="rounded-lg border border-border bg-background-elevated px-3 py-1.5 text-sm text-foreground"
        >
          <option value="">All severities</option>
          <option value="error">Critical</option>
          <option value="warning">Warning</option>
          <option value="info">Info</option>
        </select>
        <label className="flex items-center gap-1.5 text-sm text-foreground-secondary">
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(e) => { setUnreadOnly(e.target.checked); setOffset(0); }}
            className="rounded"
          />
          Unread only
        </label>
      </div>

      {/* List */}
      <div className="rounded-xl border border-border bg-background divide-y divide-border">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
          </div>
        ) : error ? (
          <div className="py-12 flex flex-col items-center justify-center gap-3 text-center">
            <p className="text-sm text-danger max-w-md">{error}</p>
            <button onClick={fetchNotifications} className="text-sm font-medium text-accent hover:underline">
              Retry
            </button>
          </div>
        ) : notifications.length === 0 ? (
          hasActiveFilter ? (
            <div className="py-12 text-center text-foreground-secondary">
              No notifications match the filters you have applied. Clear the filters above to see all notifications.
            </div>
          ) : ruleCount === 0 ? (
            <SetupGate
              icon={Bell}
              title="Create an alert rule to start receiving notifications"
              description="Notifications are generated by alert rules that watch for events like stale deals, slipped close dates, and forecast deviations. You have no alert rules yet, so nothing can fire."
              actionLabel="Create your first alert rule"
              actionHref="/alerts"
            />
          ) : (
            <EmptyState
              compact
              icon={<Bell className="h-6 w-6 text-foreground-muted" />}
              title="No notifications yet"
              description="Your alert rules are configured but none have matched an event yet. Notifications will appear here as your rules fire during syncs."
              actionLabel="Review alert rules"
              actionHref="/alerts"
            />
          )
        ) : (
          notifications.map((n) => (
            <button
              key={n.id}
              onClick={() => handleClick(n)}
              className={cn(
                "flex w-full items-start gap-4 px-5 py-4 text-left hover:bg-background-elevated transition-colors",
                !n.read && "bg-accent/5"
              )}
            >
              {/* Severity badge */}
              <span className={cn("mt-0.5 inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium", SEVERITY_BADGE[n.severity] || SEVERITY_BADGE.info)}>
                {n.severity === "error" ? "Critical" : n.severity === "warning" ? "Warning" : "Info"}
              </span>

              {/* Content */}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className={cn("text-sm", n.read ? "text-foreground-secondary" : "text-foreground font-medium")}>
                    {n.title}
                  </p>
                  {n.sourceType && (
                    <span className="rounded bg-background-elevated px-1.5 py-0.5 text-xs text-foreground-secondary">
                      {EVENT_TYPE_LABELS[n.sourceType] || n.sourceType}
                    </span>
                  )}
                </div>
                <p className="text-xs text-foreground-secondary mt-1">{n.message}</p>
              </div>

              {/* Timestamp */}
              <span className="flex-shrink-0 text-xs text-foreground-secondary/60 whitespace-nowrap">
                {formatDate(n.createdAt)}
              </span>
            </button>
          ))
        )}
      </div>

      {/* Pagination */}
      <div className="flex items-center justify-between">
        <button
          disabled={offset === 0}
          onClick={() => setOffset(Math.max(0, offset - limit))}
          className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm disabled:opacity-40"
        >
          <ChevronLeft className="h-4 w-4" /> Previous
        </button>
        <span className="text-sm text-foreground-secondary">
          Showing {offset + 1}–{offset + notifications.length}
        </span>
        <button
          disabled={notifications.length < limit}
          onClick={() => setOffset(offset + limit)}
          className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm disabled:opacity-40"
        >
          Next <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
