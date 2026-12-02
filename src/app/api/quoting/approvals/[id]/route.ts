import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { canViewBuild } from "@/lib/quoting/access";
import { loadSteps } from "@/lib/quoting/approvals";
import { loadAccessContext } from "@/lib/quoting/service";
import { errorResponse, findBuildById, isUuid, loadApprovalDetail, loadQuotingCaller, notFound } from "@/lib/quoting/route-support";

// GET /api/quoting/approvals/[id] : one build's approval steps. The author, anyone named in the
// chain and anyone who can see the deal may read it.

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Approval");
  try {
    const build = await findBuildById(ctx.orgId, id);
    if (!build) return notFound("Approval");
    const access = await loadAccessContext(ctx.orgId, caller);
    const steps = await loadSteps(ctx.orgId, build.id);
    if (build.createdByUserId !== caller.userId && !canViewBuild(access, { dealOwnerId: build.dealOwnerId, approvals: steps })) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return NextResponse.json(await loadApprovalDetail(ctx.orgId, build));
  } catch (err) {
    return errorResponse(err, "load the approval");
  }
}
