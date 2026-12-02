import { NextResponse } from "next/server";
import { redirect } from "next/navigation";
import { getOrgConfigSection } from "@/lib/config/registry";
import { withTenant } from "@/lib/auth/with-tenant";
import { MODULE_KEYS, type ModuleKey } from "./registry";

export async function getEnabledModules(orgId: string): Promise<ModuleKey[]> {
  const { enabled } = await getOrgConfigSection(orgId, "modules");
  return MODULE_KEYS.filter((key) => enabled[key]);
}

export async function isModuleEnabled(orgId: string, key: ModuleKey): Promise<boolean> {
  return (await getEnabledModules(orgId)).includes(key);
}

/**
 * API-route gate, in the style of requireRole: a 404 response to send back
 * when the org has the module off, or null when it is on.
 *
 *   const denied = await withModule(ctx, "gtm");
 *   if (denied) return denied;
 */
export async function withModule(
  ctx: { orgId: string },
  key: ModuleKey
): Promise<NextResponse | null> {
  if (await isModuleEnabled(ctx.orgId, key)) return null;
  return NextResponse.json(
    { error: `The ${key} module is not enabled for this organization` },
    { status: 404 }
  );
}

/** Server-layout gate: redirects home with a notice when the module is off. */
export async function requireModule(key: ModuleKey): Promise<void> {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) redirect("/login");
  if (!(await isModuleEnabled((ctx as { orgId: string }).orgId, key))) {
    redirect("/?notice=module-disabled");
  }
}
