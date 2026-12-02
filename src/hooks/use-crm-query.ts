"use client";

import { useState, useEffect, useCallback } from "react";

interface QueryResult {
  data: Record<string, unknown>[];
  loading: boolean;
  error: string | null;
  refetch: () => void;
}

type QueryBody = { data?: Record<string, unknown>[]; error?: string; message?: string };

// An HTTP error or a body that is not JSON must surface as an error, never as
// empty data.
async function readQueryBody(r: Response): Promise<QueryBody> {
  const d = (await r.json().catch(() => null)) as QueryBody | null;
  if (!r.ok || d === null) {
    throw new Error(d?.error || d?.message || `Request failed (${r.status})`);
  }
  return d;
}

/**
 * Hook to query CRM data via recipes or pre-built reports.
 * Runs a recipe by ID and returns the result rows.
 */
export function useRecipeRun(recipeId: string | null): QueryResult {
  const [data, setData] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const execute = useCallback((signal?: AbortSignal) => {
    if (!recipeId) return;
    setLoading(true);
    setError(null);
    fetch(`/api/recipes/${recipeId}/run`, { method: "POST", signal })
      .then(readQueryBody)
      .then((d) => {
        if (d.error) {
          setError(d.error);
          setData([]);
        } else {
          setData(d.data || []);
        }
      })
      .catch((e: Error) => {
        if (e.name === "AbortError") return; // unmounted — don't set state
        setError(e.message);
        setData([]);
      })
      .finally(() => {
        if (!signal?.aborted) setLoading(false);
      });
  }, [recipeId]);

  /** Public refetch — no AbortController, for manual caller use */
  const refetch = useCallback(() => execute(), [execute]);

  useEffect(() => {
    const controller = new AbortController();
    execute(controller.signal);
    return () => controller.abort();
  }, [execute]);

  return { data, loading, error, refetch };
}

/**
 * Hook to query CRM objects directly via a lightweight API.
 * Fetches aggregated data for dashboard widgets.
 */
export interface CrmFilterSpec {
  field: string;
  op: string;
  value: string | string[];
}

export function useCrmQuery(
  objectType: string,
  query?: {
    groupBy?: string;
    aggregation?: string;
    dateGranularity?: string;
    fields?: string;
    filters?: Record<string, string>;
    advancedFilters?: CrmFilterSpec[];
  }
): QueryResult {
  const [data, setData] = useState<Record<string, unknown>[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const queryKey = JSON.stringify({ objectType, query });

  const execute = useCallback((signal?: AbortSignal) => {
    if (!objectType) {
      setLoading(false);
      setData([]);
      return;
    }
    setLoading(true);
    setError(null);

    const params = new URLSearchParams({ objectType });
    if (query?.groupBy) params.set("groupBy", query.groupBy);
    if (query?.aggregation) params.set("aggregation", query.aggregation);
    if (query?.dateGranularity) params.set("dateGranularity", query.dateGranularity);
    if (query?.fields) params.set("fields", query.fields);
    if (query?.filters) {
      for (const [k, v] of Object.entries(query.filters)) {
        params.set(`filter_${k}`, v);
      }
    }
    if (query?.advancedFilters && query.advancedFilters.length > 0) {
      params.set("filters", JSON.stringify(query.advancedFilters));
    }

    fetch(`/api/crm/query?${params.toString()}`, { signal })
      .then(readQueryBody)
      .then((d) => {
        if (d.error) {
          setError(d.error);
          setData([]);
        } else {
          setData(d.data || []);
        }
      })
      .catch((e: Error) => {
        if (e.name === "AbortError") return; // unmounted — don't set state
        setError(e.message);
        setData([]);
      })
      .finally(() => {
        if (!signal?.aborted) setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey]);

  /** Public refetch — no AbortController, for manual caller use */
  const refetch = useCallback(() => execute(), [execute]);

  useEffect(() => {
    const controller = new AbortController();
    execute(controller.signal);
    return () => controller.abort();
  }, [execute]);

  return { data, loading, error, refetch };
}
