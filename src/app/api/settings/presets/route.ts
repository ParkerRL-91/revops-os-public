import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { CONFIG_PRESETS } from "@/lib/config/presets";

/**
 * GET /api/settings/presets
 *
 * Lists the bundled config presets (id, name, description, bundle). A
 * caller applies one by POSTing `{ bundle: preset.bundle, dryRun }` to
 * /api/settings/import — presets have no separate apply endpoint, so they
 * go through the identical validated/audited/dry-run-able import path as
 * any hand-authored export.
 */
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  return NextResponse.json({
    presets: CONFIG_PRESETS.map(({ id, name, description, bundle }) => ({ id, name, description, bundle })),
  });
}
