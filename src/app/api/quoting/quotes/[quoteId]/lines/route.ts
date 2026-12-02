import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { fetchLiveDealContext } from "@/lib/quoting/context";
import { hubspotPricingClient } from "@/lib/quoting/pricing-support";
import { logAuditEvent } from "@/lib/audit";
import { MAX_STAGED_LINES, normalizeStagedLines, stagedFromLive } from "@/lib/quoting/staged-lines";
import { loadAccessContext, locateQuote, saveQuoteLines } from "@/lib/quoting/service";
import { errorResponse, hubspotFor, isUuid, loadQuotingCaller, notFound, readJsonObject } from "@/lib/quoting/route-support";

// GET /api/quoting/quotes/[quoteId]/lines : the deal's live HubSpot line items as staged lines, each
// with its HubSpot values as the baseline. Seeds the Line items tab and "Reload from
// HubSpot". Read through batch/read, so lines created moments ago are included.

export async function GET(_request: Request, { params }: { params: Promise<{ quoteId: string }> }) {
  const tenant = await withTenant();
  if (tenant instanceof NextResponse) return tenant;
  const off = await withModule(tenant, "quoting");
  if (off) return off;
  const denied = requireRole(tenant, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(tenant);
  if (caller instanceof NextResponse) return caller;

  const { quoteId } = await params;
  if (!isUuid(quoteId)) return notFound("Quote");
  try {
    const access = await loadAccessContext(tenant.orgId, caller);
    const found = await locateQuote(tenant.orgId, quoteId, access, "view");
    if (found.status !== "ok") return notFound("Quote");
    const live = await fetchLiveDealContext(hubspotPricingClient(await hubspotFor(tenant.orgId)), found.row.dealId);
    return NextResponse.json({ currency: (live.deal.deal_currency_code || "USD").toUpperCase(), lines: stagedFromLive(live) });
  } catch (err) {
    return errorResponse(err, "load the deal's line items");
  }
}

// PUT /api/quoting/quotes/[quoteId]/lines : save the staged lines of the quote draft.
// Only `payload.lines` changes; nothing is written to HubSpot.
export async function PUT(request: Request, { params }: { params: Promise<{ quoteId: string }> }) {
  const tenant = await withTenant();
  if (tenant instanceof NextResponse) return tenant;
  const off = await withModule(tenant, "quoting");
  if (off) return off;
  const denied = requireRole(tenant, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(tenant);
  if (caller instanceof NextResponse) return caller;

  const { quoteId } = await params;
  if (!isUuid(quoteId)) return notFound("Quote");
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  if (!Array.isArray(body.lines) || body.lines.length > MAX_STAGED_LINES) {
    return NextResponse.json({ error: `lines must be a list of at most ${MAX_STAGED_LINES} lines.` }, { status: 400 });
  }
  const lines = normalizeStagedLines(body.lines) ?? [];
  try {
    const access = await loadAccessContext(tenant.orgId, caller);
    const saved = await saveQuoteLines({ orgId: tenant.orgId, quoteId, access, lines });
    if (saved.status === "not_found") return notFound("Quote");
    if (saved.status === "forbidden") {
      return NextResponse.json({ error: "This quote belongs to another user and can't be edited under the current access mode." }, { status: 403 });
    }
    await logAuditEvent({
      orgId: tenant.orgId,
      userId: caller.userId,
      action: "quoting_quote.lines_update",
      entityType: "quoting_quote",
      entityId: quoteId,
      changes: { lineCount: { after: lines.length } },
      request,
    });
    return NextResponse.json({ lines });
  } catch (err) {
    return errorResponse(err, "save the quote lines");
  }
}
