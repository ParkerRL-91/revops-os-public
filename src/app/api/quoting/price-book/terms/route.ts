import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { assertPricingEnabled } from "@/lib/quoting/capabilities";
import { savePriceBookTerms } from "@/lib/quoting/price-book-admin";
import { errorResponse, loadQuotingCaller, readJsonObject } from "@/lib/quoting/route-support";

// PUT /api/quoting/price-book/terms { terms: [{ lineItemId, dealId, upliftPercent, yearIndex }] } :
// the contract year and uplift of existing multi-year lines the activation preview flagged
// Audit-logged by the service.
export async function PUT(request: Request) {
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
  if (!Array.isArray(body.terms) || body.terms.length === 0 || body.terms.length > 200) {
    return NextResponse.json({ error: "terms must list between 1 and 200 lines." }, { status: 400 });
  }
  const terms = (body.terms as Array<Record<string, unknown>>).map((t) => ({
    lineItemId: String(t.lineItemId ?? ""),
    dealId: String(t.dealId ?? ""),
    upliftPercent: Number(t.upliftPercent),
    yearIndex: Number(t.yearIndex),
  }));
  try {
    await assertPricingEnabled(ctx.orgId);
    const saved = await savePriceBookTerms({ orgId: ctx.orgId, userId: caller.userId, terms, audit: (event) => logAuditEvent({ ...event, request }) });
    if (saved.status === "invalid") return NextResponse.json({ error: saved.message }, { status: 400 });
    return NextResponse.json({ saved: saved.count });
  } catch (err) {
    return errorResponse(err, "save the multi-year terms");
  }
}
