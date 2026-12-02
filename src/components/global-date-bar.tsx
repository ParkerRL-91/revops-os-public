"use client";

import { useRef, useState, useEffect } from "react";
import { Calendar, ChevronDown, Info } from "lucide-react";
import {
  useDateContextStore,
  type DatePreset,
} from "@/lib/date-context";
import { useOrgSettings } from "@/hooks/use-org-settings";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { ContextHelpLink } from "@/components/help/context-help-link";

// ---------------------------------------------------------------------------
// Preset metadata
// ---------------------------------------------------------------------------

const PRESETS: { value: DatePreset; label: string }[] = [
  { value: "current-quarter", label: "Current Quarter" },
  { value: "last-quarter", label: "Last Quarter" },
  { value: "last-12-months", label: "Last 12 Months" },
  { value: "year-to-date", label: "Year to Date" },
  { value: "custom", label: "Custom Range" },
];

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function GlobalDateBar() {
  const settings = useOrgSettings();
  const { preset, label, startDate, endDate, setPreset, setCustomRange } =
    useDateContextStore();

  const [open, setOpen] = useState(false);
  const [showCustom, setShowCustom] = useState(preset === "custom");
  const [customStart, setCustomStart] = useState(startDate);
  const [customEnd, setCustomEnd] = useState(endDate);
  const [showTooltip, setShowTooltip] = useState(false);

  const dropdownRef = useRef<HTMLDivElement>(null);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    if (open) document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  // Keep local custom inputs in sync when store changes externally
  useEffect(() => {
    if (preset === "custom") {
      setCustomStart(startDate);
      setCustomEnd(endDate);
    }
  }, [preset, startDate, endDate]);

  function handlePresetSelect(p: DatePreset) {
    if (p === "custom") {
      setShowCustom(true);
      // Don't close — show the date pickers
      return;
    }
    setShowCustom(false);
    setPreset(p, settings.fiscalYearStartMonth);
    setOpen(false);
  }

  function handleCustomApply() {
    if (customStart && customEnd && customStart <= customEnd) {
      setCustomRange(customStart, customEnd);
      setOpen(false);
    }
  }

  return (
    <div
      id="global-date-bar"
      className="flex items-center gap-3 border-b border-border bg-surface px-6 py-1.5 text-xs"
    >
      {/* Icon */}
      <Calendar className="h-3.5 w-3.5 shrink-0 text-foreground-muted" />

      {/* Dropdown trigger */}
      <div ref={dropdownRef} className="relative">
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 rounded px-2 py-0.5 text-foreground hover:bg-background-secondary transition-colors"
        >
          <span className="font-medium">{label || "Select period"}</span>
          <ChevronDown className="h-3 w-3 text-foreground-muted" />
        </button>

        {open && (
          <div className="absolute left-0 top-full z-50 mt-1 w-64 rounded-md border border-border bg-surface shadow-lg">
            <div className="py-1">
              {PRESETS.map((p) => (
                <button
                  key={p.value}
                  onClick={() => handlePresetSelect(p.value)}
                  className={`flex w-full items-center px-3 py-1.5 text-left text-xs hover:bg-background-secondary transition-colors ${
                    preset === p.value && p.value !== "custom"
                      ? "text-accent font-medium"
                      : "text-foreground"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* Custom range picker */}
            {showCustom && (
              <div className="border-t border-border px-3 py-2">
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                    className="w-full rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                  />
                  <span className="text-foreground-muted">&ndash;</span>
                  <input
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                    className="w-full rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                  />
                </div>
                <button
                  onClick={handleCustomApply}
                  disabled={!customStart || !customEnd || customStart > customEnd}
                  className="mt-2 w-full rounded bg-accent px-2 py-1 text-xs font-medium text-white hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Apply
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <ContextHelpLink className="ml-auto" />

      {/* Info tooltip */}
      <div className="relative">
        <button
          onMouseEnter={() => setShowTooltip(true)}
          onMouseLeave={() => setShowTooltip(false)}
          className="text-foreground-muted hover:text-foreground transition-colors"
          aria-label="How does global date context work?"
        >
          <Info className="h-3 w-3" />
        </button>
        {showTooltip && (
          <div className="absolute right-0 top-full z-50 mt-1 w-72 rounded-md border border-border bg-surface p-3 text-xs text-foreground-muted shadow-lg">
            The global date context sets the default close date range for deal
            metrics. Individual page filters override it for that page only.
          </div>
        )}
      </div>

      <NotificationBell />
    </div>
  );
}

// ---------------------------------------------------------------------------
// DateContextPill — small inline indicator for page headers
// ---------------------------------------------------------------------------

export function DateContextPill() {
  const label = useDateContextStore((s) => s.label);

  function scrollToDateBar() {
    const el = document.getElementById("global-date-bar");
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      // Flash the bar briefly to draw attention
      el.classList.add("ring-1", "ring-accent/50");
      setTimeout(() => el.classList.remove("ring-1", "ring-accent/50"), 1500);
    }
  }

  if (!label) return null;

  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-background-secondary px-2.5 py-0.5 text-xs text-foreground-muted">
      <Calendar className="h-3 w-3" />
      Showing {label} data
      <button
        onClick={scrollToDateBar}
        className="ml-0.5 text-accent hover:underline"
      >
        Change
      </button>
    </span>
  );
}
