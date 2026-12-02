import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { CONFIG_REGISTRY, getOrgConfigSection, isConfigSectionKey, type ConfigSectionKey } from "@/lib/config/registry";
import { writeValidatedConfigSection } from "@/lib/config/write-section";
import {
  CURRENT_EXPORT_FORMAT_VERSION,
  planImport,
  type ConfigExportBundle,
} from "@/lib/config/import-export";
import type { TenantContext } from "@/types";

/**
 * POST /api/settings/import
 *
 * Admin-only. Body: a ConfigExportBundle plus an optional `dryRun` flag
 * (default true — a caller must explicitly ask to apply). Behavior:
 *
 *  - `bundle.formatVersion` newer than this server's `CURRENT_EXPORT_FORMAT_
 *    VERSION` is refused outright (400), even for a dry run — the server
 *    cannot safely reason about an envelope shape from the future.
 *  - Otherwise a diff is always computed (`planImport`): new / changed /
 *    unchanged per section, plus warnings for unknown or secret-bearing
 *    section keys (which are always skipped, never a hard failure).
 *  - With `dryRun: true` (default), the diff/warnings are returned and
 *    NOTHING is written.
 *  - With `dryRun: false`, every non-secret, recognized section in the diff
 *    is applied through `writeValidatedConfigSection` — the same validated +
 *    audited + revisioned path a normal settings PUT uses — merged onto
 *    (not replacing) the org's current config, section by section. A
 *    section that fails validation is skipped with a warning; the import
 *    is not all-or-nothing across sections, since each section write is
 *    already its own atomic, audited operation.
 */
// audit-exempt: delegates to writeValidatedConfigSection (src/lib/config/write-section.ts), which imports @/lib/audit and calls logAuditEvent for every successful write.
export async function POST(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  if (ctx.role !== "admin") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (typeof body !== "object" || body === null) {
    return NextResponse.json({ error: "Request body must be an object" }, { status: 400 });
  }

  const { bundle, dryRun = true } = body as { bundle?: unknown; dryRun?: boolean };

  if (
    typeof bundle !== "object" ||
    bundle === null ||
    typeof (bundle as Record<string, unknown>).formatVersion !== "number" ||
    typeof (bundle as Record<string, unknown>).sections !== "object"
  ) {
    return NextResponse.json(
      { error: "bundle must be an object with a numeric formatVersion and a sections object" },
      { status: 400 }
    );
  }

  const typedBundle = bundle as ConfigExportBundle;

  if (typedBundle.formatVersion > CURRENT_EXPORT_FORMAT_VERSION) {
    return NextResponse.json(
      {
        error: `Bundle formatVersion ${typedBundle.formatVersion} is newer than this server supports (${CURRENT_EXPORT_FORMAT_VERSION}). Refusing to import.`,
      },
      { status: 400 }
    );
  }

  const currentResolved: Partial<Record<ConfigSectionKey, unknown>> = {};
  for (const key of Object.keys(CONFIG_REGISTRY) as ConfigSectionKey[]) {
    currentResolved[key] = await getOrgConfigSection(ctx.orgId, key);
  }

  const plan = planImport(typedBundle, currentResolved);

  if (dryRun || !plan.applicable) {
    return NextResponse.json({ dryRun: true, plan });
  }

  const applied: string[] = [];
  const failed: { key: string; fieldErrors: Record<string, string[] | undefined> }[] = [];

  for (const diff of plan.diffs) {
    if (diff.status === "unchanged") continue;
    if (!isConfigSectionKey(diff.key)) continue; // already warned in planImport

    const partial = diff.after as Record<string, unknown>;
    const result = await writeValidatedConfigSection({
      ctx: ctx as TenantContext,
      key: diff.key,
      partial,
      request,
    });

    if (result.ok) {
      applied.push(diff.key);
    } else {
      failed.push({ key: diff.key, fieldErrors: result.fieldErrors });
    }
  }

  return NextResponse.json({ dryRun: false, plan, applied, failed });
}
