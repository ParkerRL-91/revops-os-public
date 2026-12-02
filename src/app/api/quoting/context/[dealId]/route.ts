import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { invalidDealId, isValidDealId } from "@/lib/quoting/deal-id";
import { errorResponse, loadQuotingCaller } from "@/lib/quoting/route-support";
import { buildBuilderContext } from "@/lib/quoting/ui-support";

// GET /api/quoting/context/[dealId]?templateId= : the builder's live deal context. Read-only, so a
// HubSpot failure is a 502 and never an empty deal.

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
  try {
    const result = await buildBuilderContext({
      orgId: ctx.orgId,
      caller,
      dealId,
      templateId: new URL(request.url).searchParams.get("templateId"),
    });
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(result.value);
  } catch (err) {
    return errorResponse(err, "load the deal context");
  }
}
