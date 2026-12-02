"use client";

import { useState, useEffect } from "react";
import { fetchJson } from "@/lib/fetch-json";
import type { PrerequisiteState } from "@/lib/onboarding/prerequisites";

interface UsePrerequisitesResult {
  data: PrerequisiteState | null;
  error: string | null;
  loading: boolean;
}

/**
 * Fetches platform setup state (HubSpot connected, last sync, object counts,
 * quotas, scenarios) so a page can distinguish *not set up* from *genuinely
 * empty* from *error*. `error` being non-null is distinct from `data` having
 * zero counts — callers must render the four states separately.
 */
export function usePrerequisites(): UsePrerequisitesResult {
  const [data, setData] = useState<PrerequisiteState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetchJson<PrerequisiteState>("/api/setup/prerequisites")
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Failed to load setup status");
        setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { data, error, loading };
}
