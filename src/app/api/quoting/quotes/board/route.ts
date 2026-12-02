import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { loadBoard } from "@/lib/quoting/service";
import { errorResponse, loadQuotingCaller } from "@/lib/quoting/route-support";

// GET /api/quoting/quotes/board?view= : the quote board, scoped by access mode and the caller's role.

export async function GET(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  try {
    return NextResponse.json(await loadBoard(ctx.orgId, caller, new URL(request.url).searchParams.get("view")));
  } catch (err) {
    return errorResponse(err, "load the quote board");
  }
}
