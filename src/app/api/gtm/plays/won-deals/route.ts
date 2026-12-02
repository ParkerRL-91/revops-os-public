import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { listWonDeals } from "@/lib/gtm/plays/seed";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/plays/won-deals — closed-won deals for the play builder's seed picker.
// Read-only over the HubSpot mirror; no provider call, nothing billable.
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  try {
    const deals = await listWonDeals(ctx.orgId);
    return NextResponse.json({ deals });
  } catch (e) {
    console.error(`[gtm] Failed to list won deals for org=${ctx.orgId}:`, e);
    return NextResponse.json({ error: "Failed to load won deals" }, { status: 500 });
  }
}
