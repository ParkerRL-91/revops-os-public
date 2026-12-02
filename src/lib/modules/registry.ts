export const MODULE_KEYS = ["revops", "gtm", "quoting"] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

export interface ModuleDef {
  label: string;
  description: string;
  routePrefixes: readonly string[];
  apiPrefixes: readonly string[];
  subCapabilities: readonly string[];
}

export const MODULE_REGISTRY: Record<ModuleKey, ModuleDef> = {
  revops: {
    label: "RevOps",
    description:
      "Pipeline, forecasting, revenue recognition, team performance, subscriptions and reporting on HubSpot data.",
    routePrefixes: [],
    apiPrefixes: [],
    subCapabilities: [],
  },
  gtm: {
    label: "GTM",
    description: "Prospecting plays, buying-signal monitors, candidate lists and credit budgets.",
    routePrefixes: ["/gtm"],
    apiPrefixes: ["/api/gtm"],
    subCapabilities: [],
  },
  quoting: {
    label: "Quoting",
    description: "Quotes built from a product catalog, with rules and approvals.",
    routePrefixes: ["/quoting"],
    apiPrefixes: ["/api/quoting"],
    subCapabilities: ["pricing"],
  },
};

export function isModuleKey(value: string): value is ModuleKey {
  return (MODULE_KEYS as readonly string[]).includes(value);
}
