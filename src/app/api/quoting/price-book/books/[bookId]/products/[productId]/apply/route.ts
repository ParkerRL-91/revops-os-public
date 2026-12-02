import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { assertPricingEnabled } from "@/lib/quoting/capabilities";
import { applyPriceBookAction, type PriceBookAction } from "@/lib/quoting/price-book-admin";
import { errorResponse, isUuid, loadQuotingCaller, readJsonObject } from "@/lib/quoting/route-support";

const ACTIONS = new Set(["activate", "apply_draft", "deactivate"]);
const MESSAGES: Record<string, [number, string]> = {
  not_found: [404, "Price book entry not found."],
  bad_token: [400, "That preview is not for this product and action. Run the preview again."],
  expired: [409, "The preview is more than 10 minutes old. Run it again so it reflects current prices."],
  used: [409, "That preview was already used. Run it again."],
  stale: [409, "The entry changed after the preview. Run the preview again."],
  not_ready: [409, "The preview has not finished yet."],
  terms_needed: [409, "Enter the contract year and uplift for the flagged multi-year lines first."],
  approvals_errors: [409, "Some deals could not be priced in the preview. Run it again once HubSpot answers."],
  price_book_off: [409, "The product price book is off. Turn on Product price book in Settings, Modules, then preview again."],
};

// POST /api/quoting/price-book/books/[bookId]/products/[productId]/apply { action, token } : activate, apply the draft or
// deactivate, using an unused preview under 10 minutes old that matches the current steps.
// Audit-logged by the service.
export async function POST(request: Request, { params }: { params: Promise<{ bookId: string; productId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "change the price book");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;
  const { bookId, productId } = await params;
  if (!isUuid(bookId)) return NextResponse.json({ error: "Price book not found." }, { status: 404 });
  if (!/^\d{1,30}$/.test(productId)) return NextResponse.json({ error: "Not a HubSpot product id." }, { status: 400 });
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  if (typeof body.action !== "string" || !ACTIONS.has(body.action)) return NextResponse.json({ error: "action must be activate, apply_draft or deactivate." }, { status: 400 });
  if (typeof body.token !== "string" || !isUuid(body.token)) return NextResponse.json({ error: "A preview token is required." }, { status: 400 });
  try {
    await assertPricingEnabled(ctx.orgId);
    const result = await applyPriceBookAction({ orgId: ctx.orgId, userId: caller.userId, bookId, productId, action: body.action as PriceBookAction, token: body.token, audit: (event) => logAuditEvent({ ...event, request }) });
    if (result.status !== "applied") {
      const [status, error] = MESSAGES[result.status];
      return NextResponse.json({ error, code: result.status }, { status });
    }
    return NextResponse.json({ entry: result.entry });
  } catch (err) {
    return errorResponse(err, "change the price book");
  }
}
