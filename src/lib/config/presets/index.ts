/**
 * Bundled config presets
 *
 * Static JSON files, each wrapping a `ConfigExportBundle` in the exact shape
 * `/api/settings/export` produces. Presets are applied through the SAME
 * `/api/settings/import` route as any hand-authored export — there is no
 * separate "apply preset" code path, so a preset gets the identical
 * validation, dry-run diff, merge-only semantics, and audit trail as any
 * other import.
 */

import saasArrStarter from "./saas-arr-starter.json";
import servicesOneTimeStarter from "./services-one-time-starter.json";
import type { ConfigExportBundle } from "../import-export";

export interface ConfigPreset {
  id: string;
  name: string;
  description: string;
  bundle: ConfigExportBundle;
}

export const CONFIG_PRESETS: ConfigPreset[] = [
  { id: "saas-arr-starter", ...saasArrStarter },
  { id: "services-one-time-starter", ...servicesOneTimeStarter },
];

export function getConfigPreset(id: string): ConfigPreset | undefined {
  return CONFIG_PRESETS.find((preset) => preset.id === id);
}
