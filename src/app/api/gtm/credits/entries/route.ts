import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { spendLineEntries } from "@/lib/gtm/credit-controls";
import { withModule } from "@/lib/modules/guards";

// GET /api/gtm/credits/entries?scopeType=&scopeId= — the ledger rows behind one line of this
// month's spend breakdown. Empty params mean the unattributed line.
export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const moduleDenied = await withModule(ctx, "gtm");
  if (moduleDenied) return moduleDenied;
  const url = new URL(request.url);
  const scopeType = url.searchParams.get("scopeType") || null;
  const scopeId = url.searchParams.get("scopeId") || null;
  try {
    const entries = await spendLineEntries(ctx.orgId, "apollo", { type: scopeType, id: scopeId });
    return NextResponse.json({ entries });
  } catch (e) {
    console.error(`[gtm] Failed to load ledger entries for org=${ctx.orgId}:`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Failed to load the ledger entries" }, { status: 500 });
  }
}
