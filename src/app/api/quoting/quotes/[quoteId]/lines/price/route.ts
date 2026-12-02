import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { hubspotPricingClient } from "@/lib/quoting/pricing-support";
import { normalizeStagedLines } from "@/lib/quoting/staged-lines";
import { priceStagedLines } from "@/lib/quoting/staged-pricing";
import { loadAccessContext, locateQuote } from "@/lib/quoting/service";
import { errorResponse, hubspotFor, isUuid, loadQuotingCaller, notFound, readJsonObject } from "@/lib/quoting/route-support";

// audit-exempt: read-only pricing of unsaved lines; nothing is stored or written.
// POST /api/quoting/quotes/[quoteId]/lines/price : price the staged lines sent in the body against
// the quote's live deal. Catalog prices are re-read from HubSpot; nothing is written.

export async function POST(request: Request, { params }: { params: Promise<{ quoteId: string }> }) {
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
  const lines = normalizeStagedLines(body.lines) ?? [];
  try {
    const access = await loadAccessContext(tenant.orgId, caller);
    const found = await locateQuote(tenant.orgId, quoteId, access, "view");
    if (found.status !== "ok") return notFound("Quote");
    const hubspot = await hubspotFor(tenant.orgId);
    return NextResponse.json(await priceStagedLines(tenant.orgId, hubspotPricingClient(hubspot), hubspot, found.row.dealId, lines));
  } catch (err) {
    return errorResponse(err, "price the quote lines");
  }
}
