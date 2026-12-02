import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { canViewDeal, DEAL_ACCESS_ERROR } from "@/lib/quoting/access";
import { invalidDealId, isValidDealId } from "@/lib/quoting/deal-id";
import { evaluateDeal } from "@/lib/quoting/assembly";
import { hubspotExportClient } from "@/lib/quoting/pdf/export";
import { loadAccessContext } from "@/lib/quoting/service";
import { errorResponse, hubspotFor, loadQuotingCaller } from "@/lib/quoting/route-support";

// GET /api/quoting/evaluate/[dealId] : rule-evaluates the section library against the live deal.
// Read-only, so a HubSpot failure is a 502 and never an empty section list.

export async function GET(_request: Request, { params }: { params: Promise<{ dealId: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { dealId } = await params;
  if (!isValidDealId(dealId)) return invalidDealId();
  try {
    const access = await loadAccessContext(ctx.orgId, caller);
    const evaluation = await evaluateDeal(ctx.orgId, hubspotExportClient(await hubspotFor(ctx.orgId)), dealId);
    if (!canViewDeal(access, evaluation.dealContext.deal.hubspot_owner_id ?? null)) {
      return NextResponse.json({ error: DEAL_ACCESS_ERROR }, { status: 403 });
    }
    return NextResponse.json({ sections: evaluation.sections });
  } catch (err) {
    return errorResponse(err, "evaluate the quote sections");
  }
}
