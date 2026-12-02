import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { withTenant } from "@/lib/auth/with-tenant";
import { DEFAULT_USER_TYPE, parseUserType } from "@/lib/auth/user-types";
import { CONFIG_REGISTRY, getOrgConfigSection } from "@/lib/config/registry";
import { db, schema } from "@/lib/db";
import { getEnabledModules } from "@/lib/modules/guards";
import type { NavContext } from "./context";

type RoleViews = Record<string, { hiddenPages?: string[] }>;

/** The signed-in user's navigation inputs, or null when there is no session. Throws when the org's config cannot be read. */
export async function loadNavigationContext(): Promise<NavContext | null> {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return null;

  const [enabledModules, roleViews, user] = await Promise.all([
    getEnabledModules(ctx.orgId),
    getOrgConfigSection(ctx.orgId, "roleViews") as Promise<RoleViews>,
    db
      .select({ name: schema.users.name, email: schema.users.email, userType: schema.users.userType })
      .from(schema.users)
      .where(and(eq(schema.users.id, ctx.userId), eq(schema.users.orgId, ctx.orgId)))
      .limit(1)
      .then((rows) => rows[0] ?? null)
      // API-key callers have no users row.
      .catch(() => null),
  ]);

  const defaults = CONFIG_REGISTRY.roleViews.defaults as RoleViews;
  const restrictions = ctx.role === "admin" ? [] : (roleViews[ctx.role] ?? defaults[ctx.role])?.hiddenPages ?? [];

  return {
    orgId: ctx.orgId,
    userId: ctx.userId,
    role: ctx.role,
    userType: parseUserType(user?.userType) ?? DEFAULT_USER_TYPE,
    userName: user?.name ?? null,
    userEmail: user?.email ?? null,
    enabledModules,
    roleRestrictions: restrictions,
    // add the editors; until then every type and user resolves to today's menu.
    typeLayout: {},
    userOverrides: {},
  };
}
