import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { CONFIG_REGISTRY, isConfigSectionKey, type AnyConfigSectionDef } from "@/lib/config/registry";
import { getConfigRevision } from "@/lib/config/revisions";
import { writeValidatedConfigSection } from "@/lib/config/write-section";
import type { TenantContext } from "@/types";

/**
 * POST /api/settings/section/[key]/revert/[version]
 *
 * Restore a prior revision's config as the section's current value. This is
 * NOT a destructive rewrite of history — it is a normal validated write (see
 * writeValidatedConfigSection) whose input is a past revision's full config,
 * so reverting itself appends a new revision row and a new audit entry. The
 * reverted-to revision row is untouched.
 */
// audit-exempt: delegates to writeValidatedConfigSection (src/lib/config/write-section.ts), which imports @/lib/audit and calls logAuditEvent for every successful write.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ key: string; version: string }> }
) {
  const { key, version: versionParam } = await params;
  if (!isConfigSectionKey(key)) {
    return NextResponse.json({ error: `Unknown config section "${key}"` }, { status: 404 });
  }

  const version = Number.parseInt(versionParam, 10);
  if (!Number.isInteger(version) || version < 1) {
    return NextResponse.json({ error: "Invalid revision version" }, { status: 400 });
  }

  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const def: AnyConfigSectionDef = CONFIG_REGISTRY[key];
  if (def.adminOnly && ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const revision = await getConfigRevision(ctx.orgId, key, version);
  if (!revision) {
    return NextResponse.json({ error: "Revision not found" }, { status: 404 });
  }

  if (typeof revision.config !== "object" || revision.config === null || Array.isArray(revision.config)) {
    return NextResponse.json({ error: "Stored revision is not a valid config object" }, { status: 500 });
  }

  const result = await writeValidatedConfigSection({
    ctx: ctx as TenantContext,
    key,
    partial: revision.config as Record<string, unknown>,
    request,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: "Validation failed", fieldErrors: result.fieldErrors },
      { status: 400 }
    );
  }

  return NextResponse.json(result.merged);
}
