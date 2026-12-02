import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { decideApproval } from "@/lib/quoting/approvals";
import { prepareQuoteContent } from "@/lib/quoting/assembly";
import { getSettings } from "@/lib/quoting/content";
import { hubspotExportClient } from "@/lib/quoting/pdf/export";
import { errorResponse, findBuildById, findQuoteContent, hubspotFor, isUuid, loadQuotingCaller, notFound, readJsonObject, systemAccess } from "@/lib/quoting/route-support";

// POST /api/quoting/approvals/[id]/decide { decision, reason?, sectionAnchor? } : approve or reject the current step.
// The approver decides against the hash recomputed now from live content, so an approval granted
// on stale content is refused (content_changed_since_submit) instead of being carried forward.

const STATUS_BY_REASON: Record<string, number> = {
  not_found: 404,
  not_pending: 409,
  content_changed_since_submit: 409,
  not_an_approver: 403,
  self_approval_not_allowed: 403,
  reason_required: 400,
  unknown_section: 400,
  already_decided: 409,
};

const MESSAGE_BY_REASON: Record<string, string> = {
  not_pending: "This quote is not awaiting approval.",
  content_changed_since_submit: "The quote changed after it was submitted. Ask the author to resubmit it for approval.",
  not_an_approver: "You are not an approver for this step.",
  self_approval_not_allowed: "You cannot approve a quote you submitted.",
  reason_required: "A rejection needs a reason.",
  unknown_section: "That section is not part of this quote. Pick one of its sections.",
  already_decided: "Someone else already decided this step. Reload to see the outcome.",
};

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "manager", "decide an approval");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const { id } = await params;
  if (!isUuid(id)) return notFound("Approval");
  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const decision = body.decision;
  if (decision !== "approve" && decision !== "reject") {
    return NextResponse.json({ error: "decision must be 'approve' or 'reject'." }, { status: 400 });
  }
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (body.sectionAnchor != null && typeof body.sectionAnchor !== "string") {
    return NextResponse.json({ error: "sectionAnchor must be a string." }, { status: 400 });
  }

  try {
    const build = await findBuildById(ctx.orgId, id);
    if (!build) return notFound("Approval");
    if (!build.quoteId) return NextResponse.json({ error: "This build has no quote to approve." }, { status: 409 });
    const quote = await findQuoteContent(ctx.orgId, build.quoteId);
    if (!quote) return notFound("Approval");

    const settings = await getSettings(ctx.orgId);
    const prepared = await prepareQuoteContent({
      orgId: ctx.orgId,
      reader: hubspotExportClient(await hubspotFor(ctx.orgId)),
      quote,
      access: systemAccess(caller.userId),
      lockStyle: settings.styleLocked,
    });
    if (!prepared.ok) return NextResponse.json({ error: prepared.error.error }, { status: prepared.error.status });

    const result = await decideApproval({
      orgId: ctx.orgId,
      buildId: build.id,
      actorUserId: caller.userId,
      actorRole: caller.role,
      decision,
      reason,
      contentHash: prepared.value.content.contentHash,
      sectionAnchor: typeof body.sectionAnchor === "string" ? body.sectionAnchor : undefined,
      sectionNames: prepared.value.content.sections.map((s) => s.name),
    });
    if (!result.ok) {
      return NextResponse.json({ error: MESSAGE_BY_REASON[result.reason] ?? "The decision could not be recorded.", code: result.reason }, { status: STATUS_BY_REASON[result.reason] ?? 409 });
    }
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: `quoting.approval.${decision}`,
      entityType: "quoting_quote",
      entityId: build.quoteId,
      changes: { approvalState: { after: result.approvalState }, selfApproved: { after: result.selfApproved } },
      request,
    });
    return NextResponse.json({ buildId: build.id, approvalState: result.approvalState, selfApproved: result.selfApproved });
  } catch (err) {
    return errorResponse(err, "record the decision");
  }
}
