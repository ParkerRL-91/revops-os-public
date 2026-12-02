import { NextResponse } from "next/server";
import type { UserRole } from "@/types";
import { hasRole } from "./roles";

/**
 * Route-level role gate. Returns a 403 response to send back, or
 * null when the caller's role is sufficient:
 *
 *   const denied = requireRole(ctx, "manager", "run recipes");
 *   if (denied) return denied;
 *
 * Shared by the recipe routes and intended for GTM and Quoting routes, which
 * today check `ctx.role` inline.
 */
export function requireRole(
  ctx: { role: string | null | undefined },
  minRole: UserRole,
  action?: string
): NextResponse | null {
  if (hasRole(ctx.role, minRole)) return null;
  const label = minRole.charAt(0).toUpperCase() + minRole.slice(1);
  return NextResponse.json(
    { error: `${label} access is required${action ? ` to ${action}` : ""}`, requiredRole: minRole },
    { status: 403 }
  );
}
