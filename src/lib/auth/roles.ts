import type { UserRole } from "@/types";

/**
 * Permission-role ordering, safe to import from client components. The server
 * check that turns this into a 403 lives in ./permissions (requireRole).
 * API keys always resolve to "viewer" (see with-tenant.ts), so anything above
 * viewer is closed to them by construction.
 */
const ROLE_RANK: Record<UserRole, number> = { viewer: 0, manager: 1, admin: 2 };

/** True when `role` is at least `minRole`. Unknown or missing roles fail closed. */
export function hasRole(role: string | null | undefined, minRole: UserRole): boolean {
  if (!role || !Object.prototype.hasOwnProperty.call(ROLE_RANK, role)) return false;
  return ROLE_RANK[role as UserRole] >= ROLE_RANK[minRole];
}
