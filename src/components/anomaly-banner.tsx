"use client";

import { useState, useEffect } from "react";
import { AlertTriangle, AlertCircle, Info, X } from "lucide-react";

interface Anomaly {
  type: string;
  severity: "critical" | "warning" | "info";
  description: string;
  metric: string;
  current: number;
  expected: number;
}

const severityConfig = {
  critical: {
    icon: AlertCircle,
    bg: "bg-danger/10 border-danger/30",
    text: "text-danger",
    label: "Critical",
  },
  warning: {
    icon: AlertTriangle,
    bg: "bg-warning/10 border-warning/30",
    text: "text-warning",
    label: "Warning",
  },
  info: {
    icon: Info,
    bg: "bg-accent/10 border-accent/30",
    text: "text-accent",
    label: "Info",
  },
};

export function AnomalyBanner() {
  const [anomalies, setAnomalies] = useState<Anomaly[]>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/analytics/anomalies")
      .then((r) => r.json())
      .then((data) => {
        if (data.anomalies) setAnomalies(data.anomalies);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const visible = anomalies.filter(
    (a) => !dismissed.has(`${a.type}-${a.description}`) && (a.severity === "critical" || a.severity === "warning")
  );

  if (loading || visible.length === 0) return null;

  return (
    <div className="space-y-2">
      {visible.map((anomaly, idx) => {
        const config = severityConfig[anomaly.severity];
        const Icon = config.icon;
        const key = `${anomaly.type}-${anomaly.description}`;

        return (
          <div
            key={idx}
            className={`flex items-start gap-3 rounded-lg border px-4 py-3 ${config.bg}`}
          >
            <Icon className={`h-5 w-5 shrink-0 mt-0.5 ${config.text}`} />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className={`text-xs font-semibold uppercase ${config.text}`}>
                  {config.label}
                </span>
                <span className="text-xs text-foreground-muted">{anomaly.metric}</span>
              </div>
              <p className="text-sm text-foreground mt-0.5">{anomaly.description}</p>
            </div>
            <button
              onClick={() => setDismissed((prev) => new Set(prev).add(key))}
              className="shrink-0 rounded-md p-1 text-foreground-muted hover:text-foreground-secondary hover:bg-surface-hover"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
