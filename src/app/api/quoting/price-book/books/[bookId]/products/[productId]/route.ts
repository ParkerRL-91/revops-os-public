import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { assertPricingEnabled } from "@/lib/quoting/capabilities";
import { deletePriceBookEntry, savePriceBookEntry } from "@/lib/quoting/price-book-admin";
import { errorResponse, isUuid, loadQuotingCaller, readJsonObject } from "@/lib/quoting/route-support";

type Ctx = { params: Promise<{ bookId: string; productId: string }> };
const PRODUCT_ID = /^\d{1,30}$/;

// PUT /api/quoting/price-book/books/[bookId]/products/[productId] : save a product's price book entry. A new or inactive
// entry is saved inactive; a change to an active entry waits as a draft until it is previewed and
// applied. Writes are audit-logged by the service.
export async function PUT(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "edit the price book");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;
  const { bookId, productId } = await params;
  if (!isUuid(bookId)) return NextResponse.json({ error: "Price book not found." }, { status: 404 });
  if (!PRODUCT_ID.test(productId)) return NextResponse.json({ error: "Not a HubSpot product id." }, { status: 400 });
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const productName = typeof body.productName === "string" ? body.productName.trim().slice(0, 255) : "";
  if (!productName) return NextResponse.json({ error: "productName is required." }, { status: 400 });
  try {
    await assertPricingEnabled(ctx.orgId);
    const saved = await savePriceBookEntry({
      orgId: ctx.orgId,
      userId: caller.userId,
      bookId,
      productId,
      productName,
      productSku: typeof body.productSku === "string" && body.productSku.trim() ? body.productSku.trim().slice(0, 100) : null,
      steps: body.steps,
      minLine: body.minLine ?? null,
      notes: typeof body.notes === "string" && body.notes.trim() ? body.notes.trim().slice(0, 2000) : null,
      audit: (event) => logAuditEvent({ ...event, request }),
    });
    if (saved.status === "book_not_found") return NextResponse.json({ error: "Price book not found." }, { status: 404 });
    if (saved.status === "invalid") {
      return NextResponse.json({ error: "The price book entry is not valid.", errors: saved.errors }, { status: 400 });
    }
    return NextResponse.json({ entry: saved.entry, draft: saved.draft });
  } catch (err) {
    return errorResponse(err, "save the price book entry");
  }
}

// DELETE /api/quoting/price-book/books/[bookId]/products/[productId] : delete an inactive entry.
export async function DELETE(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "edit the price book");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;
  const { bookId, productId } = await params;
  if (!isUuid(bookId)) return NextResponse.json({ error: "Price book not found." }, { status: 404 });
  if (!PRODUCT_ID.test(productId)) return NextResponse.json({ error: "Not a HubSpot product id." }, { status: 400 });
  try {
    await assertPricingEnabled(ctx.orgId);
    const result = await deletePriceBookEntry(ctx.orgId, caller.userId, bookId, productId, (event) => logAuditEvent({ ...event, request }));
    if (result === "not_found") return NextResponse.json({ error: "Price book entry not found." }, { status: 404 });
    if (result === "active") return NextResponse.json({ error: "Deactivate the entry before deleting it." }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err, "delete the price book entry");
  }
}
