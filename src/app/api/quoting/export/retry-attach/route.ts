import { NextResponse } from "next/server";
import { withTenant } from "@/lib/auth/with-tenant";
import { withModule } from "@/lib/modules/guards";
import { requireRole } from "@/lib/auth/permissions";
import { logAuditEvent } from "@/lib/audit";
import { hubspotExportClient, retryAttach } from "@/lib/quoting/pdf/export";
import { loadAccessContext, locateQuote } from "@/lib/quoting/service";
import { errorResponse, findBuildByKey, hubspotFor, loadQuotingCaller, notFound, readJsonObject } from "@/lib/quoting/route-support";

// POST /api/quoting/export/retry-attach { buildId } : finish attaching a kept PDF to the deal,
// without rendering again and without a second upload when the file already exists.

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
  const buildKey = typeof body.buildId === "string" ? body.buildId.trim() : "";
  if (!buildKey) return NextResponse.json({ error: "buildId is required" }, { status: 400 });

  try {
    const build = await findBuildByKey(ctx.orgId, buildKey);
    if (!build || !build.quoteId) return notFound("Export");
    const access = await loadAccessContext(ctx.orgId, caller);
    const found = await locateQuote(ctx.orgId, build.quoteId, access, "edit");
    if (found.status === "not_found") return notFound("Export");
    if (found.status === "forbidden") {
      return NextResponse.json({ error: "This quote belongs to another user and can't be edited under the current access mode." }, { status: 403 });
    }

    const result = await retryAttach({ orgId: ctx.orgId, buildId: build.id }, { hubspot: hubspotExportClient(await hubspotFor(ctx.orgId)) });
    if (!result.ok) return notFound("Export");
    await logAuditEvent({
      orgId: ctx.orgId,
      userId: caller.userId,
      action: "quoting.export_retry_attach",
      entityType: "quoting_quote",
      entityId: build.quoteId,
      changes: { attached: { after: result.attached } },
      request,
    });
    if (!result.attached) {
      return NextResponse.json({ attached: false, error: result.attachError.message, attachError: result.attachError }, { status: 502 });
    }
    return NextResponse.json({ attached: true, ...(result.dealNoteId ? { dealNoteId: result.dealNoteId } : {}) });
  } catch (err) {
    return errorResponse(err, "attach the PDF to the deal");
  }
}
