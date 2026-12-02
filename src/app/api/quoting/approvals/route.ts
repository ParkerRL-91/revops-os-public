import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { submitForApproval } from "@/lib/quoting/approvals";
import { prepareQuoteContent } from "@/lib/quoting/assembly";
import { claimBuild } from "@/lib/quoting/claims";
import { getSettings, listTemplates } from "@/lib/quoting/content";
import { hubspotExportClient } from "@/lib/quoting/pdf/export";
import { loadAccessContext, loadBoard, locateQuote } from "@/lib/quoting/service";
import { composeReviewSnapshot } from "@/lib/quoting/ui-support";
import { errorResponse, hubspotFor, isUuid, loadQuotingCaller, notFound, readJsonObject } from "@/lib/quoting/route-support";

// GET  /api/quoting/approvals : quotes waiting on a decision (managers and admins).
// POST /api/quoting/approvals { quoteId, buildId } : submit a quote for approval. The hash the
//      approval is granted against is computed here from persisted content and a live deal read.

export async function GET() {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "manager", "see the approval queue");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  try {
    const board = await loadBoard(ctx.orgId, caller, "waiting");
    return NextResponse.json({ approvals: board.columns.awaiting });
  } catch (err) {
    return errorResponse(err, "load the approval queue");
  }
}

export async function POST(request: Request) {
  const ctx = await withTenant();
  if (ctx instanceof NextResponse) return ctx;
  const off = await withModule(ctx, "quoting");
  if (off) return off;
  const denied = requireRole(ctx, "viewer", "use Quoting");
  if (denied) return denied;
  const caller = await loadQuotingCaller(ctx);
  if (caller instanceof NextResponse) return caller;

  const body = await readJsonObject(request);
  if (body instanceof NextResponse) return body;
  const quoteId = typeof body.quoteId === "string" ? body.quoteId.trim() : "";
  const buildKey = typeof body.buildId === "string" ? body.buildId.trim() : "";
  if (!quoteId || !buildKey) return NextResponse.json({ error: "quoteId and buildId are required" }, { status: 400 });
  if (!isUuid(quoteId)) return notFound("Quote");

  try {
    const access = await loadAccessContext(ctx.orgId, caller);
    const found = await locateQuote(ctx.orgId, quoteId, access, "edit");
    if (found.status === "not_found") return notFound("Quote");
    if (found.status === "forbidden") {
      return NextResponse.json({ error: "Only an editor of this quote can submit it for approval." }, { status: 403 });
    }

    const settings = await getSettings(ctx.orgId);
    const prepared = await prepareQuoteContent({
      orgId: ctx.orgId,
      reader: hubspotExportClient(await hubspotFor(ctx.orgId)),
      quote: found.row,
      access,
      lockStyle: settings.styleLocked && caller.role !== "admin",
    });
    if (!prepared.ok) {
      return NextResponse.json({ error: prepared.error.error, ...(prepared.error.fieldErrors ? { fieldErrors: prepared.error.fieldErrors } : {}) }, { status: prepared.error.status });
    }
    const { content, dealId, dealOwnerId, triggerReasons } = prepared.value;
    if (!content.approvalRequired) {
      return NextResponse.json({ error: "This quote does not require approval. You can export it directly." }, { status: 400 });
    }

    const claim = await claimBuild(ctx.orgId, {
      buildKey,
      dealId,
      dealOwnerId,
      quoteId,
      createdByUserId: caller.userId,
      title: content.title,
    });
    const build = claim.row;
    if (build.dealId !== dealId || build.quoteId !== quoteId) {
      return NextResponse.json({ error: `Build id ${buildKey} belongs to a different quote.` }, { status: 409 });
    }
    if (build.approvalState === "EXPORTED" || build.status === "CREATED") {
      return NextResponse.json({ error: "This quote has already been exported. Start a new version to change it." }, { status: 409 });
    }

    const templateName = (await listTemplates(ctx.orgId)).find((t) => t.id === prepared.value.templateId)?.name ?? "Quote template";
    const submitted = await submitForApproval({
      orgId: ctx.orgId,
      buildId: build.id,
      actorUserId: caller.userId,
      contentHash: content.contentHash,
      snapshot: composeReviewSnapshot(prepared.value, templateName, null),
    });
    if (!submitted.ok) {
      return submitted.reason === "no_approvers"
        ? NextResponse.json({ error: "No approval chain is configured. Ask an admin to set up approvers in Quoting settings.", code: "no_approvers" }, { status: 409 })
        : notFound("Build");
    }
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.approval.submit",
      entityType: "quoting_quote",
      entityId: quoteId,
      changes: { steps: { after: submitted.steps }, reasons: { after: triggerReasons } },
      request,
    });
    return NextResponse.json(
      { buildId: build.id, buildKey, approvalState: "PENDING_APPROVAL", steps: submitted.steps, triggerReasons },
      { status: 201 }
    );
  } catch (err) {
    return errorResponse(err, "submit the quote for approval");
  }
}
