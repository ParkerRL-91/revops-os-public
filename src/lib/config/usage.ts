/**
 * Config-usage telemetry
 *
 * Read-only visibility into which registered `orgConfig` sections an org has
 * actually configured away from the default, to guide which defaults the
 * next configurability task should focus on. This module never computes
 * anything used by an engine — it only inspects the stored JSONB shape and
 * reports presence.
 *
 * "Set" means the section's resolved value (raw stored value merged with
 * defaults via `resolveConfigSection`, the same function every read path
 * uses) differs from the section's resolved value with nothing stored at
 * all. This is deliberately NOT a shallow "is the raw key present/non-empty"
 * check — writing a section back to its own default shape (e.g. `PUT
 * {registry: []}` on `tags`, which is exactly `DEFAULT_TAGS_CONFIG`) must
 * report as not-set, the same way an org that never touched Settings does,
 * because both produce byte-identical resolved output.
 */

import { CONFIG_REGISTRY, resolveConfigSection, type AnyConfigSectionDef, type ConfigSectionKey } from "./registry";

export interface ConfigSectionUsage {
  key: ConfigSectionKey;
  description: string;
  isSet: boolean;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const aKeys = Object.keys(a as Record<string, unknown>);
    const bKeys = Object.keys(b as Record<string, unknown>);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((k) =>
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])
    );
  }
  return false;
}

function isSectionSet(def: AnyConfigSectionDef, raw: unknown): boolean {
  if (raw === undefined || raw === null) return false;
  const resolvedWithRaw = resolveConfigSection(def, raw);
  const resolvedDefault = resolveConfigSection(def, undefined);
  return !deepEqual(resolvedWithRaw, resolvedDefault);
}

/**
 * Pure function over an already-loaded `orgConfig` blob — no DB access, so
 * it composes with any caller that already has `orgConfig` in hand (a
 * telemetry route, a batch report, a test).
 */
export function computeConfigUsage(orgConfig: Record<string, unknown> | null | undefined): ConfigSectionUsage[] {
  const config = orgConfig ?? {};
  const keys = Object.keys(CONFIG_REGISTRY) as ConfigSectionKey[];

  return keys.map((key) => {
    const def: AnyConfigSectionDef = CONFIG_REGISTRY[key];
    const raw = def.sectionStorage === "flat" ? flatSectionRaw(config, key) : config[key];
    return {
      key,
      description: def.description,
      isSet: isSectionSet(def, raw),
    };
  });
}

// The only "flat" section today is notificationTransport, whose fields
// (slackWebhookUrl, emailFrom, emailRecipients) live at orgConfig's top
// level rather than nested under orgConfig.notificationTransport. Surface
// them as a nested object matching the section's own schema shape so
// isSectionSet can resolve/compare it exactly like every other section.
function flatSectionRaw(orgConfig: Record<string, unknown>, key: ConfigSectionKey): unknown {
  if (key !== "notificationTransport") return orgConfig[key];
  const { slackWebhookUrl, emailFrom, emailRecipients } = orgConfig as {
    slackWebhookUrl?: unknown;
    emailFrom?: unknown;
    emailRecipients?: unknown;
  };
  if (slackWebhookUrl === undefined && emailFrom === undefined && emailRecipients === undefined) {
    return undefined;
  }
  return { slackWebhookUrl, emailFrom, emailRecipients };
}

export interface ConfigUsageSummary {
  totalSections: number;
  configuredSections: number;
  sections: ConfigSectionUsage[];
}

export function summarizeConfigUsage(orgConfig: Record<string, unknown> | null | undefined): ConfigUsageSummary {
  const sections = computeConfigUsage(orgConfig);
  return {
    totalSections: sections.length,
    configuredSections: sections.filter((s) => s.isSet).length,
    sections,
  };
}
