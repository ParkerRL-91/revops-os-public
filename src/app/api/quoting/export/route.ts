import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { assertExportAllowed } from "@/lib/quoting/approval-shared";
import { loadApprovalState } from "@/lib/quoting/approvals";
import { prepareQuoteContent } from "@/lib/quoting/assembly";
import { claimBuild, markBuildFailed } from "@/lib/quoting/claims";
import { getSettings } from "@/lib/quoting/content";
import { exportQuote, hubspotExportClient } from "@/lib/quoting/pdf/export";
import { getPdfRenderer } from "@/lib/quoting/pdf/renderer";
import { loadAccessContext, locateQuote } from "@/lib/quoting/service";
import {
  errorResponse,
  hubspotFor,
  isUuid,
  loadQuotingCaller,
  notFound,
  readJsonObject,
  withBuildLock,
} from "@/lib/quoting/route-support";

// POST /api/quoting/export { quoteId, buildId } : render, store and attach the quote PDF.
//
// The content hash is never read from the request. It is computed here from the persisted quote
// and a fresh HubSpot read of the deal, then checked against the approval (assertExportAllowed)
// before the build is claimed and again inside exportQuote.

const STATUS_BY_REASON: Record<string, number> = {
  not_found: 404,
  approval_required: 409,
  approval_pending: 409,
  approval_rejected: 409,
  content_changed_after_approval: 409,
  export_superseded: 409,
  deal_context_unavailable: 502,
  render_failed: 500,
  store_failed: 500,
};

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
      return NextResponse.json({ error: "This quote belongs to another user and can't be exported under the current access mode." }, { status: 403 });
    }

    const hubspot = hubspotExportClient(await hubspotFor(ctx.orgId));
    const settings = await getSettings(ctx.orgId);
    const prepared = await prepareQuoteContent({
      orgId: ctx.orgId,
      reader: hubspot,
      quote: found.row,
      access,
      lockStyle: settings.styleLocked && caller.role !== "admin",
    });
    if (!prepared.ok) {
      return NextResponse.json({ error: prepared.error.error, ...(prepared.error.fieldErrors ? { fieldErrors: prepared.error.fieldErrors } : {}) }, { status: prepared.error.status });
    }
    const { content, dealId, dealOwnerId } = prepared.value;

    const claim = await claimBuild(ctx.orgId, {
      buildKey,
      dealId,
      dealOwnerId,
      quoteId,
      createdByUserId: caller.userId,
      title: content.title,
    });
    if (claim.row.dealId !== dealId || claim.row.quoteId !== quoteId) {
      return NextResponse.json({ error: `Build id ${buildKey} belongs to a different quote.` }, { status: 409 });
    }
    const build = claim.row;

    const gate = assertExportAllowed(
      { contentHash: content.contentHash, approvalRequired: content.approvalRequired },
      await loadApprovalState(ctx.orgId, build.id)
    );
    if (!gate.allowed) {
      if (claim.status === "claimed") await markBuildFailed(ctx.orgId, build.id, gate.message);
      await logAuditEvent({
        orgId: ctx.orgId,
        userId: caller.userId,
        action: "quoting.export_blocked",
        entityType: "quoting_quote",
        entityId: quoteId,
        changes: { reason: { after: gate.reason } },
        request,
      });
      return NextResponse.json({ error: gate.message, code: gate.reason }, { status: 409 });
    }

    const run = await withBuildLock(ctx.orgId, build.id, () =>
      exportQuote(
        { orgId: ctx.orgId, userId: caller.userId, quoteId, buildId: build.id, content },
        { hubspot, renderer: getPdfRenderer() }
      )
    );
    if (!run.locked) {
      return NextResponse.json({ error: "This quote is already being exported. Try again in a moment.", code: "export_in_progress" }, { status: 409 });
    }
    const result = run.value;
    if (!result.ok) {
      return NextResponse.json({ error: result.message, code: result.reason }, { status: STATUS_BY_REASON[result.reason] ?? 500 });
    }
    return NextResponse.json({
      pdfReady: true,
      attached: result.attached,
      version: result.version,
      versionId: result.versionId,
      downloadUrl: `/api/quoting/export/${result.versionId}/pdf`,
      ...(result.dealNoteId ? { dealNoteId: result.dealNoteId } : {}),
      ...(result.attachError ? { attachError: result.attachError } : {}),
    });
  } catch (err) {
    return errorResponse(err, "export the quote");
  }
}
