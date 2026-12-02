"use client";

import { useState, useRef, useEffect } from "react";
import { Calendar, ChevronDown } from "lucide-react";
import { DATE_PRESETS, type DateRange } from "@/lib/date-presets";

interface RelativeDatePickerProps {
  /** The label shown before the picker, e.g. "Close Date" */
  label?: string;
  /** Current range value — null means no filter active */
  value: DateRange | null;
  /** Called whenever the user picks a range */
  onChange: (range: DateRange | null) => void;
  /** Fiscal year start month (1-12). Defaults to 1 (January). */
  fiscalYearStartMonth?: number;
  /** Compact mode for inline filter bars */
  compact?: boolean;
}

const MONTH_NAMES = [
  "", "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function formatRangeLabel(range: DateRange | null, activePreset: string | null): string {
  if (!range) return "Any time";
  if (activePreset) {
    const preset = DATE_PRESETS.find((p) => p.key === activePreset);
    if (preset) return preset.label;
  }
  // Format the range nicely
  const fmtDate = (s: string) => {
    const d = new Date(s + "T00:00:00");
    return `${MONTH_NAMES[d.getMonth() + 1]} ${d.getDate()}, ${d.getFullYear()}`;
  };
  if (range.from && range.to) return `${fmtDate(range.from)} – ${fmtDate(range.to)}`;
  if (range.from) return `After ${fmtDate(range.from)}`;
  if (range.to) return `Before ${fmtDate(range.to)}`;
  return "Any time";
}

