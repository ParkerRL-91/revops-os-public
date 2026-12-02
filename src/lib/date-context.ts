"use client";

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { getFiscalQuarter, getFiscalYear } from "@/lib/fiscal";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DatePreset =
  | "current-quarter"
  | "last-quarter"
  | "last-12-months"
  | "year-to-date"
  | "custom";

export interface DateContextState {
  preset: DatePreset;
  startDate: string; // ISO date string YYYY-MM-DD
  endDate: string; // ISO date string YYYY-MM-DD
  label: string;
}

interface DateContextActions {
  /**
   * Resolve a preset into concrete start/end dates using the org's fiscal
   * year start month. Call this whenever the preset changes or when the org
   * settings load for the first time.
   */
  setPreset: (preset: DatePreset, fiscalYearStartMonth?: number) => void;

  /** Set an arbitrary custom date range. */
  setCustomRange: (startDate: string, endDate: string) => void;

  /**
   * Re-resolve the current preset against a (possibly updated) fiscal year
   * start month.  Useful when org settings load after the store initializes.
   */
  resolvePreset: (fiscalYearStartMonth: number) => void;
}

export type DateContextStore = DateContextState & DateContextActions;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function toISODate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Human-readable label for the resolved dates. */
function formatLabel(preset: DatePreset, from: Date, to: Date, quarter?: number): string {
  const fmt = (d: Date) =>
    d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  switch (preset) {
    case "current-quarter":
      return `Q${quarter} ${from.getFullYear()} (${fmt(from)} \u2013 ${fmt(to)})`;
    case "last-quarter":
      return `Q${quarter} ${from.getFullYear()} (${fmt(from)} \u2013 ${fmt(to)})`;
    case "last-12-months":
      return `Last 12 Months (${fmt(from)} \u2013 ${fmt(to)})`;
    case "year-to-date":
      return `Year to Date (${fmt(from)} \u2013 ${fmt(to)})`;
    case "custom":
      return `${fmt(from)} \u2013 ${fmt(to)}`;
  }
}

function resolvePresetDates(
  preset: DatePreset,
  fiscalYearStartMonth: number,
): { startDate: string; endDate: string; label: string } {
  const now = new Date();

  switch (preset) {
    case "current-quarter": {
      const q = getFiscalQuarter(now, fiscalYearStartMonth);
      return {
        startDate: toISODate(q.from),
        endDate: toISODate(q.to),
        label: formatLabel(preset, q.from, q.to, q.quarter),
      };
    }

    case "last-quarter": {
      // Go back to the day before the current quarter starts, then resolve
      const currentQ = getFiscalQuarter(now, fiscalYearStartMonth);
      const dayBefore = new Date(currentQ.from);
      dayBefore.setDate(dayBefore.getDate() - 1);
      const prevQ = getFiscalQuarter(dayBefore, fiscalYearStartMonth);
      return {
        startDate: toISODate(prevQ.from),
        endDate: toISODate(prevQ.to),
        label: formatLabel(preset, prevQ.from, prevQ.to, prevQ.quarter),
      };
    }

    case "last-12-months": {
      const end = now;
      const start = new Date(now);
      start.setFullYear(start.getFullYear() - 1);
      start.setDate(start.getDate() + 1);
      return {
        startDate: toISODate(start),
        endDate: toISODate(end),
        label: formatLabel(preset, start, end),
      };
    }

    case "year-to-date": {
      const fy = getFiscalYear(now, fiscalYearStartMonth);
      return {
        startDate: toISODate(fy.from),
        endDate: toISODate(now),
        label: formatLabel(preset, fy.from, now),
      };
    }

    case "custom":
      // Custom keeps whatever dates are already set — caller provides them
      return { startDate: "", endDate: "", label: "" };
  }
}

// ---------------------------------------------------------------------------
// Default (uses calendar-year Q1 as initial fallback)
// ---------------------------------------------------------------------------

const initialPreset: DatePreset = "current-quarter";
const initialResolved = resolvePresetDates(initialPreset, 1);

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useDateContextStore = create<DateContextStore>()(
  persist(
    (set, get) => ({
      // State
      preset: initialPreset,
      startDate: initialResolved.startDate,
      endDate: initialResolved.endDate,
      label: initialResolved.label,

      // Actions
      setPreset: (preset, fiscalYearStartMonth = 1) => {
        if (preset === "custom") {
          // Don't wipe dates — they'll be set via setCustomRange
          set({ preset });
          return;
        }
        const resolved = resolvePresetDates(preset, fiscalYearStartMonth);
        set({ preset, ...resolved });
      },

      setCustomRange: (startDate, endDate) => {
        const from = new Date(startDate + "T00:00:00");
        const to = new Date(endDate + "T00:00:00");
        set({
          preset: "custom",
          startDate,
          endDate,
          label: formatLabel("custom", from, to),
        });
      },

      resolvePreset: (fiscalYearStartMonth) => {
        const { preset } = get();
        if (preset === "custom") return; // Don't override custom ranges
        const resolved = resolvePresetDates(preset, fiscalYearStartMonth);
        set(resolved);
      },
    }),
    {
      name: "revops-date-context",
      storage: createJSONStorage(() => sessionStorage),
    },
  ),
);
