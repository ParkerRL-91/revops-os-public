import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { searchSyncedDeals } from "@/lib/quoting/context";
import { loadAccessContext } from "@/lib/quoting/service";
import { errorResponse, loadQuotingCaller } from "@/lib/quoting/route-support";

// GET /api/quoting/deals/search?q= : synced deals by name, limited to the deals the caller may quote on.

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  if (q.length < 2) return NextResponse.json({ deals: [] });
  try {
    const access = await loadAccessContext(ctx.orgId, caller);
    return NextResponse.json({ deals: await searchSyncedDeals(ctx.orgId, access, q) });
  } catch (err) {
    return errorResponse(err, "search deals");
  }
}
