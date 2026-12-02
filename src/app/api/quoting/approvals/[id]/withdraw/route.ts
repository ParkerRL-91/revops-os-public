import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { hasRole } from "@/lib/auth/roles";
import { logAuditEvent } from "@/lib/audit";
import { canEditQuote } from "@/lib/quoting/access";
import { withdrawApproval } from "@/lib/quoting/approvals";
import { loadAccessContext, locateQuote } from "@/lib/quoting/service";
import { errorResponse, findBuildById, isUuid, loadQuotingCaller, notFound } from "@/lib/quoting/route-support";

// POST /api/quoting/approvals/[id]/withdraw : return a submitted or approved build to Draft so its
// quote's lines can change. The build's author, an editor of its quote, a manager or an
// admin may withdraw it.

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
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
    let mayWithdraw = hasRole(caller.role, "manager") || build.createdByUserId === caller.userId;
    if (!mayWithdraw && build.quoteId) {
      const found = await locateQuote(ctx.orgId, build.quoteId, access, "view");
      mayWithdraw = found.status === "ok" && canEditQuote(access, found.row);
    }
    if (!mayWithdraw) return NextResponse.json({ error: "Only the quote's author, an editor of the quote, a manager or an admin can withdraw its approval." }, { status: 403 });

    const result = await withdrawApproval({ orgId: ctx.orgId, buildId: id });
    if (!result.ok) {
      if (result.reason === "not_found") return notFound("Approval");
      return NextResponse.json({ error: "This quote is not awaiting approval or approved, so there is nothing to withdraw." }, { status: 409 });
    }
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.approval.withdraw",
      entityType: "quoting_quote_build",
      entityId: id,
      changes: { approvalState: { before: result.previousState, after: "DRAFT" }, dealId: { after: result.dealId } },
      request,
    });
    return NextResponse.json({ ok: true, approvalState: "DRAFT" });
  } catch (err) {
    return errorResponse(err, "withdraw the approval");
  }
}
