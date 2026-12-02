import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { CONFIG_REGISTRY, getOrgConfigSection, type ConfigSectionKey } from "@/lib/config/registry";
import {
  buildExportSections,
  CURRENT_EXPORT_FORMAT_VERSION,
  type ConfigExportBundle,
} from "@/lib/config/import-export";

/**
 * GET /api/settings/export
 *
 * Admin-only. Returns a versioned JSON snapshot of every registered config
 * section's resolved (defaults-merged) value, EXCLUDING any section flagged
 * `containsSecrets` (notificationTransport's Slack webhook / email fields
 * today). This is a read of already-resolved config — it never mutates
 * anything and is not itself an audited write.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const resolved: Partial<Record<ConfigSectionKey, unknown>> = {};
  for (const key of Object.keys(CONFIG_REGISTRY) as ConfigSectionKey[]) {
    resolved[key] = await getOrgConfigSection(ctx.orgId, key);
  }

  const bundle: ConfigExportBundle = {
    formatVersion: CURRENT_EXPORT_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    sections: buildExportSections(resolved),
  };

  return NextResponse.json(bundle);
}
