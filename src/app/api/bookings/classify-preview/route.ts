import { NextRequest, NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { db, schema } from "@/lib/db";
import { eq, and } from "drizzle-orm";
import { getOrgConfigSection } from "@/lib/config/registry";
import { classifyDeal, getBookingsTypeName, type BookingsConfigForClassify } from "@/lib/bookings/classify";
import { filterGroupSchema } from "@/lib/rules";

const PREVIEW_DEAL_LIMIT = 2000;

// audit-exempt: read-only preview — POST is used only to pass a candidate FilterGroup[] body; no orgConfig or any other row is ever written.
/**
 * POST /api/bookings/classify-preview
 *
 * Read-only classification preview: runs `classifyDeal` over the
 * org's live deals using a CANDIDATE bookings config (rules/types/fallback
 * the admin is editing, not yet saved) so a RevOps manager can see
 * "412 deals -> new_business, 88 -> renewal" before committing a rule
 * change. Never writes anything — no config is persisted, no audit event is
 * logged. Falls back to the currently-saved bookingsConfig for any field the
 * request body omits, so a preview of "just the rules" still resolves a
 * complete, valid classifier.
 */
export async function POST(request: NextRequest) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: "Request body must be an object" }, { status: 400 });
  }

  const candidate = body as Record<string, unknown>;
  const rulesResult = filterGroupSchema
    .array()
    .safeParse(
      Array.isArray(candidate.rules)
        ? candidate.rules.map((r) => (r as { scope?: unknown }).scope)
        : undefined
    );

  const saved = await getOrgConfigSection(ctx.orgId, "bookingsConfig");

  let previewConfig: BookingsConfigForClassify;
  if (Array.isArray(candidate.rules)) {
    if (!rulesResult.success) {
      return NextResponse.json(
        { error: "Invalid rules", fieldErrors: rulesResult.error.flatten().fieldErrors },
        { status: 400 }
      );
    }
    const rules = (candidate.rules as Array<{ id?: string; typeId?: string; scope?: unknown }>).map(
      (r, i) => ({
        id: typeof r.id === "string" ? r.id : `preview-${i}`,
        typeId: typeof r.typeId === "string" ? r.typeId : saved.fallbackTypeId,
        scope: rulesResult.data[i],
      })
    );
    previewConfig = {
      types: saved.types,
      rules,
      fallbackTypeId: typeof candidate.fallbackTypeId === "string" ? candidate.fallbackTypeId : saved.fallbackTypeId,
    };
  } else {
    previewConfig = saved;
  }

  const deals = await db
    .select({ properties: schema.crmObjects.properties })
    .from(schema.crmObjects)
    .where(and(eq(schema.crmObjects.orgId, ctx.orgId), eq(schema.crmObjects.objectType, "deals")))
    .limit(PREVIEW_DEAL_LIMIT);

  const counts = new Map<string, number>();
  for (const deal of deals) {
    const properties = (deal.properties as Record<string, unknown>) ?? {};
    const typeId = classifyDeal(properties, previewConfig);
    counts.set(typeId, (counts.get(typeId) ?? 0) + 1);
  }

  const results = Array.from(counts.entries())
    .map(([typeId, count]) => ({ typeId, name: getBookingsTypeName(typeId, previewConfig.types), count }))
    .sort((a, b) => b.count - a.count);

  return NextResponse.json({
    totalDeals: deals.length,
    truncated: deals.length === PREVIEW_DEAL_LIMIT,
    results,
  });
}
