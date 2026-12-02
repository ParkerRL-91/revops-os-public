import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { canViewDeal, DEAL_ACCESS_ERROR } from "@/lib/quoting/access";
import { invalidDealId, isValidDealId } from "@/lib/quoting/deal-id";
import { assertPricingEnabled } from "@/lib/quoting/capabilities";
import { repriceDeal } from "@/lib/quoting/pricing";
import { hubspotPricingClient } from "@/lib/quoting/pricing-support";
import { loadAccessContext } from "@/lib/quoting/service";
import { errorResponse, hubspotFor, loadQuotingCaller, resolveDealOwner } from "@/lib/quoting/route-support";

// POST /api/quoting/pricing/reprice/[dealId] : write engine prices to the deal's line items in
// HubSpot (managers and admins). Records a run either way; a HubSpot failure is a 502.

export async function POST(request: Request, { params }: { params: Promise<{ dealId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "manager", "reprice a deal");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { dealId } = await params;
  if (!isValidDealId(dealId)) return invalidDealId();
  try {
    await assertPricingEnabled(ctx.orgId);
    const access = await loadAccessContext(ctx.orgId, caller);
    if (!canViewDeal(access, await resolveDealOwner(ctx.orgId, dealId))) return NextResponse.json({ error: DEAL_ACCESS_ERROR }, { status: 403 });
    const summary = await repriceDeal(ctx.orgId, hubspotPricingClient(await hubspotFor(ctx.orgId)), dealId, "manual");
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.pricing.reprice",
      entityType: "quoting_deal",
      entityId: dealId,
      changes: { status: { after: summary.status }, writtenCount: { after: summary.writtenCount } },
      request,
    });
    return NextResponse.json(summary);
  } catch (err) {
    return errorResponse(err, "reprice the deal");
  }
}
