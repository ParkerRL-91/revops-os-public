import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { canViewDeal, DEAL_ACCESS_ERROR } from "@/lib/quoting/access";
import { invalidDealId, isValidDealId } from "@/lib/quoting/deal-id";
import { hubspotExportClient } from "@/lib/quoting/pdf/export";
import { assertPricingEnabled } from "@/lib/quoting/capabilities";
import { computeDealPricing } from "@/lib/quoting/pricing";
import { parseRulesOverride } from "@/lib/quoting/pricing-support";
import { loadAccessContext } from "@/lib/quoting/service";
import { errorResponse, hubspotFor, loadQuotingCaller, resolveDealOwner, validationFailed } from "@/lib/quoting/route-support";

// GET /api/quoting/pricing/preview/[dealId]?rules= : live pricing with drift. Never writes.

export async function GET(request: Request, { params }: { params: Promise<{ dealId: string }> }) {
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
  const override = parseRulesOverride(new URL(request.url).searchParams.get("rules"));
  if (override?.error) return validationFailed({ rulesOverride: override.error });
  try {
    await assertPricingEnabled(ctx.orgId);
    const access = await loadAccessContext(ctx.orgId, caller);
    if (!canViewDeal(access, await resolveDealOwner(ctx.orgId, dealId))) return NextResponse.json({ error: DEAL_ACCESS_ERROR }, { status: 403 });
    const pricing = await computeDealPricing(ctx.orgId, hubspotExportClient(await hubspotFor(ctx.orgId)), dealId, { rulesOverride: override?.overrides });
    return NextResponse.json(pricing);
  } catch (err) {
    return errorResponse(err, "preview pricing");
  }
}
