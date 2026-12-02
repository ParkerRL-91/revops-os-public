"use client";

import { useState, useEffect } from "react";
import { type OrgSettings, DEFAULT_ORG_SETTINGS } from "@/lib/fiscal";

let cachedSettings: OrgSettings | null = null;
let fetchPromise: Promise<OrgSettings> | null = null;

function fetchSettings(): Promise<OrgSettings> {
  if (cachedSettings) return Promise.resolve(cachedSettings);
  if (fetchPromise) return fetchPromise;
  fetchPromise = fetch("/api/settings/org")
    .then((r) => r.json())
    .then((d) => {
      cachedSettings = { ...DEFAULT_ORG_SETTINGS, ...d };
      return cachedSettings!;
    })
    .catch(() => {
      cachedSettings = { ...DEFAULT_ORG_SETTINGS };
      return cachedSettings!;
    })
    .finally(() => {
      fetchPromise = null;
    });
  return fetchPromise;
}

/**
 * Hook to get org settings (fiscal year start month, currency, etc.).
 * Uses module-level cache to avoid duplicate fetches across components.
 */
export function useOrgSettings() {
  const [settings, setSettings] = useState<OrgSettings>(
    cachedSettings ?? { ...DEFAULT_ORG_SETTINGS }
  );

  useEffect(() => {
    fetchSettings().then(setSettings);
  }, []);

  return settings;
}
