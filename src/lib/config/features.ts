/**
 * Dark-launch feature flags
 *
 * `orgConfig.features` is a flat map of flag key -> boolean, registered on
 * `CONFIG_REGISTRY` exactly like every other section (defaults-merge,
 * validated, audited, revisioned). Every flag defaults to `false`: an org
 * with no `features` key stored (i.e. every org today) resolves every flag
 * to off, so merging this section changes nothing until an admin explicitly
 * flips one. Callers gate a surface with code-level fallthrough
 * `isFeatureEnabled` never throws and never treats an unknown flag key as
 * anything other than off.
 *
 * This also doubles as the demonstrator for <ConfigSectionPanel>: the
 * schema is a `z.record(string, boolean)`, one of the ~6 field kinds
 * `json-schema-lite.ts` describes, so the flags list renders as a generic
 * form with zero bespoke React.
 */

import { getOrgConfigSection } from "./registry";

export type { KnownFeatureFlag } from "./registry";
export { KNOWN_FEATURE_FLAGS } from "./registry";

/**
 * Resolve whether a feature flag is enabled for an org. Absent config, an
 * absent key, or a malformed stored value all resolve to `false` — the
 * fallthrough is always "off," never a throw. This is the only supported way
 * to gate a dark-launched surface; never read `orgConfig.features` directly.
 */
export async function isFeatureEnabled(orgId: string, key: string): Promise<boolean> {
  const features = await getOrgConfigSection(orgId, "features");
  return features[key] === true;
}
