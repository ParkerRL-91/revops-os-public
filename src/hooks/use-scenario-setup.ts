"use client";

import { useState, useEffect, useCallback } from "react";
import { fetchJson } from "@/lib/fetch-json";
import type { ScenarioSetupState } from "@/lib/forecast/scenario-setup";

interface UseScenarioSetupResult {
  setup: ScenarioSetupState | null;
  loading: boolean;
  error: string | null;
  refetch: () => Promise<void>;
}

/**
 * Fetches a scenario's guided-setup completion state so the wizard
 * and the inline hint banner both render from one source of truth. Refetches
 * whenever the forecast is recomputed or a setup step saves a change — the
 * wizard/pages dispatch `forecast-recomputed` and `scenario-config-changed`.
 * Returns null setup (not an error) when no scenario is selected.
 */
export function useScenarioSetup(scenarioId: string | null): UseScenarioSetupResult {
  const [setup, setSetup] = useState<ScenarioSetupState | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refetch = useCallback(async () => {
    if (!scenarioId) {
      setSetup(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await fetchJson<{ setup: ScenarioSetupState }>(
        `/api/forecast/scenarios/${scenarioId}/setup`
      );
      setSetup(data.setup);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load setup status");
      setSetup(null);
    } finally {
      setLoading(false);
    }
  }, [scenarioId]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  useEffect(() => {
    const handler = () => refetch();
    window.addEventListener("forecast-recomputed", handler);
    window.addEventListener("scenario-config-changed", handler);
    return () => {
      window.removeEventListener("forecast-recomputed", handler);
      window.removeEventListener("scenario-config-changed", handler);
    };
  }, [refetch]);

  return { setup, loading, error, refetch };
}
