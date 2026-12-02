import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import {
  CONFIG_REGISTRY,
  isConfigSectionKey,
  resolveConfigSection,
  type AnyConfigSectionDef,
} from "@/lib/config/registry";
import { writeValidatedConfigSection } from "@/lib/config/write-section";
import type { TenantContext } from "@/types";

/**
 * GET /api/settings/section/[key]
 *
 * Generic reader for any registered org-config section (see
 * src/lib/config/registry.ts). Returns the section merged with its
 * registered defaults — the same shape each hand-rolled settings route
 * (settings/org, settings/arr-config, ...) already returns.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  if (!isConfigSectionKey(key)) {
    return NextResponse.json({ error: `Unknown config section "${key}"` }, { status: 404 });
  }

  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const def: AnyConfigSectionDef = CONFIG_REGISTRY[key];
  const org = await db.query.organizations.findFirst({
    where: eq(schema.organizations.id, ctx.orgId),
  });

  const orgConfig = (org?.orgConfig as Record<string, unknown>) ?? {};
  const raw = def.sectionStorage === "flat" ? orgConfig : orgConfig[key];
  const config = resolveConfigSection(def, raw);

  return NextResponse.json(config);
}

/**
 * PUT /api/settings/section/[key]
 *
 * Generic writer: admin-gate (per section's `adminOnly`) + Zod validation
 * (field-level errors on failure) + defaults-merge + persist + audit log.
 * Mirrors the admin-gate + validate + logAuditEvent pattern of
 * src/app/api/settings/arr-config/route.ts.
 */
// audit-exempt: delegates to writeValidatedConfigSection (src/lib/config/write-section.ts), which imports @/lib/audit and calls logAuditEvent for every successful write.
export async function PUT(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: "Request body must be an object" }, { status: 400 });
  }

  const result = await writeValidatedConfigSection({
    ctx: ctx as TenantContext,
    key,
    partial: body as Record<string, unknown>,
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