export function RelativeDatePicker({
  label,
  value,
  onChange,
  fiscalYearStartMonth = 1,
  compact = false,
}: RelativeDatePickerProps) {
  const [open, setOpen] = useState(false);
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const [mode, setMode] = useState<"presets" | "custom" | "after" | "before">("presets");
  const [customFrom, setCustomFrom] = useState(value?.from ?? "");
  const [customTo, setCustomTo] = useState(value?.to ?? "");
  const ref = useRef<HTMLDivElement>(null);

  // Close on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    if (open) document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  function selectPreset(key: string) {
    const preset = DATE_PRESETS.find((p) => p.key === key);
    if (!preset) return;
    const range = preset.range(fiscalYearStartMonth);
    setActivePreset(key);
    onChange(range);
    setOpen(false);
  }

  function applyCustom() {
    if (mode === "after" && customFrom) {
      onChange({ from: customFrom, to: "" });
      setActivePreset(null);
    } else if (mode === "before" && customTo) {
      onChange({ from: "", to: customTo });
      setActivePreset(null);
    } else if (customFrom || customTo) {
      onChange({ from: customFrom, to: customTo });
      setActivePreset(null);
    }
    setOpen(false);
  }

  function clear() {
    onChange(null);
    setActivePreset(null);
    setCustomFrom("");
    setCustomTo("");
    setOpen(false);
  }

  const relativePresets = DATE_PRESETS.filter((p) => p.group === "relative");
  const calendarPresets = DATE_PRESETS.filter((p) => p.group === "calendar");
  const fiscalPresets = DATE_PRESETS.filter((p) => p.group === "fiscal");

  const hasValue = !!value?.from || !!value?.to;
  const displayLabel = formatRangeLabel(value, activePreset);

  return (
    <div ref={ref} className="relative inline-block">
      {label && <span className="text-xs text-foreground-muted mr-1.5">{label}</span>}
      <button
        onClick={() => setOpen(!open)}
        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-xs transition-colors ${
          hasValue
            ? "border-accent bg-accent/5 text-accent font-medium"
            : "border-border bg-surface text-foreground-secondary"
        } hover:border-accent focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent-muted`}
      >
        <Calendar className="h-3 w-3" />
        <span className={compact ? "max-w-[120px] truncate" : ""}>{displayLabel}</span>
        <ChevronDown className="h-3 w-3 opacity-50" />
      </button>

      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 w-80 rounded-lg border border-border bg-surface shadow-lg">
          {/* Mode tabs */}
          <div className="flex border-b border-border">
            {(["presets", "custom", "after", "before"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={`flex-1 px-3 py-2 text-xs font-medium capitalize transition-colors ${
                  mode === m
                    ? "border-b-2 border-accent text-accent"
                    : "text-foreground-secondary hover:text-foreground"
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <div className="p-3">
            {mode === "presets" && (
              <div className="space-y-3">
                {/* Relative */}
                <div>
                  <p className="text-[10px] font-semibold text-foreground-muted uppercase tracking-wider mb-1.5">Relative</p>
                  <div className="grid grid-cols-2 gap-1">
                    {relativePresets.map((p) => (
                      <button
                        key={p.key}
                        onClick={() => selectPreset(p.key)}
                        className={`text-left rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                          activePreset === p.key
                            ? "bg-accent/10 text-accent font-medium"
                            : "text-foreground-secondary hover:bg-background-hover hover:text-foreground"
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
                {/* Calendar */}
                <div>
                  <p className="text-[10px] font-semibold text-foreground-muted uppercase tracking-wider mb-1.5">Calendar</p>
                  <div className="grid grid-cols-2 gap-1">
                    {calendarPresets.map((p) => (
                      <button
                        key={p.key}
                        onClick={() => selectPreset(p.key)}
                        className={`text-left rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                          activePreset === p.key
                            ? "bg-accent/10 text-accent font-medium"
                            : "text-foreground-secondary hover:bg-background-hover hover:text-foreground"
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
                {/* Fiscal */}
                <div>
                  <p className="text-[10px] font-semibold text-foreground-muted uppercase tracking-wider mb-1.5">
                    Fiscal (starts {MONTH_NAMES[fiscalYearStartMonth]})
                  </p>
                  <div className="grid grid-cols-2 gap-1">
                    {fiscalPresets.map((p) => (
                      <button
                        key={p.key}
                        onClick={() => selectPreset(p.key)}
                        className={`text-left rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                          activePreset === p.key
                            ? "bg-accent/10 text-accent font-medium"
                            : "text-foreground-secondary hover:bg-background-hover hover:text-foreground"
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {mode === "custom" && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-foreground-muted mb-1">From</label>
                    <input
                      type="date"
                      value={customFrom}
                      onChange={(e) => setCustomFrom(e.target.value)}
                      className="w-full rounded border border-border bg-background-secondary px-2 py-1.5 text-xs text-foreground focus:border-accent outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-foreground-muted mb-1">To</label>
                    <input
                      type="date"
                      value={customTo}
                      onChange={(e) => setCustomTo(e.target.value)}
                      className="w-full rounded border border-border bg-background-secondary px-2 py-1.5 text-xs text-foreground focus:border-accent outline-none"
                    />
                  </div>
                </div>
                <button
                  onClick={applyCustom}
                  disabled={!customFrom && !customTo}
                  className="w-full rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Apply Range
                </button>
              </div>
            )}

            {mode === "after" && (
              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] text-foreground-muted mb-1">After date</label>
                  <input
                    type="date"
                    value={customFrom}
                    onChange={(e) => setCustomFrom(e.target.value)}
                    className="w-full rounded border border-border bg-background-secondary px-2 py-1.5 text-xs text-foreground focus:border-accent outline-none"
                  />
                </div>
                <button
                  onClick={applyCustom}
                  disabled={!customFrom}
                  className="w-full rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Apply
                </button>
              </div>
            )}

            {mode === "before" && (
              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] text-foreground-muted mb-1">Before date</label>
                  <input
                    type="date"
                    value={customTo}
                    onChange={(e) => setCustomTo(e.target.value)}
                    className="w-full rounded border border-border bg-background-secondary px-2 py-1.5 text-xs text-foreground focus:border-accent outline-none"
                  />
                </div>
                <button
                  onClick={applyCustom}
                  disabled={!customTo}
                  className="w-full rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Apply
                </button>
              </div>
            )}

            {/* Clear button */}
            {hasValue && (
              <div className="border-t border-border mt-3 pt-2">
                <button
                  onClick={clear}
                  className="text-xs text-foreground-muted hover:text-danger transition-colors"
                >
                  Clear date filter
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
