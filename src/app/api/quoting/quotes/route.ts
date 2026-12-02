import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { canCreateQuoteOnDeal, DEAL_ACCESS_ERROR } from "@/lib/quoting/access";
import { invalidDealId, isValidDealId } from "@/lib/quoting/deal-id";
import { createQuote, listQuotes, loadAccessContext } from "@/lib/quoting/service";
import { errorResponse, loadQuotingCaller, readJsonObject, resolveDealOwner } from "@/lib/quoting/route-support";

// GET  /api/quoting/quotes?dealId= : the quotes on a deal the caller may see (access mode applies).
// POST /api/quoting/quotes         : create one. The deal owner is read from HubSpot, never the body.

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const dealId = new URL(request.url).searchParams.get("dealId")?.trim() ?? "";
  if (!dealId) return NextResponse.json({ error: "dealId is required" }, { status: 400 });
  try {
    const access = await loadAccessContext(ctx.orgId, caller);
    return NextResponse.json({ quotes: await listQuotes(ctx.orgId, dealId, access) });
  } catch (err) {
    return errorResponse(err, "load quotes");
  }
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const dealId = typeof body.dealId === "string" ? body.dealId.trim() : "";
  if (!dealId) return NextResponse.json({ error: "dealId is required" }, { status: 400 });
  if (!isValidDealId(dealId)) return invalidDealId();

  try {
    const access = await loadAccessContext(ctx.orgId, caller);
    const dealOwnerId = await resolveDealOwner(ctx.orgId, dealId);
    if (!canCreateQuoteOnDeal(access, dealOwnerId)) return NextResponse.json({ error: DEAL_ACCESS_ERROR }, { status: 403 });
    const quote = await createQuote({
      orgId: ctx.orgId,
      dealId,
      access,
      name: typeof body.name === "string" ? body.name : "",
      makePrimary: body.makePrimary === true,
      dealOwnerId,
    });
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting_quote.create",
      entityType: "quoting_quote",
      entityId: quote.id,
      changes: { quote: { after: { dealId, name: quote.name, isPrimary: quote.isPrimary } } },
      request,
    });
    return NextResponse.json({ quote }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "create the quote");
  }
}
