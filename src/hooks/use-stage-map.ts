"use client";

import { useState, useEffect } from "react";

/**
 * Shared hook for resolving HubSpot pipeline/stage IDs to display labels.
 *
 * Fetches /api/pipelines once and caches the result at module level.
 * Returns a Map<string, string> of stage/pipeline ID → human-readable label.
 *
 * Usage:
 *   const { resolveStage, stageOptions } = useStageMap();
 *   const label = resolveStage("1000001"); // "Proposal" or falls back to the raw ID
 */

interface Stage {
  id: string;
  label: string;
}

interface Pipeline {
  id: string;
  label: string;
  stages: Stage[];
}

// Module-level cache to avoid re-fetching across components
let cachedStageMap: Map<string, string> | null = null;
let fetchPromise: Promise<Map<string, string>> | null = null;

async function fetchStages(): Promise<Map<string, string>> {
  if (cachedStageMap) return cachedStageMap;

  if (fetchPromise) return fetchPromise;

  fetchPromise = fetch("/api/pipelines")
    .then((r) => r.json())
    .then((data: { pipelines?: Pipeline[] }) => {
      const map = new Map<string, string>();
      for (const p of data.pipelines ?? []) {
        map.set(p.id, p.label);
        for (const s of p.stages ?? []) {
          map.set(s.id, s.label);
        }
      }
      cachedStageMap = map;
      return map;
    })
    .catch(() => new Map<string, string>())
    .finally(() => {
      fetchPromise = null;
    });

  return fetchPromise;
}

export function useStageMap() {
  const [stageMap, setStageMap] = useState<Map<string, string>>(
    cachedStageMap || new Map()
  );
  const [loading, setLoading] = useState(!cachedStageMap);

  useEffect(() => {
    if (cachedStageMap) {
      setStageMap(cachedStageMap);
      setLoading(false);
      return;
    }

    fetchStages().then((map) => {
      setStageMap(map);
      setLoading(false);
    });
  }, []);

  const resolveStage = (id: string | null | undefined): string => {
    if (!id) return "Unknown";
    return stageMap.get(String(id)) || String(id);
  };

  // All stages as dropdown options: { value: id, label: name }
  const stageOptions = Array.from(stageMap.entries()).map(([id, label]) => ({
    value: id,
    label,
  }));

  return { stageMap, resolveStage, stageOptions, loading };
}
