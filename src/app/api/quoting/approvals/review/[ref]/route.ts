import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { errorResponse, loadQuotingCaller } from "@/lib/quoting/route-support";
import { loadApprovalReview } from "@/lib/quoting/ui-support";

// GET /api/quoting/approvals/review/[ref] : an approval with its steps and the quote content the
// approver reviews. `ref` is the build row id or the builder's build key (what a notification carries).

export async function GET(_request: Request, { params }: { params: Promise<{ ref: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { ref } = await params;
  try {
    const result = await loadApprovalReview(ctx.orgId, caller, ref);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(result.value);
  } catch (err) {
    return errorResponse(err, "load the approval");
  }
}
