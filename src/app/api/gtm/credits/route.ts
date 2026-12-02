import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { creditBalance } from "@/lib/gtm/credits";
import { estimateAccuracy, getCreditPolicy, listBudgets, spendBreakdown } from "@/lib/gtm/credit-controls";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/credits — the credit position for this month: standing policy,
// period dates, spend by source (lines sum to the total), budgets with their paused state,
// and how settled costs compare to estimates. Every role may read it.
export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  try {
    const provider = "apollo";
    const [policy, balance, breakdown, budgets, accuracy] = await Promise.all([
      getCreditPolicy(ctx.orgId, provider),
      creditBalance({ orgId: ctx.orgId, provider }),
      spendBreakdown(ctx.orgId, provider),
      listBudgets(ctx.orgId, provider),
      estimateAccuracy(ctx.orgId, provider),
    ]);
    return NextResponse.json({ provider, policy, balance, breakdown, budgets, accuracy });
  } catch (e) {
    console.error(`[gtm] Failed to load credits for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to load the credit position" }, { status: 500 });
  }
}
