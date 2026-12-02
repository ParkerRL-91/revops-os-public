import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { CONFIG_REGISTRY, isConfigSectionKey, type AnyConfigSectionDef } from "@/lib/config/registry";
import { listConfigRevisions } from "@/lib/config/revisions";

/**
 * GET /api/settings/section/[key]/revisions
 *
 * Revision history for a registered org-config section, most recent first.
 * Same admin gate as the section's PUT — history is only visible to who
 * could have changed it. Read-only: never writes a revision.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  if (!isConfigSectionKey(key)) {
    return NextResponse.json({ error: `Unknown config section "${key}"` }, { status: 404 });
  }

  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const def: AnyConfigSectionDef = CONFIG_REGISTRY[key];
  if (def.adminOnly && ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const revisions = await listConfigRevisions(ctx.orgId, key);
  return NextResponse.json({ revisions });
}
