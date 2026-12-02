"use client";

import { useEffect } from "react";
import { useDateContextStore, type DateContextState } from "@/lib/date-context";
import { useOrgSettings } from "@/hooks/use-org-settings";

/**
 * Primary hook for consuming the global date context.
 *
 * On first render it re-resolves the active preset against the org's fiscal
 * year start month (which may load asynchronously).  This ensures fiscal-aware
 * quarter boundaries are always correct.
 *
 * Returns the resolved `{ startDate, endDate, label, preset }`.
 */
export function useDateContext(): DateContextState {
  const settings = useOrgSettings();
  const resolvePreset = useDateContextStore((s) => s.resolvePreset);
  const preset = useDateContextStore((s) => s.preset);
  const startDate = useDateContextStore((s) => s.startDate);
  const endDate = useDateContextStore((s) => s.endDate);
  const label = useDateContextStore((s) => s.label);

  // Re-resolve whenever the org settings (fiscal year start month) change
  useEffect(() => {
    resolvePreset(settings.fiscalYearStartMonth);
  }, [settings.fiscalYearStartMonth, resolvePreset]);

  return { preset, startDate, endDate, label };
}
