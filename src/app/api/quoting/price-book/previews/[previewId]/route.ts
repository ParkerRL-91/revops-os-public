import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { assertPricingEnabled } from "@/lib/quoting/capabilities";
import { getPreview, PREVIEW_TTL_MS } from "@/lib/quoting/price-book-admin";
import { errorResponse, isUuid, notFound } from "@/lib/quoting/route-support";

// GET /api/quoting/price-book/previews/[previewId] : a preview's status and result.
export async function GET(_request: Request, { params }: { params: Promise<{ previewId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "preview the price book");
  if (denied) return denied;
  const { previewId } = await params;
  if (!isUuid(previewId)) return notFound("Preview");
  try {
    await assertPricingEnabled(ctx.orgId);
    const preview = await getPreview(ctx.orgId, previewId);
    if (!preview) return notFound("Preview");
    return NextResponse.json({
      preview: {
        id: preview.id,
        productId: preview.productId,
        action: preview.action,
        status: preview.status,
        result: preview.result,
        error: preview.error,
        createdAt: preview.createdAt.toISOString(),
        expiresAt: new Date(preview.createdAt.getTime() + PREVIEW_TTL_MS).toISOString(),
        used: preview.usedAt !== null,
      },
    });
  } catch (err) {
    return errorResponse(err, "load the price book preview");
  }
}
