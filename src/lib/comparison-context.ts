import { create } from "zustand";

export type ComparisonPreset =
  | "last-quarter"
  | "same-quarter-last-year"
  | "last-week"
  | "custom";

interface ComparisonState {
  comparisonEnabled: boolean;
  comparisonPreset: ComparisonPreset;
  comparisonStartDate: string;
  comparisonEndDate: string;

  enableComparison: (preset: ComparisonPreset) => void;
  disableComparison: () => void;
  setComparisonPreset: (preset: ComparisonPreset) => void;
  setCustomRange: (start: string, end: string) => void;
}

/**
 * Compute comparison period dates based on preset.
 * Uses the current date as the reference for "last-quarter", "same-quarter-last-year", "last-week".
 */
function computePresetDates(preset: ComparisonPreset): {
  start: string;
  end: string;
} {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth(); // 0-indexed
  const currentQuarter = Math.floor(month / 3);

  switch (preset) {
    case "last-quarter": {
      // Previous quarter
      const prevQ = currentQuarter === 0 ? 3 : currentQuarter - 1;
      const prevYear = currentQuarter === 0 ? year - 1 : year;
      const qStart = new Date(prevYear, prevQ * 3, 1);
      const qEnd = new Date(prevYear, prevQ * 3 + 3, 0); // last day of quarter
      return {
        start: qStart.toISOString().slice(0, 10),
        end: qEnd.toISOString().slice(0, 10),
      };
    }
    case "same-quarter-last-year": {
      const qStart = new Date(year - 1, currentQuarter * 3, 1);
      const qEnd = new Date(year - 1, currentQuarter * 3 + 3, 0);
      return {
        start: qStart.toISOString().slice(0, 10),
        end: qEnd.toISOString().slice(0, 10),
      };
    }
    case "last-week": {
      // Last 7-day period ending yesterday
      const end = new Date(now);
      end.setDate(end.getDate() - 1);
      const start = new Date(end);
      start.setDate(start.getDate() - 6);
      return {
        start: start.toISOString().slice(0, 10),
        end: end.toISOString().slice(0, 10),
      };
    }
    case "custom":
    default:
      return { start: "", end: "" };
  }
}

export const useComparisonStore = create<ComparisonState>((set) => ({
  comparisonEnabled: false,
  comparisonPreset: "last-quarter",
  comparisonStartDate: "",
  comparisonEndDate: "",

  enableComparison: (preset) => {
    const dates = computePresetDates(preset);
    set({
      comparisonEnabled: true,
      comparisonPreset: preset,
      comparisonStartDate: dates.start,
      comparisonEndDate: dates.end,
    });
  },

  disableComparison: () => {
    set({
      comparisonEnabled: false,
      comparisonStartDate: "",
      comparisonEndDate: "",
    });
  },

  setComparisonPreset: (preset) => {
    const dates = computePresetDates(preset);
    set({
      comparisonPreset: preset,
      comparisonStartDate: dates.start,
      comparisonEndDate: dates.end,
    });
  },

  setCustomRange: (start, end) => {
    set({
      comparisonPreset: "custom",
      comparisonStartDate: start,
      comparisonEndDate: end,
    });
  },
}));
