"use client";

/**
 * Hook: useFieldLabels
 *
 * Fetches the CRM schema from /api/schema and provides a label resolver
 * that maps API field names → human-readable display names.
 *
 * Caches the schema at the module level so multiple components on the
 * same page share a single fetch.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { resolveFieldLabel, FIELD_LABEL_MAP } from "@/lib/field-labels";

interface SchemaProperty {
  name: string;
  label: string;
  type: string;
}

interface CrmSchema {
  objectTypes: string[];
  properties: Record<string, SchemaProperty[]>;
}

// ─── Module-level cache ─────────────────────────────────────────
let cachedLabels: Record<string, string> | null = null;
let fetchPromise: Promise<Record<string, string>> | null = null;

async function fetchSchemaLabels(): Promise<Record<string, string>> {
  if (cachedLabels) return cachedLabels;
  if (fetchPromise) return fetchPromise;

  fetchPromise = (async () => {
    try {
      const res = await fetch("/api/schema");
      if (!res.ok) return { ...FIELD_LABEL_MAP };

      const schema: CrmSchema = await res.json();
      const labels: Record<string, string> = { ...FIELD_LABEL_MAP };

      // Merge all object type properties into a flat label map.
      // If the same API name appears in multiple object types, last wins
      // (but labels should be consistent across types).
      for (const objectType of Object.keys(schema.properties)) {
        for (const prop of schema.properties[objectType]) {
          if (prop.label) {
            labels[prop.name] = prop.label;
          }
        }
      }

      cachedLabels = labels;
      return labels;
    } catch {
      return { ...FIELD_LABEL_MAP };
    } finally {
      fetchPromise = null;
    }
  })();

  return fetchPromise;
}

/**
 * Returns a `getLabel(apiName)` function that resolves field API names
 * to display labels. Uses schema from /api/schema when available,
 * falls back to the static FIELD_LABEL_MAP and auto-label.
 */
export function useFieldLabels() {
  const [schemaLabels, setSchemaLabels] = useState<Record<string, string>>(
    cachedLabels ?? FIELD_LABEL_MAP
  );
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    fetchSchemaLabels().then((labels) => {
      if (mounted.current) setSchemaLabels(labels);
    });
    return () => {
      mounted.current = false;
    };
  }, []);

  const getLabel = useCallback(
    (apiName: string): string => resolveFieldLabel(apiName, schemaLabels),
    [schemaLabels]
  );

  return { getLabel, schemaLabels };
}
