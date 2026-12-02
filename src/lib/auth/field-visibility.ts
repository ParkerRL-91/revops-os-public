/**
 * Role-Based Field Visibility — RevOps OS
 *
 * Controls which CRM fields are visible based on user role.
 * Configuration stored in org.orgConfig.fieldVisibility JSONB, keyed by
 * "{objectType}.{fieldName}" (e.g. "deals.amount") and enforced in the
 * CRM query path via `filterFieldsByRole` — see src/app/api/crm/query/route.ts.
 *
 * Role hierarchy matches the app-wide UserRole type (src/types/index.ts):
 * viewer < manager < admin.
 *
 * Usage:
 *   import { filterFieldsByRole } from "@/lib/auth/field-visibility";
 *   const visible = filterFieldsByRole(properties, visibility, role);
 */

export type FieldVisibilityConfig = Record<string, "viewer" | "manager" | "admin">;

const ROLE_LEVELS: Record<string, number> = {
  viewer: 0,
  manager: 1,
  admin: 2,
};

/**
 * Filter an object's properties based on field visibility config and user role.
 * Fields not in the config are visible to everyone.
 */
export function filterFieldsByRole(
  properties: Record<string, unknown>,
  visibilityConfig: FieldVisibilityConfig | null | undefined,
  userRole: string
): Record<string, unknown> {
  if (!visibilityConfig || Object.keys(visibilityConfig).length === 0) {
    return properties;
  }

  const userLevel = ROLE_LEVELS[userRole] ?? 0;
  const filtered: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(properties)) {
    const requiredRole = visibilityConfig[key];
    if (!requiredRole) {
      // No restriction — everyone can see
      filtered[key] = value;
    } else {
      const requiredLevel = ROLE_LEVELS[requiredRole] ?? 0;
      if (userLevel >= requiredLevel) {
        filtered[key] = value;
      }
      // else: field is hidden for this role
    }
  }

  return filtered;
}

/**
 * Extract the per-object-type slice of a global visibility config.
 *
 * The persisted config (org.orgConfig.fieldVisibility) is keyed by
 * "{objectType}.{fieldName}" so a single config can cover deals, contacts,
 * companies, etc. without collisions (e.g. "deals.amount" vs "companies.amount").
 * This strips the object-type prefix down to a plain field-keyed config
 * suitable for `filterFieldsByRole`/`getRestrictedFields`.
 */
export function scopeVisibilityConfig(
  globalConfig: Record<string, "viewer" | "manager" | "admin"> | null | undefined,
  objectType: string
): FieldVisibilityConfig {
  if (!globalConfig) return {};

  const prefix = `${objectType}.`;
  const scoped: FieldVisibilityConfig = {};

  for (const [key, role] of Object.entries(globalConfig)) {
    if (key.startsWith(prefix)) {
      scoped[key.slice(prefix.length)] = role;
    }
  }

  return scoped;
}

/**
 * Get the list of restricted fields for a given role.
 */
export function getRestrictedFields(
  visibilityConfig: FieldVisibilityConfig | null | undefined,
  userRole: string
): string[] {
  if (!visibilityConfig) return [];

  const userLevel = ROLE_LEVELS[userRole] ?? 0;
  const restricted: string[] = [];

  for (const [field, requiredRole] of Object.entries(visibilityConfig)) {
    const requiredLevel = ROLE_LEVELS[requiredRole] ?? 0;
    if (userLevel < requiredLevel) {
      restricted.push(field);
    }
  }

  return restricted;
}
