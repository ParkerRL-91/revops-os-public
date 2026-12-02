import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { assertPricingEnabled } from "@/lib/quoting/capabilities";
import { deletePriceBook, savePriceBook } from "@/lib/quoting/price-book-admin";
import { errorResponse, isUuid, loadQuotingCaller, readJsonObject } from "@/lib/quoting/route-support";

type Ctx = { params: Promise<{ bookId: string }> };

// PUT /api/quoting/price-book/books/[bookId] : rename a book or change its condition and priority.
// The condition and priority can change only while the book has no active entry. Audit-logged.
export async function PUT(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "edit the price book");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;
  const { bookId } = await params;
  if (!isUuid(bookId)) return NextResponse.json({ error: "Price book not found." }, { status: 404 });
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  try {
    await assertPricingEnabled(ctx.orgId);
    const saved = await savePriceBook({
      orgId: ctx.orgId,
      userId: caller.userId,
      bookId,
      name: typeof body.name === "string" ? body.name.slice(0, 120) : "",
      description: typeof body.description === "string" && body.description.trim() ? body.description.trim().slice(0, 2000) : null,
      when: body.when ?? null,
      priority: typeof body.priority === "number" ? body.priority : 100,
      audit: (event) => logAuditEvent({ ...event, request }),
    });
    if (saved.status === "invalid") return NextResponse.json({ error: "The price book is not valid.", errors: saved.errors }, { status: 400 });
    if (saved.status === "not_found") return NextResponse.json({ error: "Price book not found." }, { status: 404 });
    if (saved.status === "duplicate_name") return NextResponse.json({ error: "A price book with that name already exists." }, { status: 409 });
    if (saved.status === "has_active_entries") {
      return NextResponse.json({ error: "Deactivate this book's entries before changing which deals it applies to." }, { status: 409 });
    }
    if (saved.status !== "saved") return NextResponse.json({ error: "Price book not found." }, { status: 404 });
    return NextResponse.json({ book: saved.book });
  } catch (err) {
    return errorResponse(err, "save the price book");
  }
}

// DELETE /api/quoting/price-book/books/[bookId] : delete a book with no active entry (its inactive entries go with it).
export async function DELETE(request: Request, { params }: Ctx) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "edit the price book");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;
  const { bookId } = await params;
  if (!isUuid(bookId)) return NextResponse.json({ error: "Price book not found." }, { status: 404 });
  try {
    await assertPricingEnabled(ctx.orgId);
    const result = await deletePriceBook(ctx.orgId, caller.userId, bookId, (event) => logAuditEvent({ ...event, request }));
    if (result === "not_found") return NextResponse.json({ error: "Price book not found." }, { status: 404 });
    if (result === "has_active_entries") return NextResponse.json({ error: "Deactivate this book's entries before deleting it." }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err, "delete the price book");
  }
}
