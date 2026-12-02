"use client";

import { create } from "zustand";

export type DateRange =
  | "this_month"
  | "this_quarter"
  | "this_year"
  | "last_month"
  | "last_quarter"
  | "last_year"
  | "last_30_days"
  | "last_90_days"
  | "custom";

export interface GlobalFilters {
  dateRange: DateRange;
  customStartDate: string | null;
  customEndDate: string | null;
  pipelineIds: string[]; // empty = all
  ownerIds: string[]; // empty = all
  dealStages: string[]; // empty = all
}

interface FilterStore {
  filters: GlobalFilters;
  setDateRange: (range: DateRange) => void;
  setCustomDates: (start: string, end: string) => void;
  setPipelines: (ids: string[]) => void;
  setOwners: (ids: string[]) => void;
  setDealStages: (stages: string[]) => void;
  clearFilters: () => void;
}

const defaultFilters: GlobalFilters = {
  dateRange: "this_quarter",
  customStartDate: null,
  customEndDate: null,
  pipelineIds: [],
  ownerIds: [],
  dealStages: [],
};

export const useFilterStore = create<FilterStore>((set) => ({
  filters: defaultFilters,

  setDateRange: (range) =>
    set((state) => ({
      filters: { ...state.filters, dateRange: range, customStartDate: null, customEndDate: null },
    })),

  setCustomDates: (start, end) =>
    set((state) => ({
      filters: { ...state.filters, dateRange: "custom", customStartDate: start, customEndDate: end },
    })),

  setPipelines: (ids) =>
    set((state) => ({ filters: { ...state.filters, pipelineIds: ids } })),

  setOwners: (ids) =>
    set((state) => ({ filters: { ...state.filters, ownerIds: ids } })),

  setDealStages: (stages) =>
    set((state) => ({ filters: { ...state.filters, dealStages: stages } })),

  clearFilters: () => set({ filters: defaultFilters }),
}));
