"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Bell, Check, ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import { quotingNotificationHref } from "@/lib/quoting/notification-links";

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

const SEVERITY_COLORS: Record<string, string> = {
  error: "text-red-400",
  warning: "text-amber-400",
  info: "text-blue-400",
};

const SEVERITY_DOT: Record<string, string> = {
  error: "bg-red-500",
  warning: "bg-amber-500",
  info: "bg-blue-500",
};

export function entityHref(n: Pick<Notification, "entityType" | "sourceType" | "entityId">): string {
  switch (n.entityType) {
    case "quotes": return (n.entityId && quotingNotificationHref(n.sourceType, n.entityId)) || "/quoting/approvals";
    case "deals": return "/pipeline";
    case "goals": return "/goals";
    case "forecasts": return "/forecast";
    case "gtm_signal": return "/gtm/signals";
    default: return "/notifications";
  }
}

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const router = useRouter();

  // Poll unread count every 30s
  const fetchCount = useCallback(async () => {
    try {
      const res = await fetch("/api/notifications/count");
      if (res.ok) {
        const data = await res.json();
        setCount(data.count);
      }
    } catch {
      // Silently fail — polling is best-effort
    }
  }, []);

  useEffect(() => {
    fetchCount();
    const interval = setInterval(fetchCount, 30000);
    return () => clearInterval(interval);
  }, [fetchCount]);

  // Fetch notifications when dropdown opens
  useEffect(() => {
    if (!open) return;
    setLoading(true);
    fetch("/api/notifications?limit=20")
      .then((r) => r.json())
      .then((data) => setNotifications(data.notifications || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [open]);

  // Close dropdown on outside click
  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  const markAllRead = async () => {
    await fetch("/api/notifications/read", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ all: true }),
    });
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    setCount(0);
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
    setCount((c) => Math.max(0, c - 1));
  };

  const handleNotificationClick = (n: Notification) => {
    if (!n.read) markRead(n.id);
    const href = entityHref(n);
    setOpen(false);
    router.push(href);
  };

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={() => setOpen(!open)}
        className="relative rounded-md p-1 text-foreground-secondary hover:bg-background-elevated hover:text-foreground transition-colors"
        aria-label="Notifications"
      >
        <Bell className="h-4 w-4" />
        {count > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 w-96 rounded-xl border border-border bg-background shadow-xl z-50">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <h3 className="text-sm font-semibold text-foreground">Notifications</h3>
            <div className="flex gap-2">
              {count > 0 && (
                <button
                  onClick={markAllRead}
                  className="flex items-center gap-1 text-xs text-accent hover:text-accent/80"
                >
                  <Check className="h-3 w-3" /> Mark all read
                </button>
              )}
              <button
                onClick={() => { setOpen(false); router.push("/notifications"); }}
                className="flex items-center gap-1 text-xs text-foreground-secondary hover:text-foreground"
              >
                View all <ExternalLink className="h-3 w-3" />
              </button>
            </div>
          </div>

          {/* Notification list */}
          <div className="max-h-96 overflow-y-auto">
            {loading ? (
              <div className="flex items-center justify-center py-8">
                <div className="h-5 w-5 animate-spin rounded-full border-2 border-accent border-t-transparent" />
              </div>
            ) : notifications.length === 0 ? (
              <div className="py-8 text-center text-sm text-foreground-secondary">
                No notifications yet
              </div>
            ) : (
              notifications.map((n) => (
                <button
                  key={n.id}
                  onClick={() => handleNotificationClick(n)}
                  className={cn(
                    "flex w-full gap-3 px-4 py-3 text-left hover:bg-background-elevated transition-colors border-b border-border last:border-b-0",
                    !n.read && "bg-accent/5"
                  )}
                >
                  {/* Severity dot */}
                  <div className="mt-1.5 flex-shrink-0">
                    <div className={cn("h-2 w-2 rounded-full", SEVERITY_DOT[n.severity] || SEVERITY_DOT.info)} />
                  </div>
                  {/* Content */}
                  <div className="min-w-0 flex-1">
                    <p className={cn("text-sm truncate", n.read ? "text-foreground-secondary" : "text-foreground font-medium")}>
                      {n.title}
                    </p>
                    <p className="text-xs text-foreground-secondary mt-0.5 line-clamp-2">
                      {n.message}
                    </p>
                    <p className="text-xs text-foreground-secondary/60 mt-1">
                      {timeAgo(n.createdAt)}
                    </p>
                  </div>
                  {/* Unread indicator */}
                  {!n.read && (
                    <div className="mt-1.5 flex-shrink-0">
                      <div className="h-2 w-2 rounded-full bg-accent" />
                    </div>
                  )}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
