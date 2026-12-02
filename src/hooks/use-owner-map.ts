"use client";

import { useState, useEffect } from "react";

/**
 * Shared hook for resolving HubSpot owner IDs to display names.
 *
 * Fetches /api/crm/owners once and caches the result.
 * Returns a Map<string, string> of owner ID → "FirstName LastName".
 * If the result is empty, retries on next mount (doesn't cache empty maps).
 *
 * Usage:
 *   const { ownerMap, resolveOwner } = useOwnerMap();
 *   const name = resolveOwner("123456"); // "Jane Doe" or fallback
 */

interface Owner {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
}

// Module-level cache to avoid re-fetching across components
let cachedOwnerMap: Map<string, string> | null = null;
let fetchPromise: Promise<Map<string, string>> | null = null;

async function fetchOwners(): Promise<Map<string, string>> {
  if (cachedOwnerMap && cachedOwnerMap.size > 0) return cachedOwnerMap;

  if (fetchPromise) return fetchPromise;

  fetchPromise = fetch("/api/crm/owners")
    .then((r) => r.json())
    .then((data: { owners?: Owner[] }) => {
      const map = new Map<string, string>();
      if (data.owners) {
        for (const o of data.owners) {
          const name = [o.firstName, o.lastName].filter(Boolean).join(" ");
          // Use name if available, fall back to email, fall back to ID
          const displayName = name || o.email || String(o.id);
          map.set(String(o.id), displayName);
        }
      }
      // Only cache if we got results — empty results should retry next time
      if (map.size > 0) {
        cachedOwnerMap = map;
      }
      return map;
    })
    .catch(() => new Map<string, string>())
    .finally(() => {
      fetchPromise = null;
    });

  return fetchPromise;
}

/** Force-refresh the owner cache (e.g., after a sync completes) */
export function invalidateOwnerCache() {
  cachedOwnerMap = null;
  fetchPromise = null;
}

export function useOwnerMap() {
  const [ownerMap, setOwnerMap] = useState<Map<string, string>>(
    cachedOwnerMap || new Map()
  );
  const [loading, setLoading] = useState(!cachedOwnerMap);

  useEffect(() => {
    if (cachedOwnerMap && cachedOwnerMap.size > 0) {
      setOwnerMap(cachedOwnerMap);
      setLoading(false);
      return;
    }

    fetchOwners().then((map) => {
      setOwnerMap(map);
      setLoading(false);
    });
  }, []);

  const resolveOwner = (id: string | null | undefined): string => {
    if (!id) return "Unassigned";
    return ownerMap.get(String(id)) || String(id);
  };

  // Get owners as options for dropdowns: { value: id, label: name }
  const ownerOptions = Array.from(ownerMap.entries()).map(([id, name]) => ({
    value: id,
    label: name,
  }));

  return { ownerMap, resolveOwner, ownerOptions, loading };
}
