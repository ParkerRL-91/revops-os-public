import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { after } from "next/server";
import { logAuditEvent } from "@/lib/audit";
import { assertPricingEnabled } from "@/lib/quoting/capabilities";
import { runImpactPreview, startImpactPreview, type PriceBookAction } from "@/lib/quoting/price-book-admin";
import { hubspotPricingClient } from "@/lib/quoting/pricing-support";
import { errorResponse, isUuid, hubspotFor, loadQuotingCaller, readJsonObject } from "@/lib/quoting/route-support";

const ACTIONS = new Set(["activate", "apply_draft", "deactivate"]);
const MESSAGES: Record<string, [number, string]> = {
  not_found: [404, "Price book entry not found."],
  no_draft: [409, "This entry has no saved change to apply."],
  already_active: [409, "This entry is already active."],
  not_active: [409, "This entry is not active."],
  price_book_off: [409, "The product price book is off. Turn on Product price book in Settings, Modules, then preview again."],
};

// POST /api/quoting/price-book/books/[bookId]/products/[productId]/impact { action } : start an impact preview of
// activating, applying the draft or deactivating. It runs after the response; poll
// /api/quoting/price-book/previews/[previewId]. The preview id is the token the apply route needs.
// Nothing is written to HubSpot or to prices.
export async function POST(request: Request, { params }: { params: Promise<{ bookId: string; productId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "preview the price book");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;
  const { bookId, productId } = await params;
  if (!isUuid(bookId)) return NextResponse.json({ error: "Price book not found." }, { status: 404 });
  if (!/^\d{1,30}$/.test(productId)) return NextResponse.json({ error: "Not a HubSpot product id." }, { status: 400 });
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  if (typeof body.action !== "string" || !ACTIONS.has(body.action)) return NextResponse.json({ error: "action must be activate, apply_draft or deactivate." }, { status: 400 });
  const action = body.action as PriceBookAction;
  try {
    await assertPricingEnabled(ctx.orgId);
    const started = await startImpactPreview({ orgId: ctx.orgId, userId: caller.userId, bookId, productId, action });
    if (started.status !== "started") {
      const [status, error] = MESSAGES[started.status];
      return NextResponse.json({ error, code: started.status }, { status });
    }
    const reader = hubspotPricingClient(await hubspotFor(ctx.orgId));
    after(() => runImpactPreview(ctx.orgId, started.previewId, reader));
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.price_book.preview",
      entityType: "quoting_product_price",
      entityId: productId,
      changes: { action: { after: action }, previewId: { after: started.previewId } },
      request,
    });
    return NextResponse.json({ previewId: started.previewId }, { status: 202 });
  } catch (err) {
    return errorResponse(err, "start the price book preview");
  }
}
