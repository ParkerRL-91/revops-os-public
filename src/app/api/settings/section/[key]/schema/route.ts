import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { CONFIG_REGISTRY, isConfigSectionKey, type AnyConfigSectionDef } from "@/lib/config/registry";
import { describeSectionSchema } from "@/lib/config/json-schema-lite";

/**
 * GET /api/settings/section/[key]/schema
 *
 * Field descriptors for <ConfigSectionPanel>: the registry's Zod
 * schema, hand-rolled into a small UI-oriented shape (src/lib/config/
 * json-schema-lite.ts) plus the section's registered uiHints. This is
 * metadata only — never the section's stored value — so it is safe to fetch
 * once per section and does not change the existing GET .../[key] response
 * shape any hand-rolled caller might already read.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  if (!isConfigSectionKey(key)) {
    return NextResponse.json({ error: `Unknown config section "${key}"` }, { status: 404 });
  }

  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  const def: AnyConfigSectionDef = CONFIG_REGISTRY[key];
  const { fields } = describeSectionSchema(def.key, def.schema);
  // A bare record/array section schema (e.g. `features`) describes as a
  // single field whose key equals the section key — the panel must bind
  // that field to the section's WHOLE resolved value, not a nested property
  // of it. An object-schema section (e.g. `arrConfig`) never collides with
  // this because its own field keys are the object's named properties.
  const isWholeSectionField = fields.length === 1 && fields[0].key === def.key;

  return NextResponse.json({
    key: def.key,
    description: def.description,
    adminOnly: def.adminOnly,
    uiHints: def.uiHints ?? null,
    fields,
    isWholeSectionField,
  });
}
