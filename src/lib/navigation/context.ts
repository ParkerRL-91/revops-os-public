import type { UserType } from "@/lib/auth/user-types";
import type { ModuleKey } from "@/lib/modules/registry";
import { NAV_REGISTRY } from "./registry";
import {
  checkPathAccess,
  pickLanding,
  resolveNavigation,
  type Access,
  type ResolvedSection,
  type TypeLayout,
  type UserOverrides,
} from "./resolve";

export interface NavContext extends Access {
  orgId: string;
  userId: string;
  role: string;
  userType: UserType;
  userName: string | null;
  userEmail: string | null;
  enabledModules: ModuleKey[];
  roleRestrictions: string[];
  typeLayout: TypeLayout;
  userOverrides: UserOverrides;
}

export function resolveSections(nav: NavContext): ResolvedSection[] {
  return resolveNavigation({ ...nav, registry: NAV_REGISTRY });
}

/** Where to send the user instead of `pathname`, or null when they may open it. */
export function redirectFor(nav: NavContext, pathname: string | null): string | null {
  const access = checkPathAccess({ ...nav, registry: NAV_REGISTRY, pathname });
  return access.allowed ? null : access.redirectTo;
}

export function landingFor(nav: NavContext): string {
  return pickLanding({ ...nav, registry: NAV_REGISTRY, landing: nav.typeLayout.landing });
}
