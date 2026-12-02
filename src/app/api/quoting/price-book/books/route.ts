import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { assertPricingEnabled } from "@/lib/quoting/capabilities";
import { savePriceBook } from "@/lib/quoting/price-book-admin";
import { errorResponse, loadQuotingCaller, readJsonObject } from "@/lib/quoting/route-support";

// POST /api/quoting/price-book/books { name, description?, when?, priority } : create a named price
// book such as "Standard - Europe" or "Partner". Audit-logged by the service.
export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "admin", "edit the price book");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  try {
    await assertPricingEnabled(ctx.orgId);
    const saved = await savePriceBook({
      orgId: ctx.orgId,
      userId: caller.userId,
      name: typeof body.name === "string" ? body.name.slice(0, 120) : "",
      description: typeof body.description === "string" && body.description.trim() ? body.description.trim().slice(0, 2000) : null,
      when: body.when ?? null,
      priority: typeof body.priority === "number" ? body.priority : 100,
      audit: (event) => logAuditEvent({ ...event, request }),
    });
    if (saved.status === "invalid") return NextResponse.json({ error: "The price book is not valid.", errors: saved.errors }, { status: 400 });
    if (saved.status === "duplicate_name") return NextResponse.json({ error: "A price book with that name already exists." }, { status: 409 });
    if (saved.status !== "saved") return NextResponse.json({ error: "Price book not found." }, { status: 404 });
    return NextResponse.json({ book: saved.book }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "create the price book");
  }
}
